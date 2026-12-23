# [Layer: Management/Commands] -- verify_replica_and_failover.py
"""Verify primary/replica connectivity, WAL replay lag, routing, and promoted primary readiness."""

from __future__ import annotations

import json

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError, connections

from Features.Data.Models import NewlyAcquiredBook
from Features.Infrastructure.Database.replica_router import (
    ReadReplicaRouter,
    check_replica_health_live,
    clear_request_pinning,
)


class Command(BaseCommand):
    help = "Verify primary/replica connectivity, WAL lag threshold, and read-replica router behavior."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--max-lag-seconds",
            type=float,
            default=5.0,
            help="Maximum allowable PostgreSQL standby replay lag in seconds (default: 5.0).",
        )
        parser.add_argument(
            "--json",
            action="store_true",
            help="Output structured JSON verification payload.",
        )
        parser.add_argument(
            "--require-promoted",
            action="store_true",
            help="Assert that the default database is out of recovery and accepts writes.",
        )
        parser.add_argument(
            "--require-replica",
            action="store_true",
            help="Fail with non-zero exit status if the configured replica is unhealthy or lagging.",
        )

    def handle(self, *args, **options) -> None:
        default_conn = connections["default"]
        default_in_recovery = False
        default_read_only = False

        try:
            with default_conn.cursor() as cur:
                if default_conn.vendor == "postgresql":
                    cur.execute("SELECT pg_is_in_recovery(), current_setting('transaction_read_only')")
                    row = cur.fetchone()
                    default_in_recovery = bool(row[0]) if row else False
                    default_read_only = (
                        str(row[1]).strip().lower() == "on"
                        if row and len(row) > 1 and row[1] is not None
                        else False
                    )
                else:
                    cur.execute("SELECT 1")
                    cur.fetchone()
        except (DatabaseError, OSError, RuntimeError) as exc:
            raise CommandError(f"Default database verification failed: {exc}") from exc

        replica_configured = "replica" in settings.DATABASES
        replica_ok, lag_seconds, reason = (
            check_replica_health_live(max_lag_seconds=options["max_lag_seconds"])
            if replica_configured
            else (False, None, "replica_not_configured")
        )

        clear_request_pinning()
        router = ReadReplicaRouter()
        read_alias = router.db_for_read(NewlyAcquiredBook)

        payload = {
            "default_in_recovery": default_in_recovery,
            "default_read_only": default_read_only,
            "replica_configured": replica_configured,
            "replica_healthy": replica_ok,
            "replica_lag_seconds": round(float(lag_seconds), 3) if lag_seconds is not None else None,
            "replica_reason": reason,
            "catalog_read_alias": read_alias,
        }

        if options["json"]:
            self.stdout.write(json.dumps(payload))
        else:
            self.stdout.write(f"Replica verification: {payload}")

        if default_in_recovery:
            raise CommandError("Default database is still in recovery (read-only).")
        if options["require_promoted"] and (default_in_recovery or default_read_only):
            raise CommandError("Promoted primary failed read-write verification.")
        if options["require_replica"] and (not replica_configured or not replica_ok):
            raise CommandError(
                f"Read replica failed readiness verification: {reason}"
            )
