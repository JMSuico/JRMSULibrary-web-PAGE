# [Layer: Services/Implementations] — report_service.py
import hashlib
from typing import List, Optional, Any, Tuple, Callable
from django.core.cache import cache
from Features.Services.Interfaces.i_report_service import IReportService
from Features.Repositories.Interfaces.i_report_repository import IReportRepository
from Features.Services.Implementations.recycle_bin_service import RecycleBinService
from Features.Repositories.Implementations.recycle_bin_repository import RecycleBinRepository

DASHBOARD_SUMMARY_VERSION_KEY = "dashboard:summary:version"
DASHBOARD_SUMMARY_TTL_SECONDS = 20

class ReportService(IReportService):
    def __init__(self, repo: IReportRepository = None):
        if repo is None:
            from Features.Repositories.Implementations.report_repository import ReportRepository
            repo = ReportRepository()
        self._repo = repo
        self._recycle_service = RecycleBinService()

    def generate_and_save_report(self, title: str, report_type: str, date_range: str, generated_by: Any, report_data: dict) -> Any:
        return self._repo.create_report(title, report_type, date_range, generated_by, report_data)

    def get_history(self, search: str = '', limit: int = 10, offset: int = 0) -> Tuple[int, List[Any]]:
        return self._repo.get_history(search, limit, offset)

    def get_report_by_id(self, report_id: int) -> Optional[Any]:
        return self._repo.get_report_by_id(report_id)

    def archive_report(self, report_id: int) -> bool:
        return self._repo.archive_report(report_id)

    def unarchive_report(self, report_id: int) -> bool:
        return self._repo.unarchive_report(report_id)

    def get_archived_reports(self) -> List[Any]:
        return self._repo.get_archived_reports()

    def delete_report(self, report_id: int, user_id: int = None) -> bool:
        report = self._repo.get_report_by_id(report_id)
        if not report:
            return False

        snapshot = {
            "title": report.title,
            "report_type": report.report_type,
            "date_range": report.date_range,
            "report_data": report.report_data,
            "generated_by_id": report.generated_by.id if report.generated_by else None
        }

        self._recycle_service.move_to_bin(
            original_id=report.id,
            source_module='REPORT',
            item_name=f"{report.title} ({report.date_range})",
            data_snapshot=snapshot,
            user_id=user_id
        )

        return self._repo.delete_report(report_id)

    def delete(self, report_id: int, user_id: Optional[int] = None) -> bool:
        return self.delete_report(report_id, user_id=user_id)

    @staticmethod
    def bump_dashboard_summary_version() -> None:
        """Invalidate cached dashboard summary snapshots after domain writes."""
        try:
            current = cache.get(DASHBOARD_SUMMARY_VERSION_KEY, 1)
            next_val = (int(current) + 1) if isinstance(current, int) else 2
            cache.set(DASHBOARD_SUMMARY_VERSION_KEY, next_val, timeout=86400)
        except Exception:
            pass

    @staticmethod
    def get_or_compute_summary(
        report_type: str,
        date_range: str,
        compute_fn: Callable[[], dict],
    ) -> dict:
        """Return cached dashboard summary for current data version or compute & cache it."""
        safe_pair = hashlib.sha256(f"{report_type}|{date_range}".encode("utf-8")).hexdigest()[:16]
        version = 1
        try:
            raw_ver = cache.get(DASHBOARD_SUMMARY_VERSION_KEY)
            if isinstance(raw_ver, int) and raw_ver > 0:
                version = raw_ver
        except Exception:
            pass

        cache_key = f"dashboard:summary:v{version}:{safe_pair}"
        try:
            cached = cache.get(cache_key)
            if isinstance(cached, dict):
                return cached
        except Exception:
            pass

        result = compute_fn()
        try:
            if isinstance(result, dict):
                cache.set(cache_key, result, timeout=DASHBOARD_SUMMARY_TTL_SECONDS)
        except Exception:
            pass
        return result
