# [Layer: Infrastructure/Database] -- partition_manager.py
from __future__ import annotations

import datetime
import re
from typing import Dict, List, Optional, Tuple

from django.db import connections


RANGE_PARTITIONED_TABLES: Tuple[str, ...] = (
    "Features_sitevisit",
    "Features_batchhistory",
)

RANGE_PARTITION_KEYS: Dict[str, str] = {
    "Features_sitevisit": "visited_at",
    "Features_batchhistory": "timestamp",
}

HASH_PARTITIONED_TABLES: Dict[str, Tuple[str, int]] = {
    "ai_faq_cache": ("question", 4),
}

_SAFE_IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}$")


class PartitionManager:
    """Builds and provisions PostgreSQL 16 declarative RANGE and HASH partitions idempotently."""

    @staticmethod
    def validate_identifier(identifier: str) -> str:
        """Ensure a SQL identifier is strictly alphanumeric/underscore within PostgreSQL limits."""
        if not isinstance(identifier, str) or not _SAFE_IDENTIFIER_RE.match(identifier):
            raise ValueError(f"Unsafe SQL identifier: {identifier!r}")
        return identifier

    @classmethod
    def _resolve_parent_table(cls, table_name: str, parent_table: Optional[str]) -> str:
        if parent_table is None:
            return cls.validate_identifier(table_name)
        validated = cls.validate_identifier(parent_table)
        allowed_parents = {table_name, f"{table_name}_part"}
        if validated not in allowed_parents:
            raise ValueError(
                f"Parent table {validated!r} is not allowed for logical table {table_name!r}"
            )
        return validated

    @staticmethod
    def _validate_non_negative_int(value: int, field_name: str) -> int:
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError(f"{field_name} must be a non-negative integer, got {value!r}")
        return value

    @classmethod
    def iter_target_months(
        cls,
        anchor: Optional[datetime.date] = None,
        months_back: int = 1,
        months_ahead: int = 3,
    ) -> List[Tuple[int, int]]:
        """Return ordered (year, month) tuples spanning [anchor - months_back, anchor + months_ahead]."""
        cls._validate_non_negative_int(months_back, "months_back")
        cls._validate_non_negative_int(months_ahead, "months_ahead")

        if anchor is None:
            base = datetime.date.today().replace(day=1)
        elif isinstance(anchor, datetime.datetime):
            base = anchor.date().replace(day=1)
        elif isinstance(anchor, datetime.date):
            base = anchor.replace(day=1)
        else:
            raise TypeError(f"anchor must be a date, datetime, or None, got {type(anchor).__name__}")

        result: List[Tuple[int, int]] = []
        for offset in range(-months_back, months_ahead + 1):
            total_months = (base.year * 12 + (base.month - 1)) + offset
            year, zero_month = divmod(total_months, 12)
            result.append((year, zero_month + 1))
        return result

    @classmethod
    def build_month_partition_name(cls, table_name: str, year: int, month: int) -> str:
        if table_name not in RANGE_PARTITIONED_TABLES:
            raise ValueError(f"Unsupported range-partitioned table: {table_name!r}")
        if isinstance(year, bool) or not isinstance(year, int) or not (1970 <= year <= 9999):
            raise ValueError(f"Invalid partition year: {year!r}")
        if isinstance(month, bool) or not isinstance(month, int) or not (1 <= month <= 12):
            raise ValueError(f"Invalid partition month: {month!r}")
        return cls.validate_identifier(f"{table_name}_y{year:04d}m{month:02d}")

    @classmethod
    def build_month_partition_sql(
        cls,
        table_name: str,
        year: int,
        month: int,
        parent_table: Optional[str] = None,
    ) -> str:
        part_name = cls.build_month_partition_name(table_name, year, month)
        parent = cls._resolve_parent_table(table_name, parent_table)
        start_date = datetime.date(year, month, 1)
        next_month = 1 if month == 12 else month + 1
        next_year = year + 1 if month == 12 else year
        end_date = datetime.date(next_year, next_month, 1)
        return (
            f'CREATE TABLE IF NOT EXISTS "{part_name}" '
            f'PARTITION OF "{parent}" '
            f"FOR VALUES FROM ('{start_date.isoformat()} 00:00:00+00') "
            f"TO ('{end_date.isoformat()} 00:00:00+00');"
        )

    @classmethod
    def build_default_partition_sql(
        cls,
        table_name: str,
        parent_table: Optional[str] = None,
    ) -> str:
        if table_name not in RANGE_PARTITIONED_TABLES:
            raise ValueError(f"Unsupported range-partitioned table: {table_name!r}")
        part_name = cls.validate_identifier(f"{table_name}_default")
        parent = cls._resolve_parent_table(table_name, parent_table)
        return f'CREATE TABLE IF NOT EXISTS "{part_name}" PARTITION OF "{parent}" DEFAULT;'

    @classmethod
    def build_hash_partition_name(
        cls,
        table_name: str,
        remainder: int,
        modulus: Optional[int] = None,
    ) -> str:
        if table_name not in HASH_PARTITIONED_TABLES:
            raise ValueError(f"Unsupported hash-partitioned table: {table_name!r}")
        _key, default_modulus = HASH_PARTITIONED_TABLES[table_name]
        resolved_modulus = default_modulus if modulus is None else modulus
        if isinstance(resolved_modulus, bool) or not isinstance(resolved_modulus, int) or resolved_modulus < 1:
            raise ValueError(f"Invalid hash modulus: {resolved_modulus!r}")
        if (
            isinstance(remainder, bool)
            or not isinstance(remainder, int)
            or not (0 <= remainder < resolved_modulus)
        ):
            raise ValueError(
                f"Hash remainder {remainder!r} must satisfy 0 <= remainder < {resolved_modulus}"
            )
        return cls.validate_identifier(f"{table_name}_p{remainder}")

    @classmethod
    def build_hash_partition_sql(
        cls,
        table_name: str,
        remainder: int,
        modulus: Optional[int] = None,
        parent_table: Optional[str] = None,
    ) -> str:
        if table_name not in HASH_PARTITIONED_TABLES:
            raise ValueError(f"Unsupported hash-partitioned table: {table_name!r}")
        _key, default_modulus = HASH_PARTITIONED_TABLES[table_name]
        resolved_modulus = default_modulus if modulus is None else modulus
        part_name = cls.build_hash_partition_name(table_name, remainder, modulus=resolved_modulus)
        parent = cls._resolve_parent_table(table_name, parent_table)
        return (
            f'CREATE TABLE IF NOT EXISTS "{part_name}" '
            f'PARTITION OF "{parent}" '
            f"FOR VALUES WITH (MODULUS {resolved_modulus}, REMAINDER {remainder});"
        )

    @classmethod
    def is_partitioned_table(cls, cursor, table_name: str) -> bool:
        validated = cls.validate_identifier(table_name)
        cursor.execute(
            """
            SELECT c.relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema() AND c.relname = %s
            """,
            [validated],
        )
        row = cursor.fetchone()
        return bool(row and row[0] == "p")

    @classmethod
    def ensure_hash_partitions(cls, using: str = "default") -> List[str]:
        conn = connections[using]
        if conn.vendor != "postgresql":
            return []

        created_or_verified: List[str] = []
        with conn.cursor() as cursor:
            for table_name, (_key, modulus) in HASH_PARTITIONED_TABLES.items():
                if not cls.is_partitioned_table(cursor, table_name):
                    continue
                for remainder in range(modulus):
                    part_name = cls.build_hash_partition_name(table_name, remainder, modulus=modulus)
                    cursor.execute(cls.build_hash_partition_sql(table_name, remainder, modulus=modulus))
                    created_or_verified.append(part_name)
        return created_or_verified

    @classmethod
    def ensure_future_partitions(
        cls,
        months_ahead: int = 3,
        months_back: int = 1,
        using: str = "default",
        anchor: Optional[datetime.date] = None,
        include_hash: bool = True,
    ) -> List[str]:
        cls._validate_non_negative_int(months_ahead, "months_ahead")
        cls._validate_non_negative_int(months_back, "months_back")

        conn = connections[using]
        if conn.vendor != "postgresql":
            return []

        created_or_verified: List[str] = []
        targets = cls.iter_target_months(
            anchor=anchor,
            months_back=months_back,
            months_ahead=months_ahead,
        )

        with conn.cursor() as cursor:
            for table_name in RANGE_PARTITIONED_TABLES:
                if not cls.is_partitioned_table(cursor, table_name):
                    continue
                cursor.execute(cls.build_default_partition_sql(table_name))
                for year, month in targets:
                    part_name = cls.build_month_partition_name(table_name, year, month)
                    cursor.execute(cls.build_month_partition_sql(table_name, year, month))
                    created_or_verified.append(part_name)

            if include_hash:
                for table_name, (_key, modulus) in HASH_PARTITIONED_TABLES.items():
                    if not cls.is_partitioned_table(cursor, table_name):
                        continue
                    for remainder in range(modulus):
                        part_name = cls.build_hash_partition_name(table_name, remainder, modulus=modulus)
                        cursor.execute(
                            cls.build_hash_partition_sql(table_name, remainder, modulus=modulus)
                        )
                        created_or_verified.append(part_name)

        return created_or_verified
