# [Layer: Helpers] — ai_knowledge_persistence.py
"""
Persistence helper for derived document knowledge fields (summary, table_of_contents,
keywords, ocr_status) with targeted `update_fields` writes and structured logging.
"""

import logging
from typing import Any, List

logger = logging.getLogger(__name__)


def persist_derived_document_knowledge(
    doc: Any,
    summary_str: str,
    toc_str: str,
    keywords_str: str,
) -> List[str]:
    """Persists derived summary/TOC/keywords/ocr_status to a Django model when missing."""
    if doc is None or not hasattr(doc, "save"):
        return []
    update_fields: List[str] = []
    try:
        if hasattr(doc, "summary") and not getattr(doc, "summary", None) and summary_str:
            doc.summary = summary_str
            update_fields.append("summary")
        if hasattr(doc, "table_of_contents") and not getattr(doc, "table_of_contents", None) and toc_str:
            doc.table_of_contents = toc_str
            update_fields.append("table_of_contents")
        if hasattr(doc, "keywords") and not getattr(doc, "keywords", None) and keywords_str:
            doc.keywords = keywords_str
            update_fields.append("keywords")
        if (
            hasattr(doc, "ocr_status")
            and getattr(doc, "ocr_status", "") in ("pending", "failed", "")
            and (summary_str or toc_str)
        ):
            doc.ocr_status = "completed"
            update_fields.append("ocr_status")
        if update_fields:
            doc.save(update_fields=update_fields)
    except Exception as exc:
        logger.warning(
            "[AI Knowledge Persistence] Failed saving derived fields for %s #%s: %s",
            type(doc).__name__,
            getattr(doc, "pk", "?"),
            exc,
        )
        return []
    return update_fields
