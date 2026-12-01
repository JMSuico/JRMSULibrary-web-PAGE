# [Layer: Helpers] — idempotency_helper.py
"""Redis/Cache-backed request idempotency leases and collision-free upload filenames."""

from __future__ import annotations

import logging
import os
import re
import time
import uuid
from typing import Any, Callable, Optional, Tuple

from django.core.cache import cache
from rest_framework import status
from rest_framework.response import Response

logger = logging.getLogger(__name__)

_SAFE_KEY_RE = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_SAFE_STEM_RE = re.compile(r"[^A-Za-z0-9._-]+")


class IdempotencyHelper:
    """Provides atomic cache-backed deduplication for multi-admin rapid saves and retries."""

    LOCK_TTL_SECONDS = 120
    RESULT_TTL_SECONDS = 900
    CONCURRENT_POLL_MAX_SECONDS = 3.0
    CONCURRENT_POLL_STEP_SECONDS = 0.1

    @staticmethod
    def get_request_key(request: Any) -> Optional[str]:
        """Extract and validate X-Idempotency-Key from DRF/Django request headers or META."""
        raw_key: Optional[str] = None
        headers = getattr(request, "headers", None)
        if headers is not None and hasattr(headers, "get"):
            raw_key = headers.get("X-Idempotency-Key") or headers.get("x-idempotency-key")
        if not raw_key:
            meta = getattr(request, "META", None) or {}
            raw_key = meta.get("HTTP_X_IDEMPOTENCY_KEY")
        if not isinstance(raw_key, str):
            return None
        cleaned = raw_key.strip()
        if not _SAFE_KEY_RE.fullmatch(cleaned):
            return None
        return cleaned

    @staticmethod
    def _build_cache_keys(request: Any, scope: str, idem_key: str) -> Tuple[str, str]:
        user = getattr(request, "user", None)
        user_id = getattr(user, "id", None) if getattr(user, "is_authenticated", False) else "anon"
        safe_scope = _SAFE_STEM_RE.sub("_", scope)
        base = f"idem:{user_id}:{safe_scope}:{idem_key}"
        return (f"{base}:lock", f"{base}:res")

    @staticmethod
    def ensure_unique_upload_name(uploaded_file: Any, prefix: str = "") -> Any:
        """
        Reset stream cursor to 0 and rewrite filename with a short UUID suffix so rapid
        concurrent uploads sharing identical names never collide or clobber stale cleanups.
        """
        if uploaded_file is None:
            return None
        if hasattr(uploaded_file, "seek"):
            try:
                uploaded_file.seek(0)
            except (AttributeError, OSError, ValueError):
                pass
        raw_name = getattr(uploaded_file, "name", "") or "upload"
        base_name = os.path.basename(raw_name)
        stem, ext = os.path.splitext(base_name)
        clean_stem = _SAFE_STEM_RE.sub("_", stem).strip("._-") or "upload"
        clean_stem = clean_stem[:80]
        if prefix:
            clean_prefix = _SAFE_STEM_RE.sub("_", prefix).strip("._-")
            if clean_prefix:
                clean_stem = f"{clean_prefix}_{clean_stem}"[:80]
        suffix = uuid.uuid4().hex[:8]
        uploaded_file.name = f"{clean_stem}_{suffix}{ext.lower()}"
        return uploaded_file

    @classmethod
    def execute(
        cls,
        request: Any,
        scope: str,
        handler: Callable[[], Tuple[Any, int]],
    ) -> Response:
        """
        Execute `handler() -> (payload, http_status)` with atomic idempotency caching.
        If `X-Idempotency-Key` is present and already resolved, returns cached Response immediately.
        """
        idem_key = cls.get_request_key(request)
        if not idem_key:
            payload, http_status = handler()
            return Response(payload, status=http_status) if payload is not None or http_status != status.HTTP_204_NO_CONTENT else Response(status=http_status)

        lock_key, res_key = cls._build_cache_keys(request, scope, idem_key)

        cached = cache.get(res_key)
        if isinstance(cached, dict) and "status" in cached:
            return Response(cached.get("data"), status=int(cached["status"])) if cached.get("data") is not None or int(cached["status"]) != status.HTTP_204_NO_CONTENT else Response(status=int(cached["status"]))

        acquired = cache.add(lock_key, "1", timeout=cls.LOCK_TTL_SECONDS)
        if not acquired:
            deadline = time.monotonic() + cls.CONCURRENT_POLL_MAX_SECONDS
            while time.monotonic() < deadline:
                cached_after_wait = cache.get(res_key)
                if isinstance(cached_after_wait, dict) and "status" in cached_after_wait:
                    return (
                        Response(cached_after_wait.get("data"), status=int(cached_after_wait["status"]))
                        if cached_after_wait.get("data") is not None or int(cached_after_wait["status"]) != status.HTTP_204_NO_CONTENT
                        else Response(status=int(cached_after_wait["status"]))
                    )
                time.sleep(cls.CONCURRENT_POLL_STEP_SECONDS)

            return Response(
                {"detail": "Duplicate upload/mutation is still in progress."},
                status=status.HTTP_409_CONFLICT,
                headers={"Retry-After": "2"},
            )

        try:
            payload, http_status = handler()
            if 200 <= int(http_status) < 300 or int(http_status) in (400, 404, 422):
                cache.set(
                    res_key,
                    {"data": payload, "status": int(http_status)},
                    timeout=cls.RESULT_TTL_SECONDS,
                )
            if payload is None and int(http_status) == status.HTTP_204_NO_CONTENT:
                return Response(status=int(http_status))
            return Response(payload, status=int(http_status))
        finally:
            try:
                cache.delete(lock_key)
            except Exception:
                logger.debug("Failed to delete idempotency lock key %s", lock_key)
