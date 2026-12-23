from __future__ import annotations

# [Layer: Services/Implementations/ai] — ai_cache_manager.py
# Manages FAQ L1/L2 cache lookups, idempotency leases, late-shadow caches, and Tier 3 response caching.

import difflib
import hashlib
import logging
import random
import re
import time
import uuid
from typing import Any, Callable, List, Optional, Tuple

from django.core.cache import cache as default_cache

from Features.Helpers.ai_query_analyzer import AIQueryAnalyzer
from Features.Helpers.library_system_knowledge import is_external_hallucination_output
from Features.Services.Implementations.ai.ai_stream_buffer import AIStreamBuffer

logger = logging.getLogger(__name__)

# Cache constants
INSTITUTION_CONTEXT_CACHE_KEY = "rizal_institution_context"
FAQ_DATASET_CACHE_KEY = "rizal_faq_dataset"
L1_QUESTION_CACHE_PREFIX = "rizal_l1_faq:"
CACHE_TTL_LONG = 3600  # 1 hour
CACHE_TTL_L1 = 86400  # 24 hours
FAST_CACHE_MAX_BUDGET_SECONDS = 0.9

# Idempotency & Single-Winner Gate constants
AI_IDEMPOTENCY_LOCK_PREFIX = "ai_idem_lock:"
AI_IDEMPOTENCY_RESULT_PREFIX = "ai_idem_res:"
AI_IDEMPOTENCY_LOCK_TTL = 90
AI_IDEMPOTENCY_RESULT_TTL = 120
AI_IDEMPOTENCY_POLL_MAX_SECONDS = 8.0
AI_IDEMPOTENCY_POLL_STEP_SECONDS = 0.25
AI_LATE_SHADOW_CACHE_PREFIX = "rizal:ai:late_shadow_cache:"
AI_LATE_SHADOW_CACHE_TTL = 600  # 10 minutes temporary cache for late model responses
AI_TIER3_RESPONSE_CACHE_PREFIX = "rizal:ai:tier3_resp_cache:"
AI_TIER3_RESPONSE_CACHE_TTL = 600  # 10 minutes temporary cache for non-personal Tier 3 responses


