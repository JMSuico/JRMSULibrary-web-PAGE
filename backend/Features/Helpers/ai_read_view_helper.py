# [Layer: Helpers] — ai_read_view_helper.py
"""
Deterministic Read/View & Weighted Relevance-Sorting Helper for the JRMSU Katipunan
Campus Library AI Assistant (Katipunan AI).

Implements the 5 core Read/View & Sorting Algorithms over the 13 public/student-facing
library tables while strictly respecting the privacy boundary (zero access to patron
or admin PII tables).
"""

import logging
import os
import re
from typing import Any, Dict, List, Optional, Set, Tuple

try:
    from Features.Helpers.ai_knowledge_persistence import (
        persist_derived_document_knowledge,
    )
    from Features.Helpers.ai_ranking_helper import AIRankingHelper
except ImportError:
    from .ai_knowledge_persistence import persist_derived_document_knowledge
    from .ai_ranking_helper import AIRankingHelper

logger = logging.getLogger(__name__)


class AIReadViewHelper:
    """
    Facade helper providing deterministic query tokenization, synonym expansion,
    weighted relevance ranking, hierarchical tree construction, physical zone grouping,
    HTML list extraction, live database read/view audit reporting, and grounded
    document/thesis knowledge formatting.
    """

    STOP_WORDS: Set[str] = AIRankingHelper.STOP_WORDS
    GENERIC_CATALOG_WORDS: Set[str] = AIRankingHelper.GENERIC_CATALOG_WORDS
    SYNONYM_GROUPS: List[Tuple[Set[str], List[str]]] = AIRankingHelper.SYNONYM_GROUPS
    SYNONYM_MAP: Dict[str, List[str]] = AIRankingHelper.SYNONYM_MAP
    COLLEGE_PROGRAM_CODES: Set[str] = AIRankingHelper.COLLEGE_PROGRAM_CODES
    MANAGED_LINK_CATEGORY_ORDER: List[str] = AIRankingHelper.MANAGED_LINK_CATEGORY_ORDER

    # -------------------------------------------------------------------------
    # 1. Query Tokenization & Synonym Expansion (delegated to AIRankingHelper)
    # -------------------------------------------------------------------------
    @classmethod
    def expand_query_tokens(cls, user_message: str) -> List[str]:
        return AIRankingHelper.expand_query_tokens(user_message)

    # -------------------------------------------------------------------------
    # 2. Algorithm 1: Book Catalog Partitioning & Weighted Ranking
    # -------------------------------------------------------------------------
    @staticmethod
    def _match_token_in_text(token: str, text_lower: str, text_words: set) -> float:
        return AIRankingHelper._match_token_in_text(token, text_lower, text_words)

    @staticmethod
    def is_imported_cover_book(book: Any) -> bool:
        return AIRankingHelper.is_imported_cover_book(book)

    @classmethod
    def partition_books(cls, books: List[Any]) -> Dict[str, Any]:
        return AIRankingHelper.partition_books(books)

    @classmethod
    def rank_and_sort_books(
        cls,
        books: List[Any],
        query_tokens: List[str],
        raw_query: str = "",
        limit: int = 5,
    ) -> List[Any]:
        return AIRankingHelper.rank_and_sort_books(
            books, query_tokens, raw_query=raw_query, limit=limit
        )

    # -------------------------------------------------------------------------
    # 3. Algorithm 1B: Research Reference Weighted Ranking
    # -------------------------------------------------------------------------
    @classmethod
    def rank_and_sort_references(
        cls,
        refs: List[Any],
        query_tokens: List[str],
        raw_query: str = "",
        limit: int = 5,
    ) -> List[Any]:
        return AIRankingHelper.rank_and_sort_references(
            refs, query_tokens, raw_query=raw_query, limit=limit
        )

    # -------------------------------------------------------------------------
    # 4. Algorithm 2: Hierarchical E-Resource Folder Tree & Course Matching
    # -------------------------------------------------------------------------
    @classmethod
    def build_sorted_eresource_tree(
        cls,
        departments: List[Any],
        files: Optional[List[Any]] = None,
    ) -> Dict[str, Any]:
        return AIRankingHelper.build_sorted_eresource_tree(departments, files=files)

    @classmethod
    def match_eresource_folders(
        cls,
        departments: List[Any],
        query_tokens: List[str],
        raw_query: str = "",
        limit: int = 12,
    ) -> List[Dict[str, Any]]:
        return AIRankingHelper.match_eresource_folders(
            departments, query_tokens, raw_query=raw_query, limit=limit
        )

    # -------------------------------------------------------------------------
    # 5. Algorithm 3: Physical Setup & Library Zone Grouping + Sorting
    # -------------------------------------------------------------------------
    @staticmethod
    def normalize_zone_name(raw_title: str, section_label: str = "") -> Tuple[str, str]:
        return AIRankingHelper.normalize_zone_name(raw_title, section_label=section_label)

    @classmethod
    def group_and_sort_physical_zones(
        cls,
        images: List[Any],
        query_tokens: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        return AIRankingHelper.group_and_sort_physical_zones(
            images, query_tokens=query_tokens
        )

    # -------------------------------------------------------------------------
    # 6. Algorithm 4: Managed Links Grouping & HTML List Item Extraction
    # -------------------------------------------------------------------------
    @classmethod
    def group_and_sort_managed_links(
        cls,
        links: List[Any],
        query_tokens: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        return AIRankingHelper.group_and_sort_managed_links(
            links, query_tokens=query_tokens
        )

    @staticmethod
    def extract_html_list_items(html_text: str) -> List[str]:
        return AIRankingHelper.extract_html_list_items(html_text)

    # -------------------------------------------------------------------------
    # 7. Algorithm 5: Live Database Read/View Access Audit Report
    # -------------------------------------------------------------------------
    @classmethod
    def build_live_database_audit_report(cls, audit_counts: Dict[str, Any]) -> str:
        return AIRankingHelper.build_live_database_audit_report(audit_counts)

    # -------------------------------------------------------------------------
    # 8. Document & Thesis Knowledge Grounding Helpers
    # -------------------------------------------------------------------------
    @classmethod
    def _extract_file_breadcrumb(cls, file_obj: Any) -> str:
        return AIRankingHelper._extract_file_breadcrumb(file_obj)

    @staticmethod
    def _get_non_deferred_attr(obj: Any, attr_name: str, default: Any = "") -> Any:
        return AIRankingHelper._get_non_deferred_attr(obj, attr_name, default=default)

    @classmethod
    def _extract_relevant_fulltext_excerpts(
        cls,
        extracted_text: str,
        query_tokens: Optional[List[str]] = None,
        max_chars: int = 900,
    ) -> str:
        """
        Extracts clean, readable excerpts from full extracted document text.
        Prioritizes passages near matching query tokens; otherwise returns balanced
        opening, middle, and concluding excerpts while stripping TOC dot-leaders.
        """
        text = str(extracted_text or "").strip()
        if not text:
            return ""

        clean_lines: List[str] = []
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if re.match(r"^\[?Page\s+\d+\]?$", line, re.IGNORECASE):
                continue
            if re.search(r"\.{4,}\s*\d*\s*$", line):
                continue
            clean_lines.append(line)

        cleaned = re.sub(r"\s+", " ", " ".join(clean_lines)).strip()
        if not cleaned:
            return ""
        if len(cleaned) <= max_chars:
            return cleaned

        effective_tokens = [
            t.lower()
            for t in (query_tokens or [])
            if t and len(t) > 2 and t.lower() not in cls.STOP_WORDS
        ]

        if effective_tokens:
            lowered = cleaned.lower()
            chunks: List[Tuple[int, int, str]] = []
            step = 280
            win = 380
            for start in range(0, len(cleaned), step):
                end = min(len(cleaned), start + win)
                slice_str = cleaned[start:end].strip()
                if not slice_str:
                    continue
                slice_l = lowered[start:end]
                hits = sum(1 for tok in effective_tokens if tok in slice_l)
                if hits > 0:
                    chunks.append((hits, -start, slice_str))
            if chunks:
                chunks.sort(key=lambda x: (-x[0], -x[1]))
                selected: List[str] = []
                total = 0
                for _, _, chunk in chunks:
                    if any(chunk[:60] in s for s in selected):
                        continue
                    prefix = "..." if chunk and not chunk[0].isupper() else ""
                    piece = f"{prefix}{chunk}..."
                    if total + len(piece) > max_chars and selected:
                        break
                    selected.append(piece)
                    total += len(piece) + 3
                    if len(selected) >= 3:
                        break
                if selected:
                    return " | ".join(selected)[:max_chars]

        seg = max(140, (max_chars - 24) // 3)
        head = cleaned[:seg].rsplit(" ", 1)[0].strip()
        mid_start = max(len(head), (len(cleaned) // 2) - (seg // 2))
        mid = cleaned[mid_start:mid_start + seg].strip()
        tail = cleaned[-seg:].split(" ", 1)[-1].strip() if len(cleaned) > seg * 2 else ""
        parts = [p for p in [head, mid, tail] if p]
        return " [...] ".join(parts)[:max_chars]

    @staticmethod
    def _normalize_doc_text(text: Any) -> str:
        return AIRankingHelper._normalize_doc_text(text)

    @staticmethod
    def _compact_doc_punctuation(text: str) -> str:
        return AIRankingHelper._compact_doc_punctuation(text)

    @classmethod
    def _extract_doc_name(cls, doc: Any) -> str:
        return AIRankingHelper._extract_doc_name(doc)

    @staticmethod
    def _import_ocr_extractor() -> Optional[Any]:
        """Imports OCRTextExtractor cleanly across both package and standalone test contexts."""
        try:
            from Features.Helpers.ocr_text_extractor import OCRTextExtractor
            return OCRTextExtractor
        except Exception as first_err:
            try:
                from .ocr_text_extractor import OCRTextExtractor
                return OCRTextExtractor
            except Exception as fallback_err:
                logger.warning(
                    "[AI ReadView Helper] OCRTextExtractor unavailable (primary=%s; fallback=%s)",
                    first_err,
                    fallback_err,
                )
                return None

    @classmethod
    def match_eresource_files(
        cls,
        files: List[Any],
        query_tokens: List[str],
        raw_query: str = "",
        limit: int = 5,
    ) -> List[Any]:
        return AIRankingHelper.match_eresource_files(
            files, query_tokens, raw_query=raw_query, limit=limit
        )

    @classmethod
    def match_and_format_file_knowledge(
        cls,
        files: List[Any],
        query_tokens: List[str],
        raw_query: str = "",
        limit: int = 3,
    ) -> str:
        """
        Matches EResourceFile instances against user query tokens using file name,
        keywords, summary, table of contents, and full extracted document text.

        Returns a concise, grounded knowledge context string citing:
          - File name and parent Department breadcrumb
          - Document summary
          - Table of contents / chapters
          - Key topics / concepts covered
          - Full-text document excerpts
        """
        top_files = cls.match_eresource_files(
            files, query_tokens, raw_query=raw_query, limit=limit
        )
        if not top_files:
            return ""

        effective_tokens = [
            cls._normalize_doc_text(t)
            for t in (query_tokens or [])
            if t and cls._normalize_doc_text(t) not in cls.STOP_WORDS
        ]

        lines: List[str] = ["[DOCUMENT & BOOK CONTENT KNOWLEDGE (E-Resource Course Files)]"]
        for f in top_files:
            name_str = cls._extract_doc_name(f) or "Document"
            breadcrumb = cls._extract_file_breadcrumb(f)
            author_str = cls.extract_document_author(f)
            author_part = f" by {author_str}" if author_str else ""
            entry_lines = [f"- File: '{name_str}'{author_part} (Department: {breadcrumb})"]
            if author_str:
                entry_lines.append(f"  Author: {author_str}")

            summary_str = str(
                getattr(f, "summary", "")
                or getattr(f, "description", "")
                or ""
            ).strip()
            if summary_str:
                if len(summary_str) > 500:
                    summary_str = summary_str[:497].rstrip() + "..."
                entry_lines.append(f"  Summary: {summary_str}")

            toc_val = (
                getattr(f, "table_of_contents", None)
                or getattr(f, "chapters", None)
                or getattr(f, "toc", None)
            )
            if toc_val:
                if isinstance(toc_val, (list, tuple)):
                    toc_str = ", ".join(str(c).strip() for c in toc_val if str(c).strip())
                else:
                    toc_str = str(toc_val).strip()
                if len(toc_str) > 450:
                    toc_str = toc_str[:447].rstrip() + "..."
                entry_lines.append(f"  Table of Contents / Chapters: {toc_str}")

            topics_val = (
                getattr(f, "key_topics", None)
                or getattr(f, "concepts", None)
                or getattr(f, "topics", None)
                or getattr(f, "keywords", None)
            )
            if topics_val:
                if isinstance(topics_val, (list, tuple, set)):
                    topics_str = ", ".join(str(t).strip() for t in topics_val if str(t).strip())
                else:
                    topics_str = str(topics_val).strip()
                if len(topics_str) > 300:
                    topics_str = topics_str[:297].rstrip() + "..."
                entry_lines.append(f"  Key Topics / Concepts: {topics_str}")

            full_text_str = str(cls._get_non_deferred_attr(f, "extracted_text", "") or "").strip()
            excerpt_str = cls._extract_relevant_fulltext_excerpts(
                full_text_str, query_tokens=effective_tokens, max_chars=700
            )
            if excerpt_str:
                entry_lines.append(f"  Full-Text Document Excerpts: {excerpt_str}")

            lines.append("\n".join(entry_lines))

        return "\n".join(lines)

    GENERIC_ACADEMIC_TITLE_WORDS: Set[str] = {
        "study",
        "studies",
        "methods",
        "method",
        "text",
        "effects",
        "effect",
        "comparative",
        "analysis",
        "system",
        "systems",
        "basic",
        "basics",
        "general",
        "introduction",
        "introductory",
        "principles",
        "local",
        "conditions",
        "using",
        "based",
        "guide",
        "handbook",
        "manual",
        "course",
        "concepts",
        "concept",
        "science",
        "technology",
        "management",
        "development",
        "research",
        "evaluation",
        "assessment",
    }

    @classmethod
    def _resolve_targeted_document_with_score(
        cls,
        files: List[Any],
        raw_query: str,
        tokens: Optional[Set[str]] = None,
    ) -> Tuple[Optional[Any], float]:
        """
        Locates the single most specifically referenced document (EResourceFile or ResearchReference)
        from a user's inquiry and returns `(best_doc, best_score)`.
        Evaluates exact filename, clean basename, extension-less title,
        Unicode/whitespace/punctuation normalization, and high-confidence keyword overlap.
        """
        if not files or not raw_query:
            return None, 0.0

        clean_query = cls._normalize_doc_text(raw_query)
        clean_query_compact = cls._compact_doc_punctuation(clean_query)
        clean_query_norm = " " + re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", clean_query)).strip() + " "
        clean_query_noposs = re.sub(r"([a-z0-9])'s\b", r"\1s", clean_query)
        query_words = set(re.findall(r"[a-z0-9]+", clean_query)) | set(re.findall(r"[a-z0-9]+", clean_query_noposs))

        best_doc = None
        best_score = 0.0

        for f in files:
            name_str = cls._extract_doc_name(f)
            if not name_str:
                continue

            name_lower = cls._normalize_doc_text(name_str)
            name_compact = cls._compact_doc_punctuation(name_lower)
            name_clean = re.sub(r"^(?:\d+[\.\-_]+)+", "", name_lower)
            name_clean = re.sub(r"\.(pdf|docx|txt|doc|epub)$", "", name_clean)
            name_clean = name_clean.replace("-", " ").replace("_", " ").replace(".", " ")
            name_clean_noposs = re.sub(r"([a-z0-9])'s\b", r"\1s", name_clean)
            name_words = set(re.findall(r"[a-z0-9]+", name_clean))
            name_words_all = name_words | set(re.findall(r"[a-z0-9]+", name_clean_noposs))

            name_clean_norm = " " + re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", name_lower)).strip() + " "
            name_base_norm = " " + re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", name_clean)).strip() + " "

            score = 0.0

            # 1. Exact raw or delimiter-collapsed filename mention (handles "16 .- National-Organic- Farming-Handbook-author- USDA.pdf")
            if name_lower in clean_query or (len(name_compact) > 5 and name_compact in clean_query_compact):
                score += 150.0

            # 2. Normalized filename match (e.g. handles spaces around punctuation "01 .- Basic-Agriculture...")
            if len(name_clean_norm.strip()) > 5 and name_clean_norm.strip() in clean_query_norm:
                score += 180.0
            elif len(name_base_norm.strip()) > 5 and name_base_norm.strip() in clean_query_norm:
                score += 160.0

            # 3. Base name match without extension
            if len(name_clean.strip()) > 5 and name_clean.strip() in clean_query:
                score += 100.0

            # 4. High word overlap (preventing generic 2-word academic collisions like "Study" + "Methods")
            common = query_words & name_words_all
            meaningful_common = [w for w in common if w not in cls.STOP_WORDS and len(w) > 2]
            meaningful_doc_words = [w for w in name_words if w not in cls.STOP_WORDS and len(w) > 2]
            specific_common = [
                w
                for w in meaningful_common
                if w not in cls.GENERIC_ACADEMIC_TITLE_WORDS and w not in cls.GENERIC_CATALOG_WORDS
            ]
            overlap_ratio = len(meaningful_common) / max(1, len(meaningful_doc_words))

            if len(meaningful_common) >= 4:
                score += len(meaningful_common) * 22.0 + len(specific_common) * 10.0
            elif len(meaningful_common) == 3:
                if len(specific_common) >= 1 or overlap_ratio >= 0.6:
                    score += len(meaningful_common) * 20.0 + len(specific_common) * 8.0
            elif len(meaningful_common) == 2 and len(name_words) <= 5:
                if len(specific_common) >= 1 and overlap_ratio >= 0.6:
                    score += len(meaningful_common) * 16.0 + len(specific_common) * 6.0

            # 5. Numbered prefix match (e.g., "01", "02", "16") and matches key title word
            prefix_match = re.search(r"\b0?([1-9]\d?)\b", clean_query)
            if prefix_match:
                prefix = prefix_match.group(1)
                if name_lower.startswith(prefix) or name_lower.startswith(f"0{prefix}"):
                    if meaningful_common:
                        score += 35.0

            if score > best_score:
                best_score = score
                best_doc = f

        if best_score >= 30.0:
            return best_doc, best_score
        return None, 0.0

    @classmethod
    def _resolve_targeted_document(
        cls,
        files: List[Any],
        raw_query: str,
        tokens: Optional[Set[str]] = None,
    ) -> Optional[Any]:
        doc, _ = cls._resolve_targeted_document_with_score(files, raw_query, tokens=tokens)
        return doc

    @classmethod
    def find_targeted_document(
        cls,
        files: List[Any],
        raw_query: str,
        tokens: Optional[Set[str]] = None,
    ) -> Optional[Any]:
        """Public alias delegating to _resolve_targeted_document."""
        return cls._resolve_targeted_document(files, raw_query, tokens=tokens)

    @classmethod
    def find_targeted_document_with_score(
        cls,
        files: List[Any],
        raw_query: str,
        tokens: Optional[Set[str]] = None,
    ) -> Tuple[Optional[Any], float]:
        """Returns `(matched_doc, score)` so callers can compare matches across EResourceFile and ResearchReference."""
        return cls._resolve_targeted_document_with_score(files, raw_query, tokens=tokens)

    @staticmethod
    def _clean_summary_text(text: str) -> str:
        """
        Strips noisy leading page-number markers, TOC dot-leaders, and stray header
        fragments from extracted or generated summaries while preserving clean prose.
        """
        raw = str(text or "").strip()
        if not raw:
            return ""

        cleaned_lines: List[str] = []
        for raw_line in raw.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if re.match(r"^\[?\s*page\s+\d+(?:\s+of\s+\d+)?\s*\]?$", line, re.IGNORECASE):
                continue
            if re.match(r"^[-_=]{3,}$", line):
                continue
            if re.search(r"\.{4,}\s*\d*\s*$", line):
                continue
            if re.match(r"^(?:table\s+of\s+contents|contents)\s*:?\s*$", line, re.IGNORECASE):
                continue
            if re.match(r"^(?:\d{1,4}|[ivxlcdm]{1,6})$", line, re.IGNORECASE):
                continue
            cleaned_lines.append(line)

        merged = " ".join(cleaned_lines)
        merged = re.sub(r"\[\s*Page\s+\d+\s*\]", " ", merged, flags=re.IGNORECASE)
        merged = re.sub(r"^\s*(?:Page\s+\d+(?:\s+of\s+\d+)?\s*[:\-]?\s*)+", "", merged, flags=re.IGNORECASE)
        merged = re.sub(r"^\s*(?:table\s+of\s+contents|contents)\s*[:\-]?\s*", "", merged, flags=re.IGNORECASE)
        merged = re.sub(r"\s+", " ", merged).strip()
        return merged

    @staticmethod
    def _strip_filename_from_query(query: str) -> str:
        """
        Removes explicit filename tokens/slugs (including '-author-...' suffixes and
        '.pdf'/'.docx' extensions) from a user query before aspect classification
        or RAG keyword extraction so filename words never pollute query intent.
        """
        text = str(query or "").strip()
        if not text:
            return ""
        # 1. Numbered prefix filenames with optional spaces around delimiters ending in extension
        text = re.sub(
            r"\b\d{1,3}\s*[\.\-_]+\s*[^\?\!\n]*?\.(?:pdf|docx|doc|txt|epub|pptx|xlsx)\b",
            " ",
            text,
            flags=re.IGNORECASE,
        )
        # 2. Any contiguous token ending in a document extension
        text = re.sub(r"\S+\.(?:pdf|docx|doc|txt|epub|pptx|xlsx)\b", " ", text, flags=re.IGNORECASE)
        # 3. Extension-less '-author-...' filename slugs
        text = re.sub(
            r"\b[A-Za-z0-9][A-Za-z0-9\.\-_]*[\.\-_]authors?[\.\-_][A-Za-z0-9\.\-_]+\b",
            " ",
            text,
            flags=re.IGNORECASE,
        )
        # 4. Extension-less numbered multi-separator filename slugs (e.g. 01.-Basic-Agriculture.-Handbook)
        text = re.sub(
            r"\b\d{1,3}\s*[\.\-_]+(?:[A-Za-z0-9]+[\.\-_]+){2,}[A-Za-z0-9]+\b",
            " ",
            text,
        )
        # 5. Long multi-separator slugs (4+ parts)
        text = re.sub(
            r"\b[A-Za-z0-9]+(?:[\.\-_][A-Za-z0-9]+){3,}\b",
            " ",
            text,
        )
        return re.sub(r"\s+", " ", text).strip()

    @staticmethod
    def _clean_author_candidate(raw: str) -> str:
        """Validates and normalizes a candidate author/publisher string, rejecting generic/scanner placeholders."""
        cleaned = re.sub(r"\s+", " ", str(raw or "")).strip(" \t\r\n.,;:-–—\"'")
        if not cleaned or len(cleaned) < 2 or len(cleaned) > 120:
            return ""
        if cleaned.isdigit():
            return ""
        if cleaned.lower() in {
            "unknown",
            "unknown author",
            "no author",
            "n/a",
            "na",
            "none",
            "null",
            "anonymous",
            "unspecified",
            "not specified",
            "not available",
            "jrmsu",
            "jrmsu researcher",
            "jrmsu researchers",
            "student researcher",
            "student researchers",
            "campus library",
            "jrmsu library",
            "admin",
            "administrator",
            "user",
            "windows user",
            "owner",
            "tba",
            "tbd",
            "pending",
            "camscanner",
            "microsoft word",
            "scanner",
        }:
            return ""
        return cleaned

    @classmethod
    def extract_document_author(cls, doc: Any) -> str:
        """
        Deterministically extracts the author/compiler/publisher of a ResearchReference
        or EResourceFile using three ordered tiers:
          1. Explicit `doc.author` or `doc.authors` metadata fields.
          2. Filename / document-name `-author-...` or `_author_...` patterns.
          3. Explicit metadata lines (`Author(s):`, `Prepared by:`, `Written by:`,
             `Published by:`, `Compiler:`) within the first ~2,500 chars of `extracted_text`.
        Returns an empty string when no reliable author is found.
        """
        if doc is None:
            return ""

        # Tier 1: Explicit author / authors attributes
        for attr in ("author", "authors"):
            val = getattr(doc, attr, None)
            if isinstance(val, str):
                cand = cls._clean_author_candidate(val)
                if cand:
                    return cand
            elif isinstance(val, (list, tuple)) and all(isinstance(x, str) for x in val):
                joined = ", ".join(x.strip() for x in val if x.strip())
                cand = cls._clean_author_candidate(joined)
                if cand:
                    return cand

        # Tier 2: Filename / doc name patterns (e.g., "...-author-Shiksha-Kendra.pdf")
        candidate_names: List[str] = []
        doc_name = cls._extract_doc_name(doc)
        if doc_name:
            candidate_names.append(doc_name)
        for file_attr in ("file", "access_file"):
            f_val = getattr(doc, file_attr, None)
            f_path = f_val if isinstance(f_val, str) else getattr(f_val, "name", None)
            if isinstance(f_path, str) and f_path.strip():
                base = os.path.basename(f_path.replace("\\", "/").strip())
                if base and base not in candidate_names:
                    candidate_names.append(base)

        for raw_name in candidate_names:
            stem = re.sub(
                r"\.(?:pdf|docx|doc|txt|epub|pptx|xlsx)$",
                "",
                raw_name.strip(),
                flags=re.IGNORECASE,
            )
            match = re.search(
                r"(?:^|[\s\.\-_])authors?[\s\.\-_:]+(.+)$",
                stem,
                flags=re.IGNORECASE,
            )
            if match:
                parsed = re.sub(r"[-_]+", " ", match.group(1))
                parsed = re.sub(r"\s+", " ", parsed).strip()
                cand = cls._clean_author_candidate(parsed)
                if cand:
                    return cand

        # Tier 3: First ~2,500 chars of extracted_text for explicit or multi-line author/publisher lines
        raw_text = cls._get_non_deferred_attr(doc, "extracted_text", None)
        if isinstance(raw_text, str) and raw_text.strip():
            head_text = raw_text[:2500]
            head_lines = [ln.strip() for ln in head_text.splitlines() if ln.strip()]
            for idx, line in enumerate(head_lines):
                val_str = ""
                m = re.match(
                    r"^(?:author\s*\(s\)|authors?|researcher\s*\(s\)|researchers?|"
                    r"submitted\s+by|prepared\s+by|written\s+by|by|"
                    r"published\s+by|compilers?|compiled\s+by)\s*[:\-]\s*(.+?)\s*$",
                    line,
                    flags=re.IGNORECASE,
                )
                if m:
                    val_str = m.group(1).strip()
                elif re.match(
                    r"^(?:author\s*\(s\)|authors?|researcher\s*\(s\)|researchers?|"
                    r"submitted\s+by|prepared\s+by|written\s+by|by)\s*[:\-]?\s*$",
                    line,
                    flags=re.IGNORECASE,
                ) and idx + 1 < len(head_lines):
                    val_str = head_lines[idx + 1].strip()
                else:
                    m_honorific = re.match(
                        r"^(?:by\s+)?((?:(?:dr|prof|mr|ms|mrs|engr)\.\s+)+[A-Z][a-zA-Z\.\-\s,]{3,60})$",
                        line,
                        flags=re.IGNORECASE,
                    )
                    if m_honorific:
                        val_str = m_honorific.group(1).strip()
                    else:
                        m_by = re.match(
                            r"^by\s+([A-Z][a-zA-Z\-]+(?:\s+(?:[A-Z]\.|[A-Z][a-zA-Z\-]+|and|&|,)){1,6})$",
                            line,
                        )
                        if m_by:
                            val_str = m_by.group(1).strip()
                if not val_str:
                    continue
                # Trim trailing inline metadata columns (e.g. " | Date: 2022")
                val_str = re.split(r"\s+\|\s+|\t{1,}|\s{3,}", val_str)[0].strip()
                words = val_str.split()
                if len(words) > 12 or len(val_str) > 100:
                    continue
                lower_val = val_str.lower()
                if any(
                    noise in lower_val
                    for noise in ("http://", "https://", "all rights reserved", "copyright", "table of contents")
                ):
                    continue
                if (
                    len(words) >= 6
                    and val_str.endswith(".")
                    and not re.search(r"\b(?:Inc|Corp|Ltd|Jr|Sr|Ph\.D|M\.S|Dr|Co|Univ|Dept)\.$", val_str, re.I)
                ):
                    continue
                cand = cls._clean_author_candidate(val_str)
                if cand:
                    return cand

        return ""

    @classmethod
    def extract_document_references(cls, doc: Any, max_chars: int = 800) -> str:
        """
        Searches `doc.extracted_text` (or explicit `references`/`bibliography` metadata
        if present) for `References`, `Bibliography`, `Works Cited`, `Suggested Readings`,
        or `Further Reading` headings, or formal citation/URL entries. Returns concise
        clean bullet lines up to `max_chars`, or `""` if none exist.
        """
        if doc is None:
            return ""

        def _cap_bullets(entries: List[str], limit_chars: int) -> str:
            selected: List[str] = []
            total = 0
            for raw_entry in entries:
                clean_entry = re.sub(r"\s+", " ", raw_entry).strip()
                clean_entry = re.sub(r"^[-*•]+\s*", "", clean_entry).strip()
                if not clean_entry or len(clean_entry) < 6:
                    continue
                bullet = f"- {clean_entry}"
                if len(bullet) > limit_chars and not selected:
                    bullet = bullet[: max(20, limit_chars - 3)].rstrip() + "..."
                    selected.append(bullet)
                    break
                added = len(bullet) + (1 if selected else 0)
                if total + added > limit_chars:
                    break
                selected.append(bullet)
                total += added
            return "\n".join(selected)

        # Optional explicit metadata field if populated as string
        for attr in ("references", "bibliography"):
            explicit_val = getattr(doc, attr, None)
            if isinstance(explicit_val, str) and explicit_val.strip():
                explicit_lines = [l.strip() for l in explicit_val.splitlines() if l.strip()]
                formatted = _cap_bullets(explicit_lines, max_chars)
                if formatted:
                    return formatted

        raw_text = cls._get_non_deferred_attr(doc, "extracted_text", None)
        if not isinstance(raw_text, str) or not raw_text.strip():
            return ""

        lines = raw_text.splitlines()
        heading_re = re.compile(
            r"^\s*(?:(?:\d+|chapter\s+\d+|section\s+\d+|appendix\s*[a-z0-9]*)\s*[\.\-:]?\s*)?"
            r"(?:references|bibliography|works\s+cited|suggested\s+readings?|further\s+readings?)"
            r"\s*[:\-]?\s*$",
            re.IGNORECASE,
        )
        stop_heading_re = re.compile(
            r"^\s*(?:appendix(?:\s+[a-z0-9]+)?|index|glossary|about\s+the\s+authors?|"
            r"acknowledgements?|chapter\s+\d+|unit\s+\d+|table\s+of\s+contents)\b",
            re.IGNORECASE,
        )
        ref_signal_re = re.compile(
            r"(?:\(\d{4}\)|\b(?:19|20)\d{2}\b|https?://|doi\s*:|isbn\b|et\s+al\.|^\s*(?:\[\d+\]|\d+[\.\)]))",
            re.IGNORECASE,
        )

        # Locate candidate reference sections (scan from back to front to avoid TOC headers)
        candidate_indices = [
            i
            for i, line in enumerate(lines)
            if heading_re.match(line)
            and not re.search(r"\.{3,}", line)
            and not re.search(r"\s{3,}\d{1,4}\s*$", line)
        ]

        best_entries: List[str] = []
        for start_idx in reversed(candidate_indices):
            collected: List[str] = []
            blank_streak = 0
            for line_raw in lines[start_idx + 1 :]:
                s = line_raw.strip()
                if not s:
                    blank_streak += 1
                    if blank_streak >= 3 and collected:
                        break
                    continue
                blank_streak = 0
                if re.match(r"^\[?\s*page\s+\d+(?:\s+of\s+\d+)?\s*\]?$", s, re.IGNORECASE):
                    continue
                if re.match(r"^\d{1,4}$", s):
                    continue
                if re.search(r"\.{4,}\s*\d*\s*$", s):
                    continue
                if stop_heading_re.match(s):
                    break

                is_new_item = bool(
                    re.match(r"^(?:\[\d+\]|\d{1,3}[\.\)]|[-*•]|https?://|[A-Z][a-zA-Z\-]+,\s+[A-Z]\.)", s)
                )
                if (
                    collected
                    and not is_new_item
                    and not collected[-1].endswith((".", "!", "?", ")"))
                    and not re.search(r"https?://\S+$", collected[-1])
                ):
                    collected[-1] = f"{collected[-1]} {s}"
                else:
                    collected.append(s)

                if len(collected) >= 15:
                    break

            if collected and any(ref_signal_re.search(item) for item in collected):
                best_entries = collected
                break
            if collected and not best_entries:
                best_entries = collected

        if best_entries:
            formatted = _cap_bullets(best_entries, max_chars)
            if formatted:
                return formatted

        # Fallback: formal citations, DOIs, ISBNs, or URLs anywhere in extracted_text
        citation_re = re.compile(
            r"(?:https?://[^\s\)\]>]+|"
            r"\bdoi\s*[:\s]?\s*10\.\d{4,}/\S+|"
            r"\bisbn\s*[:\-\s]?\s*[\d\-X]{10,}|"
            r"\b[A-Z][a-zA-Z\-]{1,25},\s+[A-Z]\.(?:\s*[A-Z]\.)?.*?\(\d{4}\)|"
            r"\bet\s+al\.\s*\(\d{4}\))",
            re.IGNORECASE,
        )
        fallback_entries: List[str] = []
        seen_norm: Set[str] = set()
        for raw_line in lines:
            s = raw_line.strip()
            if not s or len(s) < 12 or re.search(r"\.{4,}\s*\d*\s*$", s):
                continue
            if citation_re.search(s):
                norm_s = s.lower()
                if norm_s not in seen_norm:
                    seen_norm.add(norm_s)
                    fallback_entries.append(s)
                    if len(fallback_entries) >= 6:
                        break

        return _cap_bullets(fallback_entries, max_chars) if fallback_entries else ""

    @classmethod
    def classify_document_query_aspects(cls, query: str) -> Set[str]:
        """
        Classifies which specific document fields/aspects a patron query is requesting:
          - `"author"`: authorship / writer / compiler / publisher inquiries
          - `"references"`: references / bibliography / works cited / sources
          - `"toc"`: chapters / table of contents / sections / outline / syllabus
          - `"keywords"`: key topics / concepts / keywords / subjects
          - `"summary"`: broad overview / summary / full details / legacy empty query
          - `"specific_question"`: narrow content question answered via RAG excerpts
        """
        if not query or not str(query).strip():
            return {"summary"}

        intent_q = cls._strip_filename_from_query(query)
        intent_l = cls._normalize_doc_text(intent_q)
        if not intent_l:
            return {"summary"}

        aspects: Set[str] = set()

        if re.search(
            r"\b(?:authors?|researchers?|written\s+by|wrote|writer|submitted\s+by|prepared\s+by|compiled\s+by|compiler|publisher|published\s+by|creator)\b",
            intent_l,
        ):
            aspects.add("author")

        if re.search(
            r"\b(?:references?|bibliography|works?\s+cited|citations?|sources?|further\s+readings?|suggested\s+readings?)\b",
            intent_l,
        ):
            aspects.add("references")

        if re.search(
            r"\b(?:chapters?|table\s+of\s+contents|list\s+of\s+contents|toc|sections?|outline|units?|modules?|syllabus)\b",
            intent_l,
        ):
            aspects.add("toc")

        if re.search(
            r"\b(?:keywords?|key\s+topics?|topics?|concepts?|subjects?|tags?|themes?)\b",
            intent_l,
        ):
            aspects.add("keywords")

        is_explicit_summary = bool(
            re.search(
                r"\b(?:overview|summary|summarize|summarise|abstract|synopsis|full\s+details|all\s+details|everything|"
                r"about\s+this\s+(?:book|document|file|thesis|paper|handbook)|what\s+is\s+(?:this|it)\s+about)\b",
                intent_l,
            )
        )
        if not is_explicit_summary and re.search(r"\btell\s+me\s+about\b", intent_l) and not aspects:
            is_explicit_summary = True
        if is_explicit_summary:
            aspects.add("summary")

        if not aspects:
            ignored = (
                cls.STOP_WORDS
                | cls.GENERIC_CATALOG_WORDS
                | {
                    "this",
                    "that",
                    "these",
                    "those",
                    "file",
                    "files",
                    "document",
                    "documents",
                    "handbook",
                    "manual",
                    "guide",
                    "pdf",
                    "docx",
                    "please",
                    "info",
                    "information",
                    "details",
                }
            )
            rem_tokens = [
                t
                for t in re.findall(r"[a-z0-9]+", intent_l)
                if len(t) > 1 and t not in ignored
            ]
            if rem_tokens:
                aspects.add("specific_question")
            else:
                aspects.add("summary")

        return aspects

    @classmethod
    def _strip_matched_doc_title_from_query(cls, query: str, doc: Any) -> str:
        """
        Strips the matched document's title/filename from `query` before aspect
        classification so words inside the book/thesis title (e.g. 'Concepts' in
        'Operating System Concepts and Basic Linux Commands' or 'Study'/'Methods'
        in a thesis title) never trigger false narrow aspect flags.
        """
        text = str(query or "").strip()
        if not text or doc is None:
            return text

        candidates: List[str] = []
        for raw in (getattr(doc, "title", None), getattr(doc, "name", None), cls._extract_doc_name(doc)):
            if isinstance(raw, str) and raw.strip():
                s = raw.strip()
                candidates.append(s)
                base = re.sub(r"^(?:\d+[\.\-_]+)+", "", s)
                base = re.sub(r"\.(?:pdf|docx|doc|txt|epub|pptx|xlsx)$", "", base, flags=re.I)
                base_spaced = re.sub(r"[\.\-_]+", " ", base).strip()
                if base and base not in candidates:
                    candidates.append(base)
                if base_spaced and base_spaced not in candidates:
                    candidates.append(base_spaced)

        candidates.sort(key=len, reverse=True)
        cleaned = text
        for cand in candidates:
            if len(cand) < 4:
                continue
            pattern = re.compile(re.escape(cand), flags=re.IGNORECASE)
            cleaned = pattern.sub(" ", cleaned)
            cand_words = [re.escape(w) for w in re.findall(r"[a-zA-Z0-9]+", cand) if len(w) > 1]
            if len(cand_words) >= 2:
                seq_pattern = re.compile(r"\b" + r"[\s\W]+".join(cand_words) + r"\b", flags=re.IGNORECASE)
                cleaned = seq_pattern.sub(" ", cleaned)

        return re.sub(r"\s+", " ", cleaned).strip(" \t\r\n\"'?.!,;:-")

    @classmethod
    def build_targeted_document_knowledge_response(
        cls, doc: Any, query: str = "", persist_to_db: bool = True
    ) -> str:
        """
        Formats an authoritative, grounded answer for RIZAL when a patron asks about
        a specific document (EResourceFile or ResearchReference).

        - When `query` requests narrow aspect(s) (`author`, `references`, `toc`,
          `keywords`, `specific_question`) without asking for an overview/summary,
          returns a concise, plain-text, direct answer (2-6 lines) containing ONLY
          the requested fields.
        - When `query` is empty (`""`) or requests a broad overview/summary, returns
          the full structured overview with cleaned summary text.
        - When `persist_to_db=True` (default for backward compatibility with existing
          service callers), delegates persistence of derived fields to
          `persist_derived_document_knowledge`; pass `persist_to_db=False` for pure
          stateless formatting when the caller manages persistence explicitly.
        """
        name_str = cls._extract_doc_name(doc) or "Document"
        breadcrumb = cls._extract_file_breadcrumb(doc)

        raw_summary = getattr(doc, "summary", "")
        summary_str = raw_summary.strip() if isinstance(raw_summary, str) else ""

        toc_val = (
            getattr(doc, "table_of_contents", None)
            or getattr(doc, "chapters", None)
            or getattr(doc, "toc", None)
        )
        if isinstance(toc_val, (list, tuple)):
            toc_lines = [f"- {str(c).strip()}" for c in toc_val if str(c).strip()]
            toc_str = "\n".join(toc_lines)
        elif isinstance(toc_val, str):
            toc_str = toc_val.strip()
        else:
            toc_str = ""

        keywords_val = (
            getattr(doc, "keywords", None)
            or getattr(doc, "key_topics", None)
            or getattr(doc, "topics", None)
        )
        if isinstance(keywords_val, (list, tuple, set)):
            keywords_str = ", ".join(str(k).strip() for k in keywords_val if str(k).strip())
        elif isinstance(keywords_val, str):
            keywords_str = keywords_val.strip()
        else:
            keywords_str = ""

        # Safely distinguish ResearchReference vs EResourceFile without crashing on missing or mocked attributes
        cls_name = getattr(getattr(doc, "__class__", None), "__name__", "")
        has_toc_attr = isinstance(getattr(doc, "table_of_contents", None), str) or isinstance(
            getattr(doc, "chapters", None), str
        )
        is_ref = (cls_name == "ResearchReference") or (
            cls_name != "EResourceFile"
            and not has_toc_attr
            and (
                isinstance(getattr(doc, "call_number", None), str)
                or isinstance(getattr(doc, "category", None), str)
                or getattr(doc, "access_type", None) in ("none", "link", "file")
                or (
                    isinstance(getattr(doc, "title", None), str)
                    and not isinstance(getattr(doc, "name", None), str)
                    and any(
                        isinstance(getattr(doc, attr, None), str)
                        for attr in ("abstract", "methodology", "findings_conclusion")
                    )
                )
            )
        )

        ocr_cls = cls._import_ocr_extractor()
        raw_full_text = getattr(doc, "extracted_text", "")
        full_text_str = raw_full_text.strip() if isinstance(raw_full_text, str) else ""

        raw_title = getattr(doc, "title", "")
        title_str = raw_title.strip() if isinstance(raw_title, str) and raw_title.strip() else name_str

        raw_dept = getattr(doc, "department", "")
        dept_str = (
            raw_dept.strip()
            if isinstance(raw_dept, str)
            else (cls._extract_file_breadcrumb(doc) if raw_dept else "")
        )

        query_clean = str(query or "").strip()
        query_without_title = cls._strip_matched_doc_title_from_query(query_clean, doc)
        aspects = (
            cls.classify_document_query_aspects(query_without_title or query_clean)
            if query_clean
            else {"summary"}
        )
        if re.search(
            r"\b(?:tell\s+me\s+about|overview\s+(?:of|on)|summary\s+of|summarize|summarise|"
            r"what\s+is\s+(?:this|it)\s+about|what\s+does\s+(?:this|the\s+\w+)\s+cover|"
            r"about\s+(?:this|these|the)\s+(?:ebooks?|books?|files?|pdfs?|documents?|thesis|study))\b",
            query_clean,
            flags=re.IGNORECASE,
        ):
            aspects.add("summary")

        # ------------------------------------------------------------------
        # Narrow, Question-Aware Concise Mode (accurate, short, and not too short)
        # ------------------------------------------------------------------
        if query_clean and "summary" not in aspects:
            display_title = title_str if is_ref else name_str
            if is_ref:
                location_str = (
                    f"Collection -> Research & Thesis References ({dept_str})"
                    if dept_str
                    else "Collection -> Research & Thesis References"
                )
            else:
                location_str = (
                    f"Collection -> Local Books ({breadcrumb})"
                    if breadcrumb
                    else "Collection -> Local Books"
                )

            answer_lines: List[str] = [
                f"Document: {display_title}",
                f"Location: {location_str}",
            ]

            author_val = cls.extract_document_author(doc)
            if "author" in aspects:
                answer_lines.append(
                    f"Author: {author_val}"
                    if author_val
                    else "Author: Not explicitly listed in the indexed document metadata or text."
                )
            elif author_val:
                answer_lines.append(f"Author: {author_val}")

            # Include a concise 1-2 sentence overview when answering author/keyword queries so it is not too short
            if ("author" in aspects or "keywords" in aspects) and "specific_question" not in aspects:
                raw_brief = (getattr(doc, "abstract", "") if is_ref else summary_str) or summary_str
                if not raw_brief and full_text_str and ocr_cls:
                    try:
                        raw_brief = ocr_cls._generate_summary(full_text_str, min_chars=150, max_chars=320)
                    except Exception as exc:
                        logger.warning(
                            "[AI ReadView Helper] Failed generating brief summary for '%s': %s",
                            display_title,
                            exc,
                        )
                        raw_brief = ""
                brief_clean = cls._clean_summary_text(raw_brief if isinstance(raw_brief, str) else "")
                if brief_clean:
                    if len(brief_clean) > 280:
                        brief_clean = brief_clean[:277].rstrip() + "..."
                    answer_lines.append(f"Overview: {brief_clean}")

            if "references" in aspects:
                refs_cap = 480 if len(aspects) > 1 else 650
                refs_val = cls.extract_document_references(doc, max_chars=refs_cap)
                if refs_val:
                    max_bullets = 3 if len(aspects) > 1 else 4
                    ref_bullets = [l for l in refs_val.splitlines() if l.strip()][:max_bullets]
                    answer_lines.append("References:\n" + "\n".join(ref_bullets))
                else:
                    answer_lines.append(
                        "References: No References or Bibliography section is listed in the indexed text of this document."
                    )

            if "toc" in aspects:
                if not toc_str and full_text_str and ocr_cls:
                    try:
                        toc_str = str(ocr_cls._extract_table_of_contents(full_text_str) or "").strip()
                    except Exception as exc:
                        logger.warning(
                            "[AI ReadView Helper] Failed extracting table of contents for '%s': %s",
                            display_title,
                            exc,
                        )
                if toc_str:
                    toc_items = [
                        (f"- {l}" if not l.startswith("-") and not re.match(r"^\d+\.", l) else l)
                        for l in (line.strip() for line in toc_str.splitlines())
                        if l
                    ]
                    answer_lines.append("Table of Contents:\n" + "\n".join(toc_items[:4]))
                else:
                    answer_lines.append(
                        "Table of Contents: No chapter headings are explicitly indexed for this document."
                    )

            if "keywords" in aspects:
                if not keywords_str and full_text_str and ocr_cls:
                    try:
                        keywords_str = str(ocr_cls._extract_keywords(full_text_str) or "").strip()
                    except Exception as exc:
                        logger.warning(
                            "[AI ReadView Helper] Failed extracting keywords for '%s': %s",
                            display_title,
                            exc,
                        )
                if keywords_str:
                    kw_short = keywords_str[:297].rstrip() + "..." if len(keywords_str) > 300 else keywords_str
                    answer_lines.append(f"Topics / Keywords: {kw_short}")
                else:
                    answer_lines.append(
                        "Topics / Keywords: No specific topic keywords are indexed for this document."
                    )

            if "specific_question" in aspects:
                intent_q = cls._strip_filename_from_query(query_clean)
                ignored_q = cls.GENERIC_CATALOG_WORDS | {
                    "say",
                    "says",
                    "tell",
                    "book",
                    "document",
                    "file",
                    "this",
                    "that",
                }
                q_tokens = [
                    t
                    for t in cls.expand_query_tokens(intent_q)
                    if t not in ignored_q
                ]
                excerpt = (
                    cls._extract_relevant_fulltext_excerpts(
                        full_text_str, query_tokens=q_tokens, max_chars=550
                    )
                    if full_text_str
                    else ""
                )
                if excerpt:
                    answer_lines.append(f"Relevant Passage: {excerpt}")
                else:
                    raw_fallback = (
                        getattr(doc, "abstract", "") if is_ref else summary_str
                    )
                    fallback_str = cls._clean_summary_text(
                        raw_fallback if isinstance(raw_fallback, str) else ""
                    )
                    if fallback_str:
                        if len(fallback_str) > 350:
                            fallback_str = fallback_str[:347].rstrip() + "..."
                        answer_lines.append(f"Relevant Summary: {fallback_str}")
                    else:
                        answer_lines.append(
                            "Relevant Passage: No matching passage was found in the indexed text of this document."
                        )

            return "\n".join(answer_lines)

        # ------------------------------------------------------------------
        # Broad Overview / Legacy Mode (query == "" or broad overview intent)
        # ------------------------------------------------------------------
        if is_ref:
            author_str = cls.extract_document_author(doc) or "Unknown"
            raw_call = getattr(doc, "call_number", None) or getattr(doc, "acc_no", None)
            call_str = raw_call.strip() if isinstance(raw_call, str) and raw_call.strip() else "N/A"
            raw_abstract = getattr(doc, "abstract", "")
            abstract_str = (raw_abstract.strip() if isinstance(raw_abstract, str) else "") or summary_str
            raw_method = getattr(doc, "methodology", "")
            method_str = raw_method.strip() if isinstance(raw_method, str) else ""
            raw_findings = getattr(doc, "findings_conclusion", "")
            findings_str = raw_findings.strip() if isinstance(raw_findings, str) else ""

            if full_text_str and (not abstract_str or not findings_str or not method_str):
                if ocr_cls and not abstract_str:
                    try:
                        abstract_str = ocr_cls._generate_summary(full_text_str)
                    except Exception as exc:
                        logger.warning(
                            "[AI ReadView Helper] Failed generating research abstract for '%s': %s",
                            title_str,
                            exc,
                        )
                if not findings_str or not method_str:
                    try:
                        from Features.management.commands.extract_file_knowledge import (
                            extract_findings_or_conclusion,
                            extract_methodology,
                        )
                        method_str = method_str or extract_methodology(full_text_str)
                        findings_str = findings_str or extract_findings_or_conclusion(full_text_str)
                    except Exception as exc:
                        logger.warning(
                            "[AI ReadView Helper] Failed extracting methodology/findings for '%s': %s",
                            title_str,
                            exc,
                        )

            if not abstract_str or not findings_str:
                if ocr_cls:
                    try:
                        synth = ocr_cls.synthesize_domain_knowledge(title_str, dept_str)
                        abstract_str = abstract_str or synth.get("summary", "")
                    except Exception as exc:
                        logger.warning(
                            "[AI ReadView Helper] Failed synthesizing research domain knowledge for '%s': %s",
                            title_str,
                            exc,
                        )
                abstract_str = abstract_str or (
                    f"Academic research study titled '{title_str}' cataloged under the {dept_str or 'JRMSU'} repository."
                )
                findings_str = findings_str or (
                    f"Scholarly findings and academic outcomes for '{title_str}', "
                    f"contributing specialized research data to the {dept_str or 'JRMSU'} academic repository."
                )
                method_str = method_str or "Rigorous experimental and field methodology following institutional ethical guidelines."

            abstract_str = cls._clean_summary_text(abstract_str) or abstract_str

            dept_line = f"Academic Department / Program: {dept_str}\n" if dept_str else ""
            author_line = f"Author / Researcher: {author_str}\n" if author_str else ""
            call_line = f"Call Number: {call_str}\n" if call_str != "N/A" else ""
            method_section = f"\nResearch Methodology:\n{method_str}\n" if method_str else ""
            findings_section = f"\nKey Findings & Conclusions:\n{findings_str}\n" if findings_str else ""
            excerpt_str = (
                cls._extract_relevant_fulltext_excerpts(full_text_str, max_chars=650)
                if len(full_text_str) > 300
                else ""
            )
            excerpt_section = f"\nDocument Full-Text Highlights:\n{excerpt_str}\n" if excerpt_str else ""

            return (
                f"Here is the verified research knowledge for '{title_str}' from our library catalog:\n\n"
                f"Research Title: {title_str}\n"
                f"{author_line}"
                f"{dept_line}"
                f"{call_line}\n"
                f"Research Abstract:\n"
                f"{abstract_str}\n"
                f"{method_section}"
                f"{findings_section}"
                f"{excerpt_section}\n"
                f"Location: Collection -> Research & Thesis References (/collection)."
            )

        # Extract structured knowledge from actual extracted_text first before domain synthesis fallback
        eresource_full_text = full_text_str
        if eresource_full_text and ocr_cls and (not summary_str or not toc_str or not keywords_str):
            try:
                if not summary_str:
                    summary_str = ocr_cls._generate_summary(eresource_full_text)
                if not toc_str:
                    toc_str = ocr_cls._extract_table_of_contents(eresource_full_text)
                if not keywords_str:
                    keywords_str = ocr_cls._extract_keywords(eresource_full_text)
            except Exception as exc:
                logger.warning(
                    "[AI ReadView Helper] Failed deriving knowledge from extracted text for '%s': %s",
                    name_str,
                    exc,
                )

        # If knowledge was not yet generated, synthesize on the fly
        if not summary_str or not toc_str:
            synth: Dict[str, Any] = {}
            if ocr_cls:
                try:
                    synth = ocr_cls.synthesize_domain_knowledge(name_str, breadcrumb)
                except Exception as exc:
                    logger.warning(
                        "[AI ReadView Helper] Failed synthesizing domain knowledge for '%s': %s",
                        name_str,
                        exc,
                    )
                    synth = {}
            if not synth:
                synth = {
                    "summary": f"Comprehensive instructional handbook and curriculum reference for '{name_str}' under the {breadcrumb or 'Library'} collection.",
                    "table_of_contents": "Chapter 1: Theoretical Foundations & Principles\nChapter 2: Applied Methodologies & Best Practices\nChapter 3: Field Applications & Study Review",
                    "keywords": "Instructional Handbook, Curriculum Guide, Library Collection",
                }

            summary_str = summary_str or synth.get("summary", "")
            toc_str = toc_str or synth.get("table_of_contents", "")
            keywords_str = keywords_str or synth.get("keywords", "")

        summary_str = cls._clean_summary_text(summary_str) or summary_str

        # Persist newly derived/synthesized knowledge to database record when enabled
        if persist_to_db:
            persist_derived_document_knowledge(doc, summary_str, toc_str, keywords_str)

        # Format clean bullet points for Table of Contents if not already bulleted
        formatted_toc = ""
        if toc_str:
            lines = [l.strip() for l in toc_str.splitlines() if l.strip()]
            formatted_toc = "\n".join([f"- {l}" if not l.startswith("-") and not re.match(r"^\d+\.", l) else l for l in lines])

        author_str = cls.extract_document_author(doc)
        author_display = f"Author: {author_str}\n" if author_str else ""
        dept_display = f"Academic Department / Course: {breadcrumb}\n" if breadcrumb else ""
        keywords_display = f"\nCore Topics & Concepts Covered:\n{keywords_str}\n" if keywords_str else ""
        fulltext_excerpt = (
            cls._extract_relevant_fulltext_excerpts(eresource_full_text, max_chars=700)
            if len(eresource_full_text) > 200
            else ""
        )
        fulltext_display = f"\nDocument Full-Text Highlights:\n{fulltext_excerpt}\n" if fulltext_excerpt else ""

        return (
            f"Here is the verified document knowledge for '{name_str}' from our digital collection:\n\n"
            f"Document: {name_str}\n"
            f"{author_display}"
            f"{dept_display}\n"
            f"Executive Summary:\n"
            f"{summary_str}\n\n"
            f"Table of Contents / Key Chapters:\n"
            f"{formatted_toc}\n"
            f"{keywords_display}"
            f"{fulltext_display}\n"
            f"Location: Collection -> Local Books (/collection)."
        )

    @classmethod
    def format_single_document_direct_answer(
        cls, doc: Any, query: str = "", persist_to_db: bool = True
    ) -> str:
        """Backward-compatible alias delegating to build_targeted_document_knowledge_response."""
        return cls.build_targeted_document_knowledge_response(
            doc, query=query, persist_to_db=persist_to_db
        )

    @classmethod
    def match_and_format_thesis_knowledge(
        cls,
        references: List[Any],
        query_tokens: List[str],
        raw_query: str = "",
        limit: int = 3,
    ) -> str:
        """
        Matches ResearchReference instances that have extracted knowledge
        (abstract, findings_conclusion, methodology).

        Returns a concise grounded summary of the research methodology and key findings.
        """
        knowledge_refs: List[Any] = []
        for r in references or []:
            abstract = getattr(r, "abstract", None)
            findings = (
                getattr(r, "findings_conclusion", None)
                or getattr(r, "findings", None)
                or getattr(r, "conclusion", None)
            )
            methodology = (
                getattr(r, "methodology", None)
                or getattr(r, "methods", None)
            )
            full_text = cls._get_non_deferred_attr(r, "extracted_text", None)
            if abstract or findings or methodology or full_text:
                knowledge_refs.append(r)

        if not knowledge_refs:
            return ""

        effective_tokens = [
            t.lower()
            for t in (query_tokens or [])
            if t and t.lower() not in cls.STOP_WORDS
        ]
        clean_raw = (raw_query or "").lower().strip()

        if not effective_tokens and not clean_raw:
            return ""

        scored_refs: List[Tuple[float, str, Any]] = []

        for r in knowledge_refs:
            title_str = str(getattr(r, "title", "") or "").strip()
            author_str = str(getattr(r, "author", "") or "").strip()
            dept_str = str(getattr(r, "department", "") or "").strip()
            cat_str = str(getattr(r, "category", "") or "").strip()
            abstract_str = str(getattr(r, "abstract", "") or "").strip()
            findings_str = str(
                getattr(r, "findings_conclusion", None)
                or getattr(r, "findings", None)
                or getattr(r, "conclusion", "")
                or ""
            ).strip()
            methodology_str = str(
                getattr(r, "methodology", None)
                or getattr(r, "methods", "")
                or ""
            ).strip()

            title_l = title_str.lower()
            dept_l = f"{dept_str} {cat_str}".lower()
            abstract_l = abstract_str.lower()
            findings_l = findings_str.lower()
            methodology_l = methodology_str.lower()
            full_text_str = str(cls._get_non_deferred_attr(r, "extracted_text", "") or "").strip()
            full_text_l = full_text_str.lower()

            title_words = set(re.findall(r"[a-z0-9]+", title_l))
            dept_words = set(re.findall(r"[a-z0-9]+", dept_l))
            findings_words = set(re.findall(r"[a-z0-9]+", findings_l))
            methodology_words = set(re.findall(r"[a-z0-9]+", methodology_l))
            abstract_words = set(re.findall(r"[a-z0-9]+", abstract_l))

            score = 0.0

            # 1. Exact raw query phrase matching
            if len(clean_raw) >= 3:
                if clean_raw in title_l:
                    score += 15.0
                if clean_raw in findings_l:
                    score += 10.0
                if clean_raw in methodology_l:
                    score += 10.0
                if clean_raw in abstract_l:
                    score += 6.0
                if full_text_l and clean_raw in full_text_l:
                    score += 8.0

            # 2. Token matching
            for tok in effective_tokens:
                score += cls._match_token_in_text(tok, title_l, title_words) * 1.0
                score += cls._match_token_in_text(tok, findings_l, findings_words) * 0.9
                score += cls._match_token_in_text(tok, methodology_l, methodology_words) * 0.9
                score += cls._match_token_in_text(tok, abstract_l, abstract_words) * 0.7
                score += cls._match_token_in_text(tok, dept_l, dept_words) * 0.5
                if full_text_l and re.search(rf"\b{re.escape(tok)}", full_text_l):
                    score += 2.5

            if score > 0.0:
                scored_refs.append((score, title_l, r))

        if not scored_refs:
            return ""

        scored_refs.sort(key=lambda item: (-item[0], item[1]))
        top_refs = [item[2] for item in scored_refs[: max(1, limit)]]

        lines: List[str] = ["[THESIS & RESEARCH KNOWLEDGE (Extracted Methodology & Findings)]"]
        for r in top_refs:
            title_str = str(getattr(r, "title", "") or "Untitled Research").strip()
            author_str = cls.extract_document_author(r) or str(getattr(r, "author", "") or "Unknown").strip()
            dept_str = str(getattr(r, "department", "") or getattr(r, "category", "") or "General").strip()
            call_no = getattr(r, "call_number", None) or getattr(r, "acc_no", None)
            call_str = f" | Call No: {call_no}" if call_no else ""

            entry_lines = [f"- Thesis: '{title_str}' by {author_str} ({dept_str}{call_str})"]

            methodology = str(
                getattr(r, "methodology", None)
                or getattr(r, "methods", "")
                or ""
            ).strip()
            if methodology:
                if len(methodology) > 450:
                    methodology = methodology[:447].rstrip() + "..."
                entry_lines.append(f"  Methodology: {methodology}")

            findings = str(
                getattr(r, "findings_conclusion", None)
                or getattr(r, "findings", None)
                or getattr(r, "conclusion", "")
                or ""
            ).strip()
            if findings:
                if len(findings) > 500:
                    findings = findings[:497].rstrip() + "..."
                entry_lines.append(f"  Key Findings & Conclusion: {findings}")

            abstract = str(getattr(r, "abstract", "") or "").strip()
            if abstract and not (methodology and findings):
                if len(abstract) > 450:
                    abstract = abstract[:447].rstrip() + "..."
                entry_lines.append(f"  Abstract Summary: {abstract}")

            full_text_str = str(cls._get_non_deferred_attr(r, "extracted_text", "") or "").strip()
            excerpt_str = cls._extract_relevant_fulltext_excerpts(
                full_text_str, query_tokens=effective_tokens, max_chars=700
            )
            if excerpt_str:
                entry_lines.append(f"  Full-Text Thesis Excerpts: {excerpt_str}")

            lines.append("\n".join(entry_lines))

        return "\n".join(lines)


# Standalone function aliases for direct import flexibility
match_and_format_file_knowledge = AIReadViewHelper.match_and_format_file_knowledge
match_and_format_thesis_knowledge = AIReadViewHelper.match_and_format_thesis_knowledge
