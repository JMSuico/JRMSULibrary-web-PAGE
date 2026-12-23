# [Layer: Services/Implementations] -- health_service.py
"""Health probe service coordinating infrastructure readiness checks."""

import logging
import os
from typing import Any, Dict, Optional

from django.db import DatabaseError

from Features.Repositories.Implementations.health_repository import HealthRepository
from Features.Repositories.Interfaces.health_repository_interface import IHealthRepository
from Features.Services.Interfaces.i_health_service import IHealthService

logger = logging.getLogger(__name__)


class HealthService(IHealthService):
    """Verifies database connectivity without exposing internal exception details."""

    def __init__(self, repo: Optional[IHealthRepository] = None):
        self._repo = repo or HealthRepository()

    def get_readiness_status(self) -> Dict[str, Any]:
        try:
            db_ok = self._repo.check_database_connection()
        except (DatabaseError, OSError, RuntimeError) as exc:
            logger.error("Healthcheck database connectivity failure: %s", exc)
            db_ok = False

        cache_status = "ok"
        if os.environ.get("USE_REDIS", "False").lower() == "true":
            try:
                from django.core.cache import cache
                cache.get("jrmsu:healthcheck_probe")
            except Exception as exc:
                logger.warning("Healthcheck cache probe failed: %s", exc)
                cache_status = "degraded"

        replica_status: Dict[str, Any] = {
            "configured": False,
            "healthy": False,
            "lag_seconds": None,
        }
        check_replica = getattr(self._repo, "check_replica_status", None)
        if callable(check_replica):
            try:
                probe = check_replica()
                if isinstance(probe, dict):
                    raw_lag = probe.get("lag_seconds")
                    lag_val = float(raw_lag) if isinstance(raw_lag, (int, float)) else None
                    replica_status = {
                        "configured": bool(probe.get("configured", False)),
                        "healthy": bool(probe.get("healthy", False)),
                        "lag_seconds": lag_val,
                    }
            except Exception as exc:
                logger.warning("Healthcheck replica probe failed: %s", exc)
                replica_status = {
                    "configured": True,
                    "healthy": False,
                    "lag_seconds": None,
                }

        return {
            "status": "healthy" if db_ok else "unhealthy",
            "database": "ok" if db_ok else "error",
            "replica": replica_status,
            "cache": cache_status,
        }
