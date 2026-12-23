# [Layer: Infrastructure/Database] -- replica_router.py
"""Read replica database router, read-after-write pinning middleware, and WAL lag health checks."""

from __future__ import annotations

import logging
import os
import time
from contextvars import ContextVar
from typing import Any, Optional, Tuple

from django.conf import settings
from django.core.cache import cache
from django.db import DatabaseError, connections

logger = logging.getLogger(__name__)

# Context-local (thread-safe in WSGI and task-safe in ASGI) primary DB pinning state.
_PRIMARY_PINNED: ContextVar[bool] = ContextVar("jrmsu_primary_pinned", default=False)
_WRITE_OCCURRED: ContextVar[bool] = ContextVar("jrmsu_write_occurred", default=False)

REPLICA_HEALTH_CACHE_KEY = "db:replica:healthy"
REPLICA_HEALTH_TTL_SECONDS = 5
REPLICA_UNHEALTHY_TTL_SECONDS = 15
SESSION_PIN_KEY = "replica_pin_until"
COOKIE_PIN_NAME = "jrmsu_db_pin"
SESSION_PIN_SECONDS = 5

# Explicit allowlist of public/catalog models eligible for read-replica offload.
# Auth, sessions, admin, SiteSettings, AcquisitionBatch, BatchHistory, ContactMessage,
# Feedback, RecycleBin, and GeneratedReport are intentionally omitted so they ALWAYS
# read from the primary ("default") database.
REPLICA_READ_MODELS = frozenset({
    "NewlyAcquiredBook",
    "BookCategory",
    "LibraryInteriorImage",
    "EResourceDepartment",
    "EResourceFile",
    "PageContent",
    "PageImage",
    "ManagedLink",
    "ManagedFile",
    "Personnel",
    "ResearchReference",
    "AIFaqCache",
    "SiteVisit",
})


def pin_current_request_to_primary() -> None:
    """Pin all subsequent ORM reads in the current execution context to 'default'."""
    _PRIMARY_PINNED.set(True)


def pin_primary_for_request(
    request: Any = None,
    duration_seconds: int = SESSION_PIN_SECONDS,
) -> None:
    """Pin the current execution context (and optional request session) to 'default'."""
    pin_current_request_to_primary()
    if request is not None:
        session = getattr(request, "session", None)
        if session is not None:
            try:
                session[SESSION_PIN_KEY] = time.time() + duration_seconds
            except Exception as exc:
                logger.warning("Failed to persist replica pin in session: %s", exc)


def is_primary_pinned() -> bool:
    """Return True if the current execution context is pinned to the primary DB."""
    return bool(_PRIMARY_PINNED.get())


def clear_request_pinning() -> None:
    """Reset per-request primary DB pinning state."""
    _PRIMARY_PINNED.set(False)
    _WRITE_OCCURRED.set(False)


def _is_default_in_atomic_block() -> bool:
    try:
        return bool(connections["default"].in_atomic_block)
    except Exception as exc:
        logger.debug("Unable to inspect default atomic block state: %s", exc)
        return False


def check_replica_health_live(
    max_lag_seconds: float = 5.0,
) -> Tuple[bool, Optional[float], str]:
    """
    Verify replica connectivity and PostgreSQL hot-standby WAL replay lag.

    When receive LSN equals replay LSN on PostgreSQL, the standby has applied all
    received WAL bytes so effective lag is 0.0s even if the primary has been idle.
    """
    if "replica" not in settings.DATABASES:
        return False, None, "replica_not_configured"
    try:
        conn = connections["replica"]
        with conn.cursor() as cursor:
            if conn.vendor == "postgresql":
                cursor.execute(
                    "SELECT pg_is_in_recovery(), "
                    "CASE "
                    "WHEN NOT pg_is_in_recovery() THEN 0.0 "
                    "WHEN pg_last_wal_receive_lsn() IS NOT NULL "
                    "AND pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 0.0 "
                    "WHEN pg_last_xact_replay_timestamp() IS NULL THEN 0.0 "
                    "ELSE GREATEST(0.0, EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))) "
                    "END"
                )
                row = cursor.fetchone()
                in_recovery = bool(row[0]) if row else False
                lag_sec = float(row[1]) if row and row[1] is not None else 0.0
                if not in_recovery:
                    return True, 0.0, "promoted_primary"
                if lag_sec > max_lag_seconds:
                    logger.warning(
                        "Read replica WAL replay lag %.2fs exceeds threshold %.2fs; falling back to default.",
                        lag_sec,
                        max_lag_seconds,
                    )
                    return False, lag_sec, f"lag_exceeded:{lag_sec:.2f}s"
                return True, lag_sec, "streaming_ok"
            cursor.execute("SELECT 1")
            cursor.fetchone()
        return True, 0.0, "ok"
    except (DatabaseError, OSError, RuntimeError) as exc:
        logger.warning("Read replica health check failed; falling back to default: %s", exc)
        return False, None, str(exc)


