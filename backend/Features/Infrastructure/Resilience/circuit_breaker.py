# [Layer: Infrastructure/Resilience] -- circuit_breaker.py
from __future__ import annotations

import logging
from typing import Any, Callable, TypeVar

from django.core.cache import cache

logger = logging.getLogger(__name__)

T = TypeVar("T")


class CircuitOpenError(RuntimeError):
    """Raised when an external integration circuit is OPEN."""


class CircuitBreaker:
    """
    Redis-backed sliding-threshold circuit breaker with CLOSED -> OPEN -> HALF_OPEN probing.
    """

    def __init__(
        self,
        service_name: str,
        failure_threshold: int = 3,
        recovery_timeout: int = 60,
        failure_window: int = 120,
    ) -> None:
        self.service_name = service_name
        self.failure_threshold = max(1, int(failure_threshold))
        self.recovery_timeout = max(1, int(recovery_timeout))
        self.failure_window = max(1, int(failure_window))

    @property
    def _open_key(self) -> str:
        return f"cb:{self.service_name}:open"

    @property
    def _fail_key(self) -> str:
        return f"cb:{self.service_name}:failures"

    @property
    def _half_open_probe_ready_key(self) -> str:
        return f"cb:{self.service_name}:half_open_ready"

    @property
    def _half_open_inflight_key(self) -> str:
        return f"cb:{self.service_name}:half_open_inflight"

    @property
    def state(self) -> str:
        try:
            if cache.get(self._open_key):
                return "OPEN"
            if cache.get(self._half_open_probe_ready_key):
                return "HALF_OPEN"
        except Exception as exc:
            logger.warning("CircuitBreaker state check failed for %s: %s", self.service_name, exc)
        return "CLOSED"

    def allow_request(self) -> bool:
        try:
            if cache.get(self._open_key):
                return False
            if cache.get(self._half_open_probe_ready_key):
                return bool(cache.add(self._half_open_inflight_key, 1, timeout=15))
        except Exception as exc:
            logger.warning("CircuitBreaker allow_request failed for %s (failing open): %s", self.service_name, exc)
            return True
        return True

    def record_success(self) -> None:
        try:
            cache.delete_many(
                [
                    self._open_key,
                    self._fail_key,
                    self._half_open_probe_ready_key,
                    self._half_open_inflight_key,
                ]
            )
        except Exception as exc:
            logger.warning("CircuitBreaker record_success failed for %s: %s", self.service_name, exc)

    def record_failure(self, reason: str = "") -> None:
        try:
            if cache.get(self._half_open_probe_ready_key):
                logger.warning(
                    "CircuitBreaker re-OPEN for %s after half-open probe failure: %s",
                    self.service_name,
                    reason,
                )
                cache.set(self._open_key, reason or "half_open_failed", timeout=self.recovery_timeout)
                cache.set(self._half_open_probe_ready_key, True, timeout=self.recovery_timeout + 60)
                cache.delete(self._half_open_inflight_key)
                return

            count = int(cache.get(self._fail_key, 0) or 0) + 1
            cache.set(self._fail_key, count, timeout=self.failure_window)
            if count >= self.failure_threshold:
                logger.warning(
                    "CircuitBreaker OPEN for %s after %s failures: %s",
                    self.service_name,
                    count,
                    reason,
                )
                cache.set(self._open_key, reason or "threshold_exceeded", timeout=self.recovery_timeout)
                cache.set(self._half_open_probe_ready_key, True, timeout=self.recovery_timeout + 60)
        except Exception as exc:
            logger.warning("CircuitBreaker record_failure failed for %s: %s", self.service_name, exc)

    def call(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
        """Execute fn protected by this circuit breaker, raising CircuitOpenError when OPEN."""
        if not self.allow_request():
            raise CircuitOpenError(f"Circuit '{self.service_name}' is OPEN.")
        try:
            result = fn(*args, **kwargs)
        except Exception as exc:
            self.record_failure(str(exc))
            raise
        self.record_success()
        return result
