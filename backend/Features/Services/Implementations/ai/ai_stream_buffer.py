from __future__ import annotations

# [Layer: Services/Implementations/ai] — ai_stream_buffer.py
# Stream chunk buffering, sentence boundary detection, and LLM output/prompt sanitization.

import difflib
import logging
import re
from typing import Any, Callable, Generator, List, Optional, Tuple
from urllib.parse import urlparse

from Features.Helpers.library_system_knowledge import (
    build_closed_world_refusal,
    extract_ungrounded_person_query,
    is_external_hallucination_output,
)

logger = logging.getLogger(__name__)

AI_OPENING_BUFFER_MAX_CHARS = 64
AI_CLAUSE_FLUSH_MIN_CHARS = 32

APPROVED_LIBRARY_DOMAINS = (
    "jrmsukc-library.online",
    "jrmsukclibrary.com",
    "jrmsu.edu.ph",
    "jrmsu-arms.online",
    "jrmsu.online",
)


class AIStreamBuffer:
    """Handles stream opening/sentence buffering, output sanitization, and dodge detection."""

    _DODGE_PHRASE_PATTERNS = (
        re.compile(r"\bi\s+(?:don't|do\s+not)\s+know\b", re.IGNORECASE),
        re.compile(r"\bnot\s+reachable\b", re.IGNORECASE),
        re.compile(r"\b(?:i\s+am|i'm|as)\s+an\s+ai\b", re.IGNORECASE),
        re.compile(r"\b(?:cannot|can't|unable\s+to)\s+answer\b", re.IGNORECASE),
        re.compile(r"\b(?:cannot|can't)\s+assist\b", re.IGNORECASE),
        re.compile(r"\bi'm\s+sorry,?\s+but\s+i\s+(?:cannot|can't)\b", re.IGNORECASE),
        re.compile(r"\b(?:i\s+am|i'm)\s+not\s+sure\b", re.IGNORECASE),
        re.compile(r"\bcurrently\s+offline\b", re.IGNORECASE),
        re.compile(r"\bbeyond\s+my\s+(?:knowledge|capabilities)\b", re.IGNORECASE),
    )

    def __init__(
        self,
        inventory_fallback_getter: Optional[Callable[[], Tuple[dict, Any]]] = None,
        service: Any = None,
    ) -> None:
        self._inventory_fallback_getter = inventory_fallback_getter
        self._service = service

    @staticmethod
    def strip_rizal_greeting(text: str) -> str:
        """Strips accidental model hallucination addressing the user as Rizal."""
        if not text:
            return text
        cleaned = re.sub(
            r"^(?:hello|hi|hey|greetings|good\s+(?:morning|afternoon|evening)),?\s+rizal(?:[!,.]|\s)*",
            "",
            text,
            flags=re.IGNORECASE,
        )
        if cleaned and cleaned != text:
            cleaned = cleaned.strip()
            if cleaned and cleaned[0].islower():
                cleaned = cleaned[0].upper() + cleaned[1:]
            return cleaned
        return text

    @staticmethod
    def strip_html(html_text: str) -> str:
        """Strips HTML tags and condenses whitespace for clean CMS text."""
        if not html_text:
            return ""
        text = re.sub(r"<li[^>]*>", "\n- ", str(html_text), flags=re.IGNORECASE)
        text = re.sub(r"<br\s*/?>|</p>|</div>|</h\d>", "\n", text, flags=re.IGNORECASE)
        text = re.sub(r"<[^>]+>", " ", text)
        lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines()]
        return "\n".join([line for line in lines if line])

    @staticmethod
    def sanitize_untrusted_prompt_text(
        text: Any,
        max_len: int = 2000,
        single_line: bool = False,
    ) -> str:
        """
        Strips control characters, invisible Unicode overrides, and prompt/delimiter breakout
        tokens from untrusted user input before placing it inside delimited prompt blocks.
        """
        if text is None:
            return ""
        cleaned = str(text)
        if single_line:
            cleaned = re.sub(
                r"[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+",
                " ",
                cleaned,
            )
        else:
            cleaned = re.sub(
                r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]",
                "",
                cleaned,
            )

        cleaned = re.sub(
            r"</?\s*(?:untrusted_email_data|untrusted_user_query|untrusted_chat_history|system|instruction)\s*>",
            " ",
            cleaned,
            flags=re.IGNORECASE,
        )
        cleaned = re.sub(
            r"<\|(?:im_start|im_end|system|assistant|user|endoftext)\|>|\[/?INST\]|<<?/?SYS>>",
            " ",
            cleaned,
            flags=re.IGNORECASE,
        )

        if single_line:
            cleaned = re.sub(r"\s+", " ", cleaned)
        return cleaned.strip()[:max_len]

    @staticmethod
    def is_approved_library_url(url: str) -> bool:
        """Returns True only for http(s) URLs whose hostname is on an approved library domain."""
        if not url:
            return False
        try:
            parsed = urlparse(url.strip())
        except Exception as exc:
            logger.debug("URL parse failed during domain check: %s", exc)
            return False
        if parsed.scheme.lower() not in ("http", "https"):
            return False
        hostname = (parsed.hostname or "").lower().rstrip(".")
        if not hostname:
            return False
        return any(
            hostname == domain or hostname.endswith("." + domain)
            for domain in APPROVED_LIBRARY_DOMAINS
        )

    @staticmethod
    def strip_dangerous_html_and_scripts(text: str) -> str:
        """Removes script/style/iframe blocks, dangerous URI schemes, and HTML tags from LLM outputs."""
        if not text:
            return text
        cleaned = re.sub(
            r"<\s*(script|style|iframe|object|embed|svg)\b[^>]*>.*?<\s*/\s*\1\s*>",
            "",
            text,
            flags=re.IGNORECASE | re.DOTALL,
        )
        cleaned = re.sub(
            r'\b(?:javascript|vbscript)\s*:[^\s<>"\'\)\]]*|data\s*:\s*text/html[^\s<>"\'\)\]]*',
            "[removed unsafe link]",
            cleaned,
            flags=re.IGNORECASE,
        )
        cleaned = re.sub(r"</?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^>]*)?/?>", "", cleaned)
        return cleaned

    @classmethod
    def sanitize_unapproved_external_urls(cls, text: str) -> str:
        """
        Strips Markdown links and raw external URLs that do not point to approved
        library domains (e.g., jrmsukc-library.online, jrmsukclibrary.com, jrmsu.edu.ph).
        """
        if not text:
            return text

        def _replace_markdown_link(match: re.Match) -> str:
            label = (match.group(1) or "").strip()
            raw_target = (match.group(2) or "").strip()
            url = raw_target.split()[0].strip("<>")
            if cls.is_approved_library_url(url):
                return f"{label} ({url})" if label else url
            return "[removed external link]"

        cleaned = re.sub(r"\[([^\]]*)\]\(([^)]+)\)", _replace_markdown_link, text)

        def _replace_bare_url(match: re.Match) -> str:
            raw_url = match.group(0)
            stripped_url = raw_url.rstrip(".,;:!?")
            trailing = raw_url[len(stripped_url) :]
            if cls.is_approved_library_url(stripped_url):
                return raw_url
            return f"[removed external link]{trailing}"

        cleaned = re.sub(
            r'https?://[^\s<>"\'\)\]]+',
            _replace_bare_url,
            cleaned,
            flags=re.IGNORECASE,
        )

        def _replace_bare_www(match: re.Match) -> str:
            raw_host = match.group(0)
            stripped_host = raw_host.rstrip(".,;:!?")
            trailing = raw_host[len(stripped_host) :]
            if cls.is_approved_library_url(f"https://{stripped_host}"):
                return raw_host
            return f"[removed external link]{trailing}"

        cleaned = re.sub(
            r'\bwww\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:[^\s<>"\'\)\]]*)?',
            _replace_bare_www,
            cleaned,
            flags=re.IGNORECASE,
        )
        return cleaned

    @staticmethod
    def trim_incomplete_sentence(text: str) -> str:
        """
        Trims trailing cut-off sentence fragments if LLM output stopped prematurely due to token budget.
        """
        if not text:
            return text
        text = text.rstrip()
        terminators = (".", "!", "?", '."', '!"', '?"', ":\n", ")\n", ")")
        if text.endswith(terminators):
            return text
        match = re.search(r"([.!?])(?:\s+[^.!?]*$)", text)
        if match:
            trimmed = text[: match.start() + 1].strip()
            if len(trimmed) > 30:
                return trimmed
        return text

    @classmethod
    def is_incapability_dodge(cls, text: str) -> bool:
        """Detects empty output or obvious local incapability/dodge phrases before stream flush."""
        if not text or not text.strip():
            return True
        normalized = text.replace("\u2019", "'").replace("\u2018", "'").strip()
        return any(pattern.search(normalized) for pattern in cls._DODGE_PHRASE_PATTERNS)

    @staticmethod
    def ends_with_sentence_terminator(text: str) -> bool:
        stripped = (text or "").rstrip()
        if not stripped:
            return False
        return stripped.endswith((".", "!", "?", '."', '!"', '?"', ")"))

    @classmethod
    def finalize_complete_sentence(
        cls,
        text: str,
        has_prior_complete_sentence: bool = False,
    ) -> str:
        """
        Ensures streamed output on EOF never leaves a dangling mid-sentence fragment.
        """
        cleaned = (text or "").strip()
        if not cleaned:
            return ""
        if cls.ends_with_sentence_terminator(cleaned):
            return cleaned

        match = re.search(r"([.!?])(?:\s+[^.!?]*$)", cleaned)
        if match:
            trimmed = cleaned[: match.start() + 1].strip()
            if trimmed:
                return trimmed

        if has_prior_complete_sentence:
            return ""

        cleaned = re.sub(r"[,;:\-\s]+$", "", cleaned)
        cleaned = re.sub(
            r"\b(?:and|or|but|with|to|of|for|in|on|at|by|from|the|a|an|that|which|is|are)\s*$",
            "",
            cleaned,
            flags=re.IGNORECASE,
        ).strip()
        cleaned = re.sub(r"[,;:\-\s]+$", "", cleaned)
        if not cleaned:
            return ""
        if not cls.ends_with_sentence_terminator(cleaned):
            cleaned = f"{cleaned}."
        return cleaned

    @staticmethod
    def find_sentence_flush_index(text: str) -> int:
        """
        Returns index immediately after first newline, sentence terminator + whitespace,
        or (once buffered >= AI_CLAUSE_FLUSH_MIN_CHARS) clause punctuation + whitespace
        followed by the next token, or word-boundary cap at AI_OPENING_BUFFER_MAX_CHARS.
        """
        newline_idx = text.find("\n")
        sent_match = re.search(r"[.!?]\s", text)
        if newline_idx != -1 and (not sent_match or newline_idx < sent_match.end()):
            return newline_idx + 1
        if sent_match:
            return sent_match.end()
        if len(text) >= AI_CLAUSE_FLUSH_MIN_CHARS:
            clause_match = re.search(r"[,;:]\s+\S", text)
            if clause_match:
                return clause_match.end() - 1
            if len(text) >= AI_OPENING_BUFFER_MAX_CHARS:
                trimmed = text.rstrip()
                last_space = trimmed.rfind(" ")
                if last_space >= 24 and last_space < len(text) - 1:
                    return last_space + 1
                if len(text) >= (AI_OPENING_BUFFER_MAX_CHARS * 2):
                    return len(text)
        return -1

    @staticmethod
    def find_opening_flush_index(stripped_opening: str) -> int:
        """
        Finds the opening buffer flush split point once >= AI_CLAUSE_FLUSH_MIN_CHARS
        (32 chars) on sentence/newline/clause boundaries, capped at AI_OPENING_BUFFER_MAX_CHARS (64).
        """
        if len(stripped_opening) < AI_CLAUSE_FLUSH_MIN_CHARS:
            return -1

        last_end = -1
        for match in re.finditer(r"(?:\n|[.!?]\s|[,;:]\s+\S)", stripped_opening):
            if match.group(0)[0] in (",", ";", ":"):
                last_end = match.end() - 1
            else:
                last_end = match.end()

        if last_end != -1:
            return last_end

        if len(stripped_opening) >= AI_OPENING_BUFFER_MAX_CHARS:
            last_space = stripped_opening.rfind(" ")
            return (last_space + 1) if last_space >= 24 else len(stripped_opening)

        return -1

    def _get_inventory_and_batch(self) -> Tuple[dict, Any]:
        if self._inventory_fallback_getter is not None:
            try:
                return self._inventory_fallback_getter()
            except Exception as exc:
                logger.warning("Inventory fallback getter warning: %s", exc)
        if self._service is not None:
            try:
                return (
                    self._service._get_book_inventory_summary(),
                    self._service._get_display_batch(),
                )
            except Exception as exc:
                logger.warning("Service inventory fallback warning: %s", exc)
        return {"picture_count": 135}, None

    def sanitize_llm_output(
        self,
        text: str,
        user_message: str = "",
        strip_unapproved_urls: bool = False,
        trim_incomplete: bool = True,
    ) -> str:
        """
        Post-generation output guardrail for Tier 3 0.5B LLM fallback and email drafts.
        Strips role-inversion greetings, dangerous HTML/scripts, optional unapproved external
        URLs, and intercepts pre-trained external hallucinations.
        """
        cleaned = self.strip_rizal_greeting(text)
        if not cleaned:
            return cleaned

        cleaned = self.strip_dangerous_html_and_scripts(cleaned)
        if strip_unapproved_urls:
            cleaned = self.sanitize_unapproved_external_urls(cleaned)
        cleaned = cleaned.strip()
        if not cleaned:
            return cleaned

        if is_external_hallucination_output(cleaned):
            subject = extract_ungrounded_person_query(user_message) or ""
            return build_closed_world_refusal(subject)

        lower_out = cleaned.lower()
        hallucination_markers = [
            "alibaba cloud",
            "qwen",
            "large-scale text-based ai model",
            "large-scale machine learning model",
            "i don't have personal characteristics",
            "art of war",
            "sapiens",
            "the alchemist",
            "braveheart",
            "william shakespeare",
            "philippine library association",
            "junior college system",
            "uopac room",
            "search for room reservation",
        ]
        if any(marker in lower_out for marker in hallucination_markers):
            inv, disp_batch = self._get_inventory_and_batch()
            batch_name = getattr(disp_batch, "name", "Batch 1 2026") if disp_batch else "Batch 1 2026"
            return (
                "I am Rizal, the AI Assistant for the JRMSU Katipunan Campus Library! "
                f"Based on our live library database, we currently have {inv.get('picture_count', 135)} Newly Acquired Book "
                f"cover photos in '{batch_name}', 60 E-Resource Academic Department folders, 23 Online Databases, "
                "and 17 Library Services open Monday to Friday (7:00 AM - 7:00 PM). "
                "For specialized inquiries, feel free to click 'Send an Email' below to message our Campus Librarian!"
            )

        if re.search(r"\b([3-9]|\d{2,})(st|nd|rd|th)?\s+floor\b|\bfloor\s+([3-9]|\d{2,})\b", lower_out):
            return (
                "The JRMSU Katipunan Campus Library building features 2 floors (1st Floor and 2nd Floor). "
                "There are no 3rd, 4th, or higher floors in our library building. "
                "Please visit our Physical Setup page at /physical-setup to view all 37 verified library zones."
            )

        if trim_incomplete:
            cleaned = self.trim_incomplete_sentence(cleaned)

        return cleaned

    def try_extract_opening_chunk(
        self,
        opening_buffer: str,
        user_message: str,
        reject_dodge: bool = True,
    ) -> Tuple[str, str, str, str]:
        """
        Validates and extracts the opening stream chunk once enough context is buffered.
        Returns (status, out_chunk, remainder, updated_opening_buffer) where status is
        one of 'need_more', 'dodge', or 'ready'.
        """
        stripped_opening = opening_buffer.lstrip()
        if not stripped_opening:
            return ("need_more", "", "", opening_buffer)

        flush_idx = self.find_opening_flush_index(stripped_opening)
        if flush_idx == -1:
            return ("need_more", "", "", opening_buffer)

        if reject_dodge and self.is_incapability_dodge(stripped_opening):
            return ("dodge", "", "", "")

        lead_len = len(opening_buffer) - len(stripped_opening)
        split_at = lead_len + flush_idx
        opening_segment = opening_buffer[:split_at]
        remainder = opening_buffer[split_at:]

        if reject_dodge and self.is_incapability_dodge(opening_segment):
            return ("dodge", "", "", "")

        trailing_ws = opening_segment[len(opening_segment.rstrip()) :]
        sanitize_fn = (
            self._service._sanitize_llm_output
            if self._service is not None
            else self.sanitize_llm_output
        )
        sanitized_opening = sanitize_fn(
            opening_segment,
            user_message=user_message,
            strip_unapproved_urls=True,
            trim_incomplete=False,
        )
        if reject_dodge and (not sanitized_opening or self.is_incapability_dodge(sanitized_opening)):
            return ("dodge", "", "", "")

        if not sanitized_opening:
            return ("need_more", "", "", remainder)

        return ("ready", sanitized_opening + trailing_ws, remainder, "")

    def drain_stream_buffer(
        self,
        stream_buffer: str,
        user_message: str,
    ) -> Tuple[List[str], str]:
        """Flushes all complete sentence/clause segments from stream_buffer."""
        chunks: List[str] = []
        sanitize_fn = (
            self._service._sanitize_llm_output
            if self._service is not None
            else self.sanitize_llm_output
        )
        while stream_buffer:
            flush_idx = self.find_sentence_flush_index(stream_buffer)
            if flush_idx == -1:
                break
            segment = stream_buffer[:flush_idx]
            stream_buffer = stream_buffer[flush_idx:]
            trailing_ws = segment[len(segment.rstrip()) :]
            sanitized = sanitize_fn(
                segment,
                user_message=user_message,
                strip_unapproved_urls=True,
                trim_incomplete=False,
            )
            if sanitized:
                chunks.append(sanitized + trailing_ws)
        return chunks, stream_buffer

    def finalize_tail_buffer(
        self,
        tail_text: str,
        committed_parts: List[str],
        user_message: str,
    ) -> str:
        """Sanitizes and sentence-finalizes any remaining buffered tail on EOF or error."""
        if not tail_text:
            return ""
        sanitize_fn = (
            self._service._sanitize_llm_output
            if self._service is not None
            else self.sanitize_llm_output
        )
        sanitized = sanitize_fn(
            tail_text,
            user_message=user_message,
            strip_unapproved_urls=True,
            trim_incomplete=False,
        )
        prior_complete = self.ends_with_sentence_terminator("".join(committed_parts))
        return self.finalize_complete_sentence(
            sanitized,
            has_prior_complete_sentence=prior_complete,
        )

    @staticmethod
    def is_duplicate_seen_answer(candidate: str, seen_answers: Optional[list]) -> bool:
        """Returns True if candidate is an exact or near-duplicate (>=0.88) of a previously seen answer."""
        if not candidate or not seen_answers:
            return False
        cand_norm = re.sub(r"\s+", " ", str(candidate).strip().lower())
        if not cand_norm:
            return False
        for prev in seen_answers:
            if not isinstance(prev, str) or not prev.strip():
                continue
            prev_norm = re.sub(r"\s+", " ", prev.strip().lower())
            if cand_norm == prev_norm:
                return True
            if len(cand_norm) >= 80 and len(prev_norm) >= 80:
                ratio = difflib.SequenceMatcher(None, cand_norm[:800], prev_norm[:800]).ratio()
                if ratio >= 0.88:
                    return True
        return False

    @staticmethod
    def yield_word_chunks(text: str) -> Generator[str, None, None]:
        words = text.split(" ")
        for i, word in enumerate(words):
            yield word + (" " if i < len(words) - 1 else "")
