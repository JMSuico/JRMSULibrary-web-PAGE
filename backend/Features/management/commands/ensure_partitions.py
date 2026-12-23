# [Layer: Management/Commands] -- ensure_partitions.py
from __future__ import annotations

from django.core.management.base import BaseCommand, CommandError

from Features.Infrastructure.Database.partition_manager import PartitionManager


class Command(BaseCommand):
    help = "Create or verify PostgreSQL 16 declarative RANGE and HASH partitions idempotently."

    def add_arguments(self, parser):
        parser.add_argument(
            "--months-ahead",
            type=int,
            default=3,
            help="Number of upcoming calendar months to pre-create for RANGE-partitioned tables (default: 3).",
        )
        parser.add_argument(
            "--months-back",
            type=int,
            default=1,
            help="Number of prior calendar months to verify for RANGE-partitioned tables (default: 1).",
        )
        parser.add_argument(
            "--database",
            type=str,
            default="default",
            help="Django DATABASES alias to target (default: default).",
        )
        parser.add_argument(
            "--skip-hash",
            action="store_true",
            default=False,
            help="Skip verifying HASH partitions (ai_faq_cache).",
        )

    def handle(self, *args, **options):
        months_ahead = options["months_ahead"]
        months_back = options["months_back"]
        using = options["database"]
        include_hash = not options["skip_hash"]

        if months_ahead < 0:
            raise CommandError("--months-ahead must be >= 0.")
        if months_back < 0:
            raise CommandError("--months-back must be >= 0.")

        ensured = PartitionManager.ensure_future_partitions(
            months_ahead=months_ahead,
            months_back=months_back,
            using=using,
            include_hash=include_hash,
        )

        if not ensured:
            self.stdout.write(
                self.style.WARNING(
                    "No partitions ensured (database is not PostgreSQL or tables are not partitioned)."
                )
            )
            return

        self.stdout.write(
            self.style.SUCCESS(f"Ensured {len(ensured)} partition(s): {', '.join(ensured)}")
        )
