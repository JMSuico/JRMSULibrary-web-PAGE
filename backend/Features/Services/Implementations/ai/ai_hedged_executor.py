from __future__ import annotations

# [Layer: Services/Implementations/ai] — ai_hedged_executor.py
# Pooled HTTP session management, circuit-breaker wrappers, and speculative parallel hedged execution.

import logging
import queue
import threading
import time
from typing import Any, Dict, Generator, List, Optional

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from Features.Services.Implementations.ai.ai_cache_manager import AICacheManager
from Features.Services.Implementations.ai.ai_stream_buffer import AIStreamBuffer
from Features.Services.Interfaces.i_llm_provider import (
    ILLMProviderStrategy,
    LLMGenerationConfig,
    ProviderUnavailableError,
)

logger = logging.getLogger(__name__)

AI_PRIMARY_GREEN_PRIORITY_WINDOW_SECONDS = 3.5
AI_HEDGED_SECONDARY_DELAY_SECONDS = 3.0


class AIHedgedExecutor:
    """Executes speculative parallel hedged streaming and email draft completions across LLM providers."""

    def __init__(
        self,
        provider_registry: Any = None,
        stream_buffer: Optional[AIStreamBuffer] = None,
        cache_manager: Optional[AICacheManager] = None,
        request_timeout: float = 300.0,
        primary_green_priority_window_seconds: float = AI_PRIMARY_GREEN_PRIORITY_WINDOW_SECONDS,
        hedged_secondary_delay_seconds: float = AI_HEDGED_SECONDARY_DELAY_SECONDS,
        service: Any = None,
    ) -> None:
        self._provider_registry = provider_registry
        self._stream_buffer = stream_buffer or AIStreamBuffer(service=service)
        self._cache_manager = cache_manager or AICacheManager(
            stream_buffer=self._stream_buffer,
            service=service,
        )
        self._request_timeout = request_timeout
        self._primary_green_priority_window_seconds = primary_green_priority_window_seconds
        self._hedged_secondary_delay_seconds = hedged_secondary_delay_seconds
        self._service = service
        self._session = self.build_pooled_session()
        self._thread_local_session = threading.local()

    @staticmethod
    def build_pooled_session() -> requests.Session:
        """Creates a persistent HTTP keep-alive session with retry pooling."""
        sess = requests.Session()
        retries = Retry(total=2, backoff_factor=0.2, status_forcelist=[502, 503, 504])
        adapter = HTTPAdapter(pool_connections=10, pool_maxsize=20, max_retries=retries)
        sess.mount("http://", adapter)
        sess.mount("https://", adapter)
        return sess

    def _get_registry(self) -> Any:
        if self._service is not None:
            return self._service.provider_registry
        return self._provider_registry

    def _get_request_timeout(self) -> float:
        if self._service is not None:
            return float(getattr(self._service, "request_timeout", self._request_timeout))
        return float(self._request_timeout)

    def _get_priority_window(self) -> float:
        if self._service is not None:
            return float(
                getattr(
                    self._service,
                    "primary_green_priority_window_seconds",
                    AI_PRIMARY_GREEN_PRIORITY_WINDOW_SECONDS,
                )
            )
        return float(self._primary_green_priority_window_seconds)

    def _get_secondary_delay(self) -> float:
        if self._service is not None:
            return float(
                getattr(
                    self._service,
                    "hedged_secondary_delay_seconds",
                    AI_HEDGED_SECONDARY_DELAY_SECONDS,
                )
            )
        return float(self._hedged_secondary_delay_seconds)

    def get_worker_session(self) -> Any:
        """
        Returns a thread-local pooled requests.Session for concurrent hedged workers
        while preserving unit-test mocks/patches assigned to `service.session`.
        """
        active_session = self._service.session if self._service is not None else self._session
        if type(active_session) is not requests.Session:
            return active_session

        owner = self._service if self._service is not None else self
        local_store = getattr(owner, "_thread_local_session", None)
        if local_store is None:
            local_store = threading.local()
            owner._thread_local_session = local_store
        sess = getattr(local_store, "session", None)
        if sess is None:
            sess = self.build_pooled_session()
            local_store.session = sess
        return sess

    def build_llm_generation_config(
        self,
        options: Optional[Dict[str, Any]] = None,
    ) -> LLMGenerationConfig:
        """Converts adaptive tier option dicts into immutable LLMGenerationConfig."""
        opts = options or {}
        return LLMGenerationConfig(
            max_tokens=int(opts.get("num_predict", 550)),
            temperature=float(opts.get("temperature", 0.2)),
            top_k=opts.get("top_k", 20),
            top_p=opts.get("top_p", 0.85),
            repeat_penalty=opts.get("repeat_penalty", 1.15),
            num_ctx=opts.get("num_ctx", 4096),
            num_thread=opts.get("num_thread", 4),
            connect_timeout_seconds=float(opts.get("connect_timeout_seconds", 10.0)),
            read_timeout_seconds=float(
                opts.get("read_timeout_seconds", self._get_request_timeout())
            ),
        )

    def safe_trip_circuit(
        self,
        provider_id: str,
        retry_after_seconds: int = 60,
        reason: str = "",
        is_permanent_or_auth: bool = False,
    ) -> None:
        registry = self._get_registry()
        try:
            trip_reason = str(reason or "")
            if (
                is_permanent_or_auth
                and "auth" not in trip_reason.lower()
                and "401" not in trip_reason
            ):
                trip_reason = f"[auth] {trip_reason}".strip()
            registry.trip_circuit(
                provider_id,
                retry_after_seconds=retry_after_seconds,
                reason=trip_reason,
            )
        except Exception as e:
            logger.warning("Circuit trip warning for %s: %s", provider_id, e)

    def safe_clear_circuit(self, provider_id: str) -> None:
        registry = self._get_registry()
        try:
            if hasattr(registry, "clear_circuit"):
                registry.clear_circuit(provider_id)
        except Exception as e:
            logger.warning("Circuit clear warning for %s: %s", provider_id, e)

    def get_ai_provider_status(self) -> Dict[str, Any]:
        registry = self._get_registry()
        summary_fn = getattr(registry, "get_provider_status_summary", None)
        if callable(summary_fn):
            try:
                summary = summary_fn()
                if isinstance(summary, dict):
                    return summary
            except Exception as exc:
                logger.warning("Provider status summary error: %s", exc)

        mode = registry.resolve_mode() if hasattr(registry, "resolve_mode") else "claude_first"
        ordered = (
            list(registry.get_ordered_strategies())
            if hasattr(registry, "get_ordered_strategies")
            else []
        )
        active_provider = ordered[0].provider_id if ordered else "ollama"
        providers_info: Dict[str, Any] = {}
        for pid in ("claude", "ollama"):
            prov = registry.get_provider(pid) if hasattr(registry, "get_provider") else None
            configured = bool(prov and prov.is_configured())
            tripped = (
                bool(registry.is_tripped(pid)) if hasattr(registry, "is_tripped") else False
            )
            providers_info[pid] = {
                "provider_id": pid,
                "configured": configured,
                "tripped": tripped,
                "healthy": configured and not tripped,
                "status": "green"
                if (configured and not tripped)
                else ("yellow" if tripped else "unconfigured"),
                "model": getattr(prov, "model_name", ""),
            }
        claude_green = bool(providers_info.get("claude", {}).get("healthy"))
        return {
            "mode": mode,
            "active_provider": active_provider,
            "primary_provider": "claude",
            "fallback_provider": "ollama",
            "claude_green": claude_green,
            "indicator": "green" if claude_green else "fallback",
            "status": "green" if claude_green else "fallback",
            "providers": providers_info,
        }

    def stream_with_hedging(
        self,
        messages: List[Dict[str, str]],
        gen_config: LLMGenerationConfig,
        user_message: str,
        chat_history: Optional[list] = None,
        idempotency_key: Optional[str] = None,
    ) -> Generator[str, None, None]:
        """Runs dual-provider speculative parallel hedged streaming, then sequential fallback."""
        registry = self._get_registry()
        strategies = list(registry.get_ordered_strategies())

        worker_session_fn = (
            self._service._get_worker_session
            if self._service is not None
            else self.get_worker_session
        )
        extract_opening_fn = (
            self._service._try_extract_opening_chunk
            if self._service is not None
            else self._stream_buffer.try_extract_opening_chunk
        )
        drain_fn = (
            self._service._drain_stream_buffer
            if self._service is not None
            else self._stream_buffer.drain_stream_buffer
        )
        finalize_tail_fn = (
            self._service._finalize_tail_buffer
            if self._service is not None
            else self._stream_buffer.finalize_tail_buffer
        )
        is_dodge_fn = (
            self._service._is_incapability_dodge
            if self._service is not None
            else self._stream_buffer.is_incapability_dodge
        )
        clear_circuit_fn = (
            self._service._safe_clear_circuit
            if self._service is not None
            else self.safe_clear_circuit
        )
        trip_circuit_fn = (
            self._service._safe_trip_circuit
            if self._service is not None
            else self.safe_trip_circuit
        )
        store_shadow_fn = (
            self._service._store_late_shadow_cache
            if self._service is not None
            else self._cache_manager.store_late_shadow_cache
        )
        get_shadow_fn = (
            self._service._get_late_shadow_cache
            if self._service is not None
            else self._cache_manager.get_late_shadow_cache
        )
        commit_idem_fn = (
            self._service._commit_idempotency_result
            if self._service is not None
            else self._cache_manager.commit_idempotency_result
        )
        store_tier3_fn = (
            self._service._store_tier3_response_cache
            if self._service is not None
            else self._cache_manager.store_tier3_response_cache
        )
        yield_words_fn = (
            self._service._yield_word_chunks
            if self._service is not None
            else self._stream_buffer.yield_word_chunks
        )

        if len(strategies) >= 2:
            primary_strategy = strategies[0]
            secondary_strategy = strategies[1]
            winner_lock = threading.Lock()
            winner_holder: Dict[str, Optional[str]] = {"id": None}

            def _make_worker_state(strat: ILLMProviderStrategy) -> Dict[str, Any]:
                return {
                    "strategy": strat,
                    "opening_ready_event": threading.Event(),
                    "done_event": threading.Event(),
                    "chunk_queue": queue.Queue(),
                    "opening_chunk": None,
                    "failed": False,
                    "midstream_error": False,
                    "collected_parts": [],
                    "shadow_cached": False,
                }

            p_state = _make_worker_state(primary_strategy)
            s_state = _make_worker_state(secondary_strategy)

            def _run_hedged_worker(state: Dict[str, Any]) -> None:
                strat: ILLMProviderStrategy = state["strategy"]
                has_opening = False
                opening_buffer = ""
                stream_buffer = ""
                try:
                    for token in strat.stream_chat(messages, gen_config, worker_session_fn()):
                        if not token:
                            continue

                        if not has_opening:
                            opening_buffer += token
                            status, out_chunk, remainder, opening_buffer = extract_opening_fn(
                                opening_buffer,
                                user_message=user_message,
                                reject_dodge=True,
                            )
                            if status == "dodge":
                                logger.info(
                                    "Hedged worker discarded dodge opening from %s.",
                                    strat.provider_id,
                                )
                                state["failed"] = True
                                return
                            if status == "need_more":
                                continue

                            has_opening = True
                            state["opening_chunk"] = out_chunk
                            state["collected_parts"].append(out_chunk)
                            state["opening_ready_event"].set()
                            if remainder:
                                stream_buffer += remainder
                        else:
                            stream_buffer += token

                        if has_opening:
                            flushed_chunks, stream_buffer = drain_fn(
                                stream_buffer,
                                user_message=user_message,
                            )
                            for seg_chunk in flushed_chunks:
                                state["collected_parts"].append(seg_chunk)
                                state["chunk_queue"].put(seg_chunk)

                    if not has_opening:
                        if opening_buffer.strip():
                            if is_dodge_fn(opening_buffer):
                                state["failed"] = True
                                return
                            trailing_ws = opening_buffer[len(opening_buffer.rstrip()) :]
                            finalized_opening = finalize_tail_fn(
                                opening_buffer,
                                committed_parts=[],
                                user_message=user_message,
                            )
                            if finalized_opening and not is_dodge_fn(finalized_opening):
                                has_opening = True
                                out_chunk = finalized_opening + trailing_ws
                                state["opening_chunk"] = out_chunk
                                state["collected_parts"].append(out_chunk)
                                state["opening_ready_event"].set()
                        if not has_opening:
                            state["failed"] = True
                            return
                    elif stream_buffer:
                        finalized = finalize_tail_fn(
                            stream_buffer,
                            committed_parts=state["collected_parts"],
                            user_message=user_message,
                        )
                        stream_buffer = ""
                        if finalized:
                            state["collected_parts"].append(finalized)
                            state["chunk_queue"].put(finalized)

                    if has_opening:
                        clear_circuit_fn(strat.provider_id)

                except ProviderUnavailableError as err:
                    logger.warning(
                        "Hedged provider %s unavailable (has_opening=%s): %s",
                        strat.provider_id,
                        has_opening,
                        err,
                    )
                    trip_circuit_fn(
                        strat.provider_id,
                        retry_after_seconds=getattr(err, "retry_after_seconds", 60),
                        reason=str(err),
                        is_permanent_or_auth=bool(getattr(err, "is_permanent_or_auth", False)),
                    )
                    if not has_opening:
                        state["failed"] = True
                    else:
                        state["midstream_error"] = True
                        if stream_buffer:
                            finalized = finalize_tail_fn(
                                stream_buffer,
                                committed_parts=state["collected_parts"],
                                user_message=user_message,
                            )
                            stream_buffer = ""
                            if finalized:
                                state["collected_parts"].append(finalized)
                                state["chunk_queue"].put(finalized)
                except Exception as exc:
                    logger.error(
                        "Hedged provider %s error (has_opening=%s): %s",
                        strat.provider_id,
                        has_opening,
                        exc,
                    )
                    if not has_opening:
                        trip_circuit_fn(
                            strat.provider_id,
                            retry_after_seconds=60,
                            reason=str(exc),
                        )
                        state["failed"] = True
                    else:
                        state["midstream_error"] = True
                finally:
                    state["chunk_queue"].put(None)
                    state["done_event"].set()
                    state["opening_ready_event"].set()
                    with winner_lock:
                        win_id = winner_holder["id"]
                        if (
                            win_id is not None
                            and win_id != strat.provider_id
                            and not state["shadow_cached"]
                            and state["collected_parts"]
                        ):
                            state["shadow_cached"] = True
                            full_late_text = "".join(state["collected_parts"]).strip()
                        else:
                            full_late_text = ""
                    if full_late_text:
                        store_shadow_fn(user_message, strat.provider_id, full_late_text)

            is_tripped_fn = getattr(registry, "is_tripped", None)
            primary_tripped = (
                bool(is_tripped_fn(primary_strategy.provider_id))
                if callable(is_tripped_fn)
                else False
            )
            primary_green = primary_strategy.provider_id == "claude" and not primary_tripped
            priority_window = self._get_priority_window()
            configured_secondary_delay = self._get_secondary_delay()
            effective_secondary_delay = (
                min(max(0.0, configured_secondary_delay), max(0.0, priority_window))
                if primary_green
                else 0.0
            )

            t_primary = threading.Thread(target=_run_hedged_worker, args=(p_state,), daemon=True)
            t_secondary = threading.Thread(target=_run_hedged_worker, args=(s_state,), daemon=True)
            race_start = time.monotonic()
            t_primary.start()
            secondary_started = False
            if effective_secondary_delay <= 0.0:
                secondary_started = True
                t_secondary.start()

            winner_state: Optional[Dict[str, Any]] = None
            loser_state: Optional[Dict[str, Any]] = None

            while winner_state is None:
                p_ready = p_state["opening_chunk"] is not None
                p_dead = p_state["failed"] or (p_state["done_event"].is_set() and not p_ready)

                if p_ready:
                    winner_state = p_state
                    loser_state = s_state if secondary_started else None
                    break

                elapsed = time.monotonic() - race_start
                if not secondary_started and (p_dead or elapsed >= effective_secondary_delay):
                    secondary_started = True
                    t_secondary.start()

                if secondary_started:
                    s_ready = s_state["opening_chunk"] is not None
                    s_dead = s_state["failed"] or (s_state["done_event"].is_set() and not s_ready)

                    if s_ready:
                        if p_dead or not primary_green or elapsed >= priority_window:
                            winner_state = s_state
                            loser_state = p_state
                            break

                    if p_dead and s_dead:
                        break

                time.sleep(0.015)

            if winner_state is not None and winner_state["opening_chunk"] is not None:
                late_to_cache = ""
                loser_id = ""
                with winner_lock:
                    winner_holder["id"] = winner_state["strategy"].provider_id
                    if (
                        loser_state is not None
                        and loser_state["done_event"].is_set()
                        and not loser_state["shadow_cached"]
                        and loser_state["collected_parts"]
                    ):
                        loser_state["shadow_cached"] = True
                        late_to_cache = "".join(loser_state["collected_parts"]).strip()
                        loser_id = loser_state["strategy"].provider_id
                if late_to_cache and loser_id:
                    store_shadow_fn(user_message, loser_id, late_to_cache)

                committed_parts: List[str] = [winner_state["opening_chunk"]]
                yield winner_state["opening_chunk"]

                while True:
                    next_chunk = winner_state["chunk_queue"].get()
                    if next_chunk is None:
                        break
                    committed_parts.append(next_chunk)
                    yield next_chunk

                final_text = "".join(committed_parts).strip()
                if final_text:
                    commit_idem_fn(idempotency_key, final_text)
                    if not winner_state.get("midstream_error"):
                        store_tier3_fn(
                            user_message,
                            final_text,
                            chat_history=chat_history,
                        )
                return

            strategies = strategies[2:]

        for idx, strategy in enumerate(strategies):
            has_backup = idx < (len(strategies) - 1)
            has_flushed = False
            opening_buffer = ""
            stream_buffer = ""
            committed_parts = []

            try:
                for token in strategy.stream_chat(messages, gen_config, worker_session_fn()):
                    if not token:
                        continue

                    if not has_flushed:
                        opening_buffer += token
                        status, out_chunk, remainder, opening_buffer = extract_opening_fn(
                            opening_buffer,
                            user_message=user_message,
                            reject_dodge=has_backup,
                        )
                        if status == "dodge":
                            logger.info(
                                "Single-Winner gate discarded dodge opening from %s; escalating to backup.",
                                strategy.provider_id,
                            )
                            opening_buffer = ""
                            break
                        if status == "need_more":
                            continue

                        has_flushed = True
                        committed_parts.append(out_chunk)
                        yield out_chunk

                        if remainder:
                            stream_buffer += remainder
                    else:
                        stream_buffer += token

                    if has_flushed:
                        flushed_chunks, stream_buffer = drain_fn(
                            stream_buffer,
                            user_message=user_message,
                        )
                        for out_chunk in flushed_chunks:
                            committed_parts.append(out_chunk)
                            yield out_chunk

                if not has_flushed:
                    if opening_buffer.strip():
                        if has_backup and is_dodge_fn(opening_buffer):
                            logger.info(
                                "Single-Winner gate discarded EOF dodge from %s; escalating to backup.",
                                strategy.provider_id,
                            )
                            continue
                        trailing_ws = opening_buffer[len(opening_buffer.rstrip()) :]
                        finalized_opening = finalize_tail_fn(
                            opening_buffer,
                            committed_parts=[],
                            user_message=user_message,
                        )
                        if finalized_opening and not (has_backup and is_dodge_fn(finalized_opening)):
                            has_flushed = True
                            out_chunk = finalized_opening + trailing_ws
                            committed_parts.append(out_chunk)
                            yield out_chunk
                    if not has_flushed:
                        continue
                elif stream_buffer:
                    finalized = finalize_tail_fn(
                        stream_buffer,
                        committed_parts=committed_parts,
                        user_message=user_message,
                    )
                    stream_buffer = ""
                    if finalized:
                        committed_parts.append(finalized)
                        yield finalized

                if has_flushed:
                    clear_circuit_fn(strategy.provider_id)
                    final_text = "".join(committed_parts).strip()
                    if final_text:
                        commit_idem_fn(idempotency_key, final_text)
                        store_tier3_fn(
                            user_message,
                            final_text,
                            chat_history=chat_history,
                        )
                    return

            except ProviderUnavailableError as err:
                logger.warning(
                    "Provider %s unavailable (has_flushed=%s): %s",
                    strategy.provider_id,
                    has_flushed,
                    err,
                )
                trip_circuit_fn(
                    strategy.provider_id,
                    retry_after_seconds=getattr(err, "retry_after_seconds", 60),
                    reason=str(err),
                    is_permanent_or_auth=bool(getattr(err, "is_permanent_or_auth", False)),
                )
                if has_flushed:
                    if stream_buffer:
                        finalized = finalize_tail_fn(
                            stream_buffer,
                            committed_parts=committed_parts,
                            user_message=user_message,
                        )
                        if finalized:
                            committed_parts.append(finalized)
                            yield finalized
                    final_text = "".join(committed_parts).strip()
                    if final_text:
                        commit_idem_fn(idempotency_key, final_text)
                    return
                continue
            except Exception as exc:
                logger.error(
                    "Error communicating with provider %s (has_flushed=%s): %s",
                    strategy.provider_id,
                    has_flushed,
                    exc,
                )
                if not has_flushed:
                    trip_circuit_fn(
                        strategy.provider_id,
                        retry_after_seconds=60,
                        reason=str(exc),
                    )
                    continue
                final_text = "".join(committed_parts).strip()
                if final_text:
                    commit_idem_fn(idempotency_key, final_text)
                return

        shadow_fallback = get_shadow_fn(user_message)
        if shadow_fallback:
            commit_idem_fn(idempotency_key, shadow_fallback)
            yield from yield_words_fn(shadow_fallback)
            return

        yield (
            "I'm currently unable to reach my AI engines right now. "
            "Please try again in a moment, or use the 'Send an Email' option to contact our Campus Librarian."
        )

    def execute_draft_strategy(
        self,
        strategy: ILLMProviderStrategy,
        messages: List[Dict[str, str]],
        gen_config: LLMGenerationConfig,
        safe_message: str,
    ) -> Optional[str]:
        """Executes a single non-streaming email draft completion with circuit tracking & sanitization."""
        worker_session_fn = (
            self._service._get_worker_session
            if self._service is not None
            else self.get_worker_session
        )
        sanitize_fn = (
            self._service._sanitize_llm_output
            if self._service is not None
            else self._stream_buffer.sanitize_llm_output
        )
        is_dodge_fn = (
            self._service._is_incapability_dodge
            if self._service is not None
            else self._stream_buffer.is_incapability_dodge
        )
        clear_circuit_fn = (
            self._service._safe_clear_circuit
            if self._service is not None
            else self.safe_clear_circuit
        )
        trip_circuit_fn = (
            self._service._safe_trip_circuit
            if self._service is not None
            else self.safe_trip_circuit
        )

        try:
            raw_draft = strategy.complete_chat(messages, gen_config, worker_session_fn())
            draft = str(raw_draft or "").strip()
            if draft:
                sanitized_draft = sanitize_fn(
                    draft,
                    user_message=safe_message,
                    strip_unapproved_urls=True,
                    trim_incomplete=False,
                ).strip()
                if sanitized_draft and not is_dodge_fn(sanitized_draft):
                    clear_circuit_fn(strategy.provider_id)
                    return sanitized_draft
        except ProviderUnavailableError as err:
            logger.warning(
                "Draft reply provider %s unavailable: %s",
                strategy.provider_id,
                err,
            )
            trip_circuit_fn(
                strategy.provider_id,
                retry_after_seconds=getattr(err, "retry_after_seconds", 60),
                reason=str(err),
                is_permanent_or_auth=bool(getattr(err, "is_permanent_or_auth", False)),
            )
        except Exception as e:
            logger.warning("Draft reply provider %s failed: %s. Trying next.", strategy.provider_id, e)
            trip_circuit_fn(
                strategy.provider_id,
                retry_after_seconds=60,
                reason=str(e),
            )
        return None

    def complete_draft_with_hedging(
        self,
        messages: List[Dict[str, str]],
        gen_config: LLMGenerationConfig,
        safe_message: str,
        idempotency_key: Optional[str] = None,
    ) -> Optional[str]:
        """Runs dual-provider speculative parallel hedged email draft completion with fallback."""
        registry = self._get_registry()
        strategies = list(registry.get_ordered_strategies())

        execute_draft_fn = (
            self._service._execute_draft_strategy
            if self._service is not None
            else self.execute_draft_strategy
        )
        commit_idem_fn = (
            self._service._commit_idempotency_result
            if self._service is not None
            else self._cache_manager.commit_idempotency_result
        )

        if len(strategies) >= 2:
            primary_strategy = strategies[0]
            secondary_strategy = strategies[1]

            def _make_draft_state(strat: ILLMProviderStrategy) -> Dict[str, Any]:
                return {
                    "strategy": strat,
                    "done_event": threading.Event(),
                    "result": None,
                    "failed": False,
                }

            p_state = _make_draft_state(primary_strategy)
            s_state = _make_draft_state(secondary_strategy)

            def _run_draft_worker(state: Dict[str, Any]) -> None:
                try:
                    res = execute_draft_fn(
                        state["strategy"], messages, gen_config, safe_message
                    )
                    if res:
                        state["result"] = res
                    else:
                        state["failed"] = True
                finally:
                    state["done_event"].set()

            is_tripped_fn = getattr(registry, "is_tripped", None)
            primary_tripped = (
                bool(is_tripped_fn(primary_strategy.provider_id))
                if callable(is_tripped_fn)
                else False
            )
            primary_green = primary_strategy.provider_id == "claude" and not primary_tripped
            configured_secondary_delay = self._get_secondary_delay()
            priority_window = min(3.0, self._get_priority_window())
            effective_secondary_delay = (
                min(max(0.0, configured_secondary_delay), 2.5, max(0.0, priority_window))
                if primary_green
                else 0.0
            )

            t_primary = threading.Thread(target=_run_draft_worker, args=(p_state,), daemon=True)
            t_secondary = threading.Thread(target=_run_draft_worker, args=(s_state,), daemon=True)
            race_start = time.monotonic()
            t_primary.start()
            secondary_started = False
            if effective_secondary_delay <= 0.0:
                secondary_started = True
                t_secondary.start()

            while True:
                p_ready = p_state["result"] is not None
                p_dead = p_state["failed"] or (p_state["done_event"].is_set() and not p_ready)
                if p_ready:
                    commit_idem_fn(idempotency_key, p_state["result"])
                    return p_state["result"]

                elapsed = time.monotonic() - race_start
                if not secondary_started and (p_dead or elapsed >= effective_secondary_delay):
                    secondary_started = True
                    t_secondary.start()

                if secondary_started:
                    s_ready = s_state["result"] is not None
                    s_dead = s_state["failed"] or (s_state["done_event"].is_set() and not s_ready)
                    if s_ready and (p_dead or not primary_green or elapsed >= priority_window):
                        commit_idem_fn(idempotency_key, s_state["result"])
                        return s_state["result"]
                    if p_dead and s_dead:
                        break

                time.sleep(0.015)

            strategies = strategies[2:]

        for strategy in strategies:
            sanitized_draft = execute_draft_fn(strategy, messages, gen_config, safe_message)
            if sanitized_draft:
                commit_idem_fn(idempotency_key, sanitized_draft)
                return sanitized_draft

        return None
