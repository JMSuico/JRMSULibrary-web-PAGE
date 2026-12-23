# [Layer: Repositories/Implementations] -- health_repository.py
"""Database connectivity and optional read replica health probe implementation."""

from typing import Any, Dict

from django.conf import settings
from django.db import connections

from Features.Repositories.Interfaces.health_repository_interface import IHealthRepository


class HealthRepository(IHealthRepository):
    """Checks PostgreSQL/default DB and optional read replica availability."""

    def check_database_connection(self) -> bool:
        db_conn = connections["default"]
        with db_conn.cursor() as cursor:
            cursor.execute("SELECT 1")
            row = cursor.fetchone()
        return bool(row and row[0] == 1)

    def check_replica_status(self) -> Dict[str, Any]:
        """Return non-fatal read replica status (configured, healthy, lag_seconds)."""
        if "replica" not in settings.DATABASES:
            return {
                "configured": False,
                "healthy": False,
                "lag_seconds": None,
            }

        from Features.Infrastructure.Database.replica_router import check_replica_health_live

        healthy, lag_seconds, _reason = check_replica_health_live()
        return {
            "configured": True,
            "healthy": bool(healthy),
            "lag_seconds": round(float(lag_seconds), 3) if lag_seconds is not None else None,
        }
