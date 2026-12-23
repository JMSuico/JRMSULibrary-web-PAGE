# [Layer: Helpers] — cms_cache_helper.py
"""Versioned bounded-TTL cache helper for anonymous public CMS list endpoints."""

from __future__ import annotations

import hashlib
import logging
import re
from typing import Any, Callable, Optional

from django.core.cache import cache

logger = logging.getLogger(__name__)

CMS_PUBLIC_VERSION_KEY = "cms:public:version"
CMS_PUBLIC_DEFAULT_TTL = 300
CMS_PUBLIC_VERSION_TTL = 86400

_SAFE_RESOURCE_RE = re.compile(r"[^A-Za-z0-9._-]+")


class CMSCacheHelper:
    """
    Provides versioned, bounded-TTL caching for public (unauthenticated) CMS list responses.

    Key layout:
      - Global version counter: ``cms:public:version``
      - Cached payload key:     ``cms:public:v{ver}:{resource}:{query_hash}``

    All cache operations degrade gracefully with ``logger.warning`` if the cache
    backend (e.g., Redis) is temporarily unavailable.
    """

    VERSION_KEY = CMS_PUBLIC_VERSION_KEY
    DEFAULT_TTL_SECONDS = CMS_PUBLIC_DEFAULT_TTL
    VERSION_TTL_SECONDS = CMS_PUBLIC_VERSION_TTL

    @classmethod
    def get_version(cls) -> int:
        """Return the current positive integer cache version, defaulting to 1."""
        try:
            ver = cache.get(cls.VERSION_KEY)
            if isinstance(ver, int) and not isinstance(ver, bool) and ver > 0:
                return ver
        except Exception as exc:
            logger.warning(
                "CMSCacheHelper failed to read version key '%s': %s",
                cls.VERSION_KEY,
                exc,
            )
        return 1

    @classmethod
    def bump_version(cls) -> int:
        """Atomically increment the global public CMS cache version counter."""
        try:
            if cache.add(cls.VERSION_KEY, 2, timeout=cls.VERSION_TTL_SECONDS):
                return 2
            try:
                next_val = int(cache.incr(cls.VERSION_KEY))
                try:
                    cache.touch(cls.VERSION_KEY, timeout=cls.VERSION_TTL_SECONDS)
                except Exception as touch_exc:
                    logger.debug(
                        "CMSCacheHelper failed to refresh TTL on '%s': %s",
                        cls.VERSION_KEY,
                        touch_exc,
                    )
                return next_val
            except (ValueError, TypeError, NotImplementedError):
                current = cache.get(cls.VERSION_KEY, 1)
                next_val = (int(current) + 1) if isinstance(current, int) and not isinstance(current, bool) else 2
                cache.set(cls.VERSION_KEY, next_val, timeout=cls.VERSION_TTL_SECONDS)
                return next_val
        except Exception as exc:
            logger.warning(
                "CMSCacheHelper failed to bump version key '%s': %s",
                cls.VERSION_KEY,
                exc,
            )
            return 1

    @classmethod
    def build_query_hash(
        cls,
        request: Any = None,
        query_string: Optional[str] = None,
        vary_on_host: bool = False,
    ) -> str:
        """Produce a deterministic 16-char SHA-256 hash of canonical query parameters."""
        parts = []

        if query_string is not None:
            parts.append(str(query_string))
        elif request is not None:
            query_params = getattr(request, "query_params", None)
            if query_params is None:
                query_params = getattr(request, "GET", None)
            if query_params is not None and hasattr(query_params, "lists"):
                canonical = sorted((str(k), sorted(str(v) for v in vals)) for k, vals in query_params.lists())
                parts.append("&".join(f"{k}={','.join(vals)}" for k, vals in canonical))
            else:
                meta = getattr(request, "META", None) or {}
                parts.append(str(meta.get("QUERY_STRING", "")))

        if vary_on_host and request is not None:
            scheme = getattr(request, "scheme", "") or ""
            try:
                host = request.get_host() if hasattr(request, "get_host") else ""
            except Exception:
                host = ""
            parts.append(f"origin={scheme}://{host}")

        raw = "|".join(parts)
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]

    @classmethod
    def build_cache_key(
        cls,
        resource: str,
        version: Optional[int] = None,
        request: Any = None,
        query_string: Optional[str] = None,
        vary_on_host: bool = False,
    ) -> str:
        """Construct the versioned key ``cms:public:v{ver}:{resource}:{query_hash}``."""
        ver = cls.get_version() if version is None else version
        safe_resource = _SAFE_RESOURCE_RE.sub("_", str(resource or "default").strip()) or "default"
        query_hash = cls.build_query_hash(
            request=request,
            query_string=query_string,
            vary_on_host=vary_on_host,
        )
        return f"cms:public:v{ver}:{safe_resource}:{query_hash}"

    @classmethod
    def get_or_set_public_list(
        cls,
        resource: str,
        compute_fn: Callable[[], Any],
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
        request: Any = None,
        query_string: Optional[str] = None,
        vary_on_host: bool = False,
    ) -> Any:
        """
        Return cached public CMS list data for ``resource`` or compute and store it
        under a versioned key with bounded TTL.
        """
        key = cls.build_cache_key(
            resource=resource,
            request=request,
            query_string=query_string,
            vary_on_host=vary_on_host,
        )

        try:
            cached = cache.get(key)
            if cached is not None:
                return cached
        except Exception as exc:
            logger.warning(
                "CMSCacheHelper cache read failed for key '%s'; falling back to live query: %s",
                key,
                exc,
            )

        payload = compute_fn()

        try:
            cache.set(key, payload, timeout=ttl_seconds)
        except Exception as exc:
            logger.warning(
                "CMSCacheHelper cache write failed for key '%s': %s",
                key,
                exc,
            )

        return payload