class AICacheManager:
    """Encapsulates Redis FAQ matching, idempotency locking, late-shadow cache, and Tier 3 cache."""

    def __init__(
        self,
        faq_repo: Any = None,
        stream_buffer: Optional[AIStreamBuffer] = None,
        cache_getter: Optional[Callable[[], Any]] = None,
        service: Any = None,
    ) -> None:
        self._faq_repo = faq_repo
        self._stream_buffer = stream_buffer or AIStreamBuffer()
        self._cache_getter = cache_getter
        self._service = service

    def _get_cache(self) -> Any:
        if self._cache_getter is not None:
            return self._cache_getter()
        return default_cache

    def _get_faq_repo(self) -> Any:
        if self._service is not None:
            return self._service.faq_repo
        return self._faq_repo

    @staticmethod
    def normalize_question(text: str) -> str:
        """Converts to lowercase and removes punctuation for consistent matching."""
        text = str(text).lower()
        return re.sub(r"[^a-z0-9\s]", "", text).strip()

    @staticmethod
    def is_negative_or_unindexed_response(text: str) -> bool:
        """Prevents transient negative/unindexed/error messages from polluting Redis caches."""
        if not text or not str(text).strip():
            return True
        lower = str(text).lower()
        negative_markers = (
            "not yet indexed",
            "could not find a document",
            "0 research & thesis reference records",
            "unable to reach my ai engines",
            "unable to process",
            "no matching passage was found",
            "[ai error:",
        )
        return any(m in lower for m in negative_markers)

    def get_cached_answer(
        self,
        question: str,
        seen_answers: Optional[list] = None,
    ) -> Tuple[Optional[str], Optional[str]]:
        if seen_answers is None:
            seen_answers = []

        cache_backend = self._get_cache()
        start_ts = time.monotonic()
        analyzed = AIQueryAnalyzer.analyze(question)
        budget_s = min(
            FAST_CACHE_MAX_BUDGET_SECONDS,
            max(0.05, float(analyzed.cache_budget_ms) / 1000.0),
        )

        norm_q = self.normalize_question(question)
        if not norm_q:
            return None, None

        # 1. Check L1 Exact Normalized Hash in Redis (<1ms)
        hash_q = hashlib.md5(norm_q.encode("utf-8")).hexdigest()
        l1_key = f"{L1_QUESTION_CACHE_PREFIX}{hash_q}"
        try:
            l1_answers = cache_backend.get(l1_key)
            if time.monotonic() - start_ts >= budget_s:
                return None, None
            if l1_answers and isinstance(l1_answers, list):
                unseen = [ans for ans in l1_answers if ans not in seen_answers]
                if unseen:
                    return random.choice(unseen), norm_q
        except Exception as e:
            logger.warning("Redis L1 read warning: %s", e)

        if time.monotonic() - start_ts >= budget_s:
            return None, None

        # 2. Check L2 Fuzzy Semantic Matching with strict <1.0s budget & topic/intent verification
        try:
            faq_entries = cache_backend.get(FAQ_DATASET_CACHE_KEY)
            if time.monotonic() - start_ts >= budget_s:
                return None, None

            if faq_entries is None:
                faq_repo = self._get_faq_repo()
                db_entries = list(faq_repo.get_all()) if faq_repo is not None else []
                if time.monotonic() - start_ts >= budget_s:
                    return None, None
                faq_entries = {
                    entry.question: entry.answers
                    for entry in db_entries
                    if getattr(entry, "answers", None)
                }
                cache_backend.set(FAQ_DATASET_CACHE_KEY, faq_entries, timeout=CACHE_TTL_LONG)

            if not faq_entries or (time.monotonic() - start_ts >= budget_s):
                return None, None

            scored_candidates: List[Tuple[float, str]] = []
            for cand_q in faq_entries.keys():
                if time.monotonic() - start_ts >= budget_s:
                    return None, None
                norm_cand = self.normalize_question(cand_q)
                if not norm_cand:
                    continue
                sm = difflib.SequenceMatcher(None, norm_q, norm_cand)
                if sm.quick_ratio() < analyzed.min_cache_score:
                    continue
                ratio = sm.ratio()
                if ratio >= analyzed.min_cache_score:
                    scored_candidates.append((ratio, cand_q))

            if not scored_candidates:
                return None, None

            scored_candidates.sort(key=lambda item: -item[0])
            for ratio, matched_q in scored_candidates[:5]:
                if time.monotonic() - start_ts >= budget_s:
                    return None, None
                if not AIQueryAnalyzer.is_cache_candidate_accurate(analyzed, matched_q, ratio):
                    continue

                answers_list = faq_entries.get(matched_q, [])
                if not isinstance(answers_list, list) or not answers_list:
                    continue

                unseen_indices = [
                    i for i in range(len(answers_list)) if answers_list[i] not in seen_answers
                ]
                if not unseen_indices:
                    continue

                selected_answer = answers_list[random.choice(unseen_indices)]
                try:
                    cache_backend.set(l1_key, answers_list, timeout=CACHE_TTL_L1)
                except Exception as l1_err:
                    logger.debug("Redis L1 cache warmup skipped: %s", l1_err)
                return selected_answer, matched_q

            return None, None
        except Exception as e:
            logger.error("Error reading FAQ cache: %s", e)
            return None, None

    def save_to_cache(self, question: str, answer: str) -> None:
        """
        Dynamic chat self-caching disabled to prevent LLM hallucination
        pollution into AIFaqCache.
        """
        return

    @staticmethod
    def release_idempotency_lease_with_cache(
        cache_backend: Any,
        idempotency_key: Optional[str],
        owner: Optional[str],
    ) -> None:
        if not idempotency_key or not owner:
            return
        clean_key = str(idempotency_key).strip()
        if not clean_key:
            return
        lock_key = f"{AI_IDEMPOTENCY_LOCK_PREFIX}{clean_key}"
        try:
            if cache_backend.get(lock_key) == owner:
                cache_backend.delete(lock_key)
        except Exception as e:
            logger.warning("Idempotency lock release warning: %s", e)

    def release_idempotency_lease(
        self,
        idempotency_key: Optional[str],
        owner: Optional[str],
    ) -> None:
        self.release_idempotency_lease_with_cache(self._get_cache(), idempotency_key, owner)

    @classmethod
    def commit_idempotency_result_with_cache(
        cls,
        cache_backend: Any,
        idempotency_key: Optional[str],
        text: str,
    ) -> None:
        if not idempotency_key or not text or not text.strip():
            return
        if cls.is_negative_or_unindexed_response(text):
            return
        clean_key = str(idempotency_key).strip()
        if not clean_key:
            return
        res_key = f"{AI_IDEMPOTENCY_RESULT_PREFIX}{clean_key}"
        try:
            cache_backend.set(res_key, text, timeout=AI_IDEMPOTENCY_RESULT_TTL)
        except Exception as e:
            logger.warning("Idempotency result cache write warning: %s", e)

    def commit_idempotency_result(
        self,
        idempotency_key: Optional[str],
        text: str,
    ) -> None:
        self.commit_idempotency_result_with_cache(self._get_cache(), idempotency_key, text)

    def acquire_idempotency_lease(
        self,
        idempotency_key: Optional[str],
    ) -> Tuple[Optional[str], Optional[str], bool]:
        """
        Single-Winner Redis Idempotency Lease:
        Returns (cached_result, lock_owner_uuid, busy_timeout).
        """
        if not idempotency_key:
            return None, None, False
        clean_key = str(idempotency_key).strip()
        if not clean_key:
            return None, None, False

        cache_backend = self._get_cache()
        res_key = f"{AI_IDEMPOTENCY_RESULT_PREFIX}{clean_key}"
        lock_key = f"{AI_IDEMPOTENCY_LOCK_PREFIX}{clean_key}"

        try:
            existing = cache_backend.get(res_key)
            if isinstance(existing, str) and existing:
                return existing, None, False
        except Exception as e:
            logger.warning("Idempotency result cache read warning: %s", e)

        owner = uuid.uuid4().hex
        try:
            acquired = cache_backend.add(lock_key, owner, timeout=AI_IDEMPOTENCY_LOCK_TTL)
        except Exception as e:
            logger.warning("Idempotency lock acquire warning: %s", e)
            return None, None, False

        if acquired:
            try:
                existing_after = cache_backend.get(res_key)
                if isinstance(existing_after, str) and existing_after:
                    self.release_idempotency_lease(clean_key, owner)
                    return existing_after, None, False
            except Exception as post_err:
                logger.debug("Idempotency post-lock check skipped: %s", post_err)
            return None, owner, False

        deadline = time.monotonic() + AI_IDEMPOTENCY_POLL_MAX_SECONDS
        while time.monotonic() < deadline:
            time.sleep(AI_IDEMPOTENCY_POLL_STEP_SECONDS)
            try:
                populated = cache_backend.get(res_key)
                if isinstance(populated, str) and populated:
                    return populated, None, False
                if cache_backend.get(lock_key) is None:
                    if cache_backend.add(lock_key, owner, timeout=AI_IDEMPOTENCY_LOCK_TTL):
                        existing_after = cache_backend.get(res_key)
                        if isinstance(existing_after, str) and existing_after:
                            self.release_idempotency_lease(clean_key, owner)
                            return existing_after, None, False
                        return None, owner, False
            except Exception as e:
                logger.warning("Idempotency poll warning: %s", e)
                return None, None, False

        return None, None, True

    def late_shadow_cache_key(self, user_message: str) -> str:
        norm = self.normalize_question(user_message)
        digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()
        return f"{AI_LATE_SHADOW_CACHE_PREFIX}{digest}"

    def store_late_shadow_cache(
        self,
        user_message: str,
        provider_id: str,
        text: str,
    ) -> None:
        if not user_message or not text or not str(text).strip():
            return
        sanitize_fn = (
            self._service._sanitize_llm_output
            if self._service is not None
            else self._stream_buffer.sanitize_llm_output
        )
        sanitized = sanitize_fn(
            str(text),
            user_message=user_message,
            strip_unapproved_urls=True,
            trim_incomplete=False,
        )
        cleaned_text = self._stream_buffer.finalize_complete_sentence(
            sanitized,
            has_prior_complete_sentence=False,
        ).strip()
        if (
            not cleaned_text
            or self._stream_buffer.is_incapability_dodge(cleaned_text)
            or self.is_negative_or_unindexed_response(cleaned_text)
        ):
            return
        payload = {
            "provider_id": str(provider_id or ""),
            "text": cleaned_text,
            "cached_at": time.time(),
        }
        try:
            self._get_cache().set(
                self.late_shadow_cache_key(user_message),
                payload,
                timeout=AI_LATE_SHADOW_CACHE_TTL,
            )
        except Exception as exc:
            logger.warning("Late shadow cache write warning (%s): %s", provider_id, exc)

    def get_late_shadow_cache(self, user_message: str) -> Optional[str]:
        if not user_message:
            return None
        try:
            val = self._get_cache().get(self.late_shadow_cache_key(user_message))
            if isinstance(val, dict) and isinstance(val.get("text"), str) and val["text"].strip():
                return val["text"].strip()
            if isinstance(val, str) and val.strip():
                return val.strip()
        except Exception as exc:
            logger.warning("Late shadow cache read warning: %s", exc)
        return None

    def is_tier3_cache_eligible(
        self,
        user_message: str,
        chat_history: Optional[list] = None,
    ) -> bool:
        """
        Determines whether a Tier 3 query is eligible for the 10-minute Redis response cache.
        Excludes long multi-turn histories, follow-ups, personal inquiries, and live room/visitor queries.
        """
        norm_q = self.normalize_question(user_message or "")
        if not norm_q:
            return False

        history = list(chat_history or [])
        if len(history) > 2:
            return False

        if re.search(
            r"\b(room|rooms|discussion|tutorium|multimedia|workstation|comlab|availab\w*|occupied|reserve|reservation|slot|slots|visitor|visitors|visits?|online\s+now|live|today|right\s+now|currently|my|mine|i\s+am|i\s+have|i\s+borrowed)\b",
            norm_q,
        ):
            return False

        if history and (
            len(norm_q.split()) <= 5
            or re.search(r"\b(it|that|this|those|these|them|he|she|they|more|elaborate)\b", norm_q)
        ):
            return False

        return True

    def tier3_response_cache_key(self, user_message: str) -> str:
        norm = self.normalize_question(user_message)
        digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()
        return f"{AI_TIER3_RESPONSE_CACHE_PREFIX}{digest}"

    def get_tier3_response_cache(
        self,
        user_message: str,
        chat_history: Optional[list] = None,
    ) -> Optional[str]:
        if not self.is_tier3_cache_eligible(user_message, chat_history=chat_history):
            return None
        try:
            val = self._get_cache().get(self.tier3_response_cache_key(user_message))
            if isinstance(val, str):
                cleaned = val.strip()
                if (
                    cleaned
                    and not self.is_negative_or_unindexed_response(cleaned)
                    and not self._stream_buffer.is_incapability_dodge(cleaned)
                ):
                    return cleaned
        except Exception as exc:
            logger.warning("Tier 3 response cache read warning: %s", exc)
        return None

    def store_tier3_response_cache(
        self,
        user_message: str,
        text: str,
        chat_history: Optional[list] = None,
    ) -> None:
        if not text or not str(text).strip():
            return
        if not self.is_tier3_cache_eligible(user_message, chat_history=chat_history):
            return
        cleaned = str(text).strip()
        if (
            self.is_negative_or_unindexed_response(cleaned)
            or self._stream_buffer.is_incapability_dodge(cleaned)
            or is_external_hallucination_output(cleaned)
        ):
            return
        try:
            self._get_cache().set(
                self.tier3_response_cache_key(user_message),
                cleaned,
                timeout=AI_TIER3_RESPONSE_CACHE_TTL,
            )
        except Exception as exc:
            logger.warning("Tier 3 response cache write warning: %s", exc)