def is_replica_healthy() -> bool:
    """Return cached read-replica health, probing live when the TTL expires."""
    if "replica" not in settings.DATABASES:
        return False
    try:
        cached = cache.get(REPLICA_HEALTH_CACHE_KEY)
        if cached is not None:
            return bool(cached)
    except Exception as exc:
        logger.debug("Replica health cache read failed; performing live probe: %s", exc)

    try:
        max_lag = float(os.environ.get("DB_REPLICA_MAX_LAG_SECONDS", "5.0"))
    except ValueError:
        max_lag = 5.0

    healthy, _lag, _reason = check_replica_health_live(max_lag_seconds=max_lag)
    ttl = REPLICA_HEALTH_TTL_SECONDS if healthy else REPLICA_UNHEALTHY_TTL_SECONDS
    try:
        cache.set(REPLICA_HEALTH_CACHE_KEY, healthy, timeout=ttl)
    except Exception as exc:
        logger.debug("Replica health cache write failed: %s", exc)
    return healthy


class ReadReplicaRouter:
    """Routes eligible read-only catalog queries to 'replica' with transparent fallback to 'default'."""

    def db_for_read(self, model: Any, **hints: Any) -> str:
        if model is None or "replica" not in settings.DATABASES:
            return "default"
        if _PRIMARY_PINNED.get() or _is_default_in_atomic_block():
            return "default"
        if hints.get("instance") is not None:
            return "default"
        if model._meta.app_label != "Features" or model.__name__ not in REPLICA_READ_MODELS:
            return "default"
        if is_replica_healthy():
            return "replica"
        return "default"

    def db_for_write(self, model: Any, **hints: Any) -> str:
        _WRITE_OCCURRED.set(True)
        pin_current_request_to_primary()
        return "default"

    def allow_relation(self, obj1: Any, obj2: Any, **hints: Any) -> Optional[bool]:
        db_set = {"default", "replica"}
        if obj1._state.db in db_set and obj2._state.db in db_set:
            return True
        return None

    def allow_migrate(
        self,
        db: str,
        app_label: str,
        model_name: Optional[str] = None,
        **hints: Any,
    ) -> bool:
        return db == "default"


class ReplicaPinningMiddleware:
    """
    Pins read-after-write sessions/cookies to 'default' for SESSION_PIN_SECONDS
    after mutating HTTP requests or ORM writes so users never observe stale reads.
    """

    WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

    def __init__(self, get_response: Any) -> None:
        self.get_response = get_response

    @staticmethod
    def _has_active_cookie_pin(request: Any, now: float) -> bool:
        cookies = getattr(request, "COOKIES", None)
        if not cookies:
            return False
        raw = cookies.get(COOKIE_PIN_NAME)
        if not raw:
            return False
        try:
            return float(raw) > now
        except (TypeError, ValueError):
            return False

    def __call__(self, request: Any) -> Any:
        clear_request_pinning()
        replica_enabled = "replica" in settings.DATABASES
        session = getattr(request, "session", None)
        now = time.time()

        if replica_enabled:
            if session is not None:
                pin_until = session.get(SESSION_PIN_KEY)
                if isinstance(pin_until, (int, float)) and pin_until > now:
                    pin_current_request_to_primary()
            if not is_primary_pinned() and self._has_active_cookie_pin(request, now):
                pin_current_request_to_primary()
            if request.method in self.WRITE_METHODS:
                pin_current_request_to_primary()

        response = None
        try:
            response = self.get_response(request)
            if (
                replica_enabled
                and response is not None
                and getattr(response, "status_code", 500) < 500
                and (request.method in self.WRITE_METHODS or _WRITE_OCCURRED.get())
            ):
                pin_until_val = time.time() + SESSION_PIN_SECONDS
                if session is not None:
                    try:
                        session[SESSION_PIN_KEY] = pin_until_val
                    except Exception as exc:
                        logger.warning("Failed to set replica session pin: %s", exc)
                elif hasattr(response, "set_cookie"):
                    try:
                        response.set_cookie(
                            COOKIE_PIN_NAME,
                            f"{pin_until_val:.3f}",
                            max_age=SESSION_PIN_SECONDS,
                            httponly=True,
                            samesite="Lax",
                        )
                    except Exception as exc:
                        logger.warning("Failed to set replica cookie pin: %s", exc)
        finally:
            clear_request_pinning()
        return response
