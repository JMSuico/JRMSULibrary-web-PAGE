"""Generalized resilience primitives (circuit breakers, fast-fail guards)."""

from .circuit_breaker import CircuitBreaker, CircuitOpenError

__all__ = ["CircuitBreaker", "CircuitOpenError"]
