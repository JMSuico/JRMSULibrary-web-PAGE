# [Layer: Helpers] — throttles.py
"""Custom DRF throttle classes protecting upload, attachment, and AI chat endpoints."""

from rest_framework.throttling import SimpleRateThrottle, UserRateThrottle


def _safe_client_ip(request) -> str:
    """Resolve client IP through trusted reverse-proxy utility with safe fallback."""
    try:
        from core.middleware import get_client_ip
        ip = get_client_ip(request)
        if ip:
            return ip
    except Exception:
        pass
    meta = getattr(request, "META", None) or {}
    return meta.get("REMOTE_ADDR") or "unknown"


class AdminUploadRateThrottle(UserRateThrottle):
    """
    Per-admin burst-friendly upload throttle (e.g., rapid 7+ book cover uploads)
    isolated by authenticated user ID rather than shared campus Wi-Fi NAT IP.
    """
    scope = "admin_upload"
    THROTTLE_RATES = {"admin_upload": "120/minute"}

    def get_cache_key(self, request, view):
        user = getattr(request, "user", None)
        if user and getattr(user, "is_authenticated", False):
            ident = getattr(user, "pk", None) or getattr(user, "id", None)
            if ident is not None:
                return self.cache_format % {"scope": self.scope, "ident": ident}
        return None


class ContactAttachmentRateThrottle(SimpleRateThrottle):
    """Rate limits unauthenticated/public email attachment disk writes per client IP."""
    scope = "contact_upload"
    THROTTLE_RATES = {"contact_upload": "30/hour"}

    def get_cache_key(self, request, view):
        ident = _safe_client_ip(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}


class AIChatRateThrottle(SimpleRateThrottle):
    """Protects Dr. Rizal AI inference endpoint from abuse while sparing authenticated staff."""
    scope = "ai_chat"
    THROTTLE_RATES = {"ai_chat": "60/minute"}

    def get_cache_key(self, request, view):
        user = getattr(request, "user", None)
        if user and getattr(user, "is_authenticated", False):
            ident = f"u_{getattr(user, 'pk', None) or getattr(user, 'id', '0')}"
        else:
            ident = _safe_client_ip(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}
