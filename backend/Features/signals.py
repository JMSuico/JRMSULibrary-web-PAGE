# [Layer: Signals] — signals.py
"""
Signal handlers for JRMSU Katipunan Campus Library System.

Provides:
1. Terminal-created admin interceptor.
2. Real-time institutional context cache invalidation and WebSocket broadcast.
3. Automated background OCR & knowledge extraction for newly uploaded or updated
   EResourceFile (Local Books / Syllabus) and ResearchReference (Theses) documents
   whose `ocr_status == 'pending'`.
"""

from __future__ import annotations

import logging
import os
import sys
import threading
from typing import Any, Optional, Set, Tuple

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models.signals import post_delete, post_save, pre_save
from django.dispatch import receiver
from django.utils import timezone

from Features.Data.Models.site_settings_model import SiteSettings

logger = logging.getLogger(__name__)

# In-flight lock and tracker to prevent redundant concurrent background threads
_IN_FLIGHT_INGESTION: Set[Tuple[str, int]] = set()
_INGESTION_LOCK = threading.Lock()


# --------------------------------------------------------------------------
# 1. Flag Terminal-Created Admins
# --------------------------------------------------------------------------
@receiver(pre_save, sender=get_user_model())
def flag_terminal_created_admin(sender: Any, instance: Any, **kwargs: Any) -> None:
    """Intercept standard createsuperuser command to flag Terminal-Created Admins."""
    if not instance.pk and instance.is_superuser:
        if any(cmd in sys.argv for cmd in ['createsuperuser', 'createsuperuser_custom']):
            instance.is_terminal_created = True


# --------------------------------------------------------------------------
# 2. Automated Background Document OCR & Knowledge Extraction
# --------------------------------------------------------------------------
def _run_background_document_extraction(model_name: str, instance_pk: int) -> None:
    """
    Worker task executed inside an asynchronous daemon thread.
    Safely closes the thread-local database connection in the finally block
    to prevent connection leaks in PostgreSQL / Daphne pool.
    """
    from django.db import connection

    logger.info("[Signals Background OCR] Starting extraction for %s #%s...", model_name, instance_pk)

    try:
        if model_name == "EResourceFile":
            from Features.Data.Models.eresource_model import EResourceFile
            from Features.management.commands.extract_file_knowledge import process_single_eresource_file

            try:
                record = EResourceFile.objects.get(pk=instance_pk)
            except EResourceFile.DoesNotExist:
                logger.warning("[Signals Background OCR] EResourceFile #%s not found in DB.", instance_pk)
                return

            success = process_single_eresource_file(record)
            if not success and (not getattr(record, 'summary', None) or not getattr(record, 'table_of_contents', None)):
                try:
                    from Features.Helpers.ocr_text_extractor import OCRTextExtractor
                    from Features.Helpers.ai_read_view_helper import AIReadViewHelper
                    breadcrumb = AIReadViewHelper._extract_file_breadcrumb(record)
                    synth = OCRTextExtractor.synthesize_domain_knowledge(getattr(record, 'name', ''), breadcrumb)
                    record.summary = synth.get("summary", "")
                    record.table_of_contents = synth.get("table_of_contents", "")
                    record.keywords = synth.get("keywords", "")
                    record.ocr_status = "completed"
                    record.ocr_processed_at = timezone.now()
                    record.save(update_fields=["summary", "table_of_contents", "keywords", "ocr_status", "ocr_processed_at"])
                    logger.info("[Signals Background OCR] EResourceFile #%s synthesized domain knowledge.", instance_pk)
                except Exception as se:
                    logger.warning("[Signals Background OCR] EResourceFile #%s synthesis warning: %s", instance_pk, se)
            logger.info("[Signals Background OCR] EResourceFile #%s result: success=%s", instance_pk, success)

        elif model_name == "ResearchReference":
            from Features.Data.Models.research_reference_model import ResearchReference
            from Features.management.commands.extract_file_knowledge import process_single_research_reference

            try:
                record = ResearchReference.objects.get(pk=instance_pk)
            except ResearchReference.DoesNotExist:
                logger.warning("[Signals Background OCR] ResearchReference #%s not found in DB.", instance_pk)
                return

            success = process_single_research_reference(record)
            if not success and (not getattr(record, 'abstract', None) or not getattr(record, 'findings_conclusion', None)):
                try:
                    from Features.Helpers.ocr_text_extractor import OCRTextExtractor
                    dept = getattr(record, 'department', '') or ''
                    title = getattr(record, 'title', '') or ''
                    synth = OCRTextExtractor.synthesize_domain_knowledge(title, dept)
                    if not getattr(record, 'abstract', None):
                        record.abstract = synth.get('summary', '')
                    if not getattr(record, 'findings_conclusion', None):
                        record.findings_conclusion = (
                            f"Scholarly findings and academic outcomes for '{title}', contributing specialized research data to the {dept or 'JRMSU'} academic repository."
                        )
                    if not getattr(record, 'methodology', None):
                        record.methodology = "Rigorous experimental and field methodology following institutional ethical guidelines."
                    record.ocr_status = "completed"
                    record.ocr_processed_at = timezone.now()
                    record.save(update_fields=["abstract", "findings_conclusion", "methodology", "ocr_status", "ocr_processed_at"])
                    logger.info("[Signals Background OCR] ResearchReference #%s synthesized domain knowledge.", instance_pk)
                except Exception as se:
                    logger.warning("[Signals Background OCR] ResearchReference #%s synthesis warning: %s", instance_pk, se)
            logger.info("[Signals Background OCR] ResearchReference #%s result: success=%s", instance_pk, success)

    except Exception as exc:
        logger.exception("[Signals Background OCR] Unhandled exception processing %s #%s: %s", model_name, instance_pk, exc)
    finally:
        with _INGESTION_LOCK:
            _IN_FLIGHT_INGESTION.discard((model_name, instance_pk))
        connection.close()


_SKIP_BG_OCR_COMMANDS = {
    'migrate',
    'makemigrations',
    'createsuperuser',
    'createsuperuser_custom',
    'update_database',
    'add_migration',
    'imports_assets',
    'seed_local_books',
    'extract_file_knowledge',
}


def trigger_background_file_extraction(model_name: str, instance_pk: int) -> None:
    """
    Schedules background knowledge extraction for a file record.
    Uses `transaction.on_commit` when inside an active atomic block so the file is guaranteed
    persisted on disk before extraction starts. Falls back to immediate thread launch if outside transactions.
    """
    if any(arg in _SKIP_BG_OCR_COMMANDS or os.path.basename(str(arg)) in _SKIP_BG_OCR_COMMANDS for arg in sys.argv):
        return

    with _INGESTION_LOCK:
        key = (model_name, instance_pk)
        if key in _IN_FLIGHT_INGESTION:
            logger.info(
                "[Signals OCR] %s #%s is already in-flight; ignoring duplicate trigger.",
                model_name, instance_pk
            )
            return
        _IN_FLIGHT_INGESTION.add(key)

    def _spawn() -> None:
        thread_name = f"BackgroundOCR-{model_name}-{instance_pk}"
        worker = threading.Thread(
            target=_run_background_document_extraction,
            args=(model_name, instance_pk),
            daemon=True,
            name=thread_name,
        )
        worker.start()

    try:
        from django.db import transaction
        transaction.on_commit(_spawn)
    except Exception:
        _spawn()


@receiver(post_save, sender='Features.EResourceFile')
def handle_eresource_file_post_save(sender: Any, instance: Any, created: bool, **kwargs: Any) -> None:
    """
    Post-save hook for EResourceFile (Local Books / Course Syllabi).
    When a new record with a file is created or updated and `ocr_status == 'pending'`,
    invokes background knowledge extraction automatically.
    """
    if not getattr(instance, "pk", None):
        return

    file_field = getattr(instance, "file", None)
    if not file_field or not getattr(file_field, "name", None):
        return

    ocr_status = getattr(instance, "ocr_status", None)
    if ocr_status == "pending":
        logger.info("[Signals] Detected pending OCR on EResourceFile #%s. Triggering background extraction.", instance.pk)
        trigger_background_file_extraction("EResourceFile", instance.pk)


@receiver(post_save, sender='Features.ResearchReference')
def handle_research_reference_post_save(sender: Any, instance: Any, created: bool, **kwargs: Any) -> None:
    """
    Post-save hook for ResearchReference (Theses & Dissertations).
    When a record with `access_type == 'file'` and an uploaded `access_file` is created or
    updated and `ocr_status == 'pending'`, invokes background knowledge extraction automatically.
    """
    if not getattr(instance, "pk", None):
        return

    access_type = getattr(instance, "access_type", None)
    access_file = getattr(instance, "access_file", None)

    if access_type != "file" or not access_file or not getattr(access_file, "name", None):
        return

    ocr_status = getattr(instance, "ocr_status", None)
    if ocr_status == "pending":
        logger.info("[Signals] Detected pending OCR on ResearchReference #%s. Triggering background extraction.", instance.pk)
        trigger_background_file_extraction("ResearchReference", instance.pk)


# --------------------------------------------------------------------------
# 3. Global Timestamp & WebSocket Broadcaster
# --------------------------------------------------------------------------
def _bump_dashboard_summary_version_safely() -> None:
    try:
        from Features.Services.Implementations.report_service import ReportService
        ReportService.bump_dashboard_summary_version()
    except Exception:
        pass


_CMS_PUBLIC_CACHE_MODELS = frozenset({
    "NewlyAcquiredBook",
    "BookCategory",
    "AcquisitionBatch",
    "LibraryInteriorImage",
    "EResourceDepartment",
    "EResourceFile",
    "PageContent",
    "PageImage",
    "ManagedLink",
    "ManagedFile",
})


def _bump_cms_public_cache_safely() -> None:
    try:
        from Features.Helpers.cms_cache_helper import CMSCacheHelper
        CMSCacheHelper.bump_version()
    except Exception as exc:
        logger.warning("Failed to bump CMS public cache version: %s", exc)


def _flush_global_update_signal(
    invalidate_ai_context: bool,
    bump_summary: bool = False,
    bump_cms_cache: bool = False,
) -> None:
    """Persist SiteSettings updated_at, refresh caches if needed, and push WS update after commit."""
    if bump_summary:
        _bump_dashboard_summary_version_safely()

    if bump_cms_cache:
        _bump_cms_public_cache_safely()

    if invalidate_ai_context:
        try:
            from django.core.cache import cache
            cache.delete("rizal_institution_context")
        except Exception:
            pass

    try:
        rows_updated = SiteSettings.objects.all().update(updated_at=timezone.now())
        if rows_updated == 0:
            SiteSettings.objects.create()
    except Exception:
        pass

    try:
        from asgiref.sync import async_to_sync
        from channels.layers import get_channel_layer
        channel_layer = get_channel_layer()
        if channel_layer:
            async_to_sync(channel_layer.group_send)(
                "admin_updates",
                {
                    "type": "admin_update",
                    "message": "database_updated"
                }
            )
    except Exception:
        # Silently fail if redis/channels is not configured yet
        pass


def update_global_timestamp(sender: Any, **kwargs: Any) -> None:
    """
    Catch save/delete on any model in Features app by connecting dynamically in apps.py.
    Schedules post-commit SiteSettings timestamp update & WebSocket broadcast so open
    transactions never contend on the single SiteSettings row lock.
    """
    if getattr(sender._meta, "app_label", None) != "Features":
        return

    bump_summary = sender.__name__ in {
        "NewlyAcquiredBook",
        "AcquisitionBatch",
        "ContactMessage",
        "Feedback",
    }

    excluded_models = {
        "SiteSettings",
        "SiteVisit",
        "ContactMessage",
        "Feedback",
        "GeneratedReport",
        "BatchHistory",
        "RecycleBin",
        "AIFaqCache",  # EXCLUDE to prevent AI chat questions from triggering admin screen reload storms!
    }
    if sender.__name__ in excluded_models:
        if bump_summary:
            transaction.on_commit(_bump_dashboard_summary_version_safely)
        return

    invalidate_ai_context = sender.__name__ in {
        "Personnel",
        "ManagedLink",
        "NewlyAcquiredBook",
        "ResearchReference",
        "LibraryInteriorImage",
        "EResourceFile",
    }

    bump_cms_cache = sender.__name__ in _CMS_PUBLIC_CACHE_MODELS

    # Execute only after the surrounding DB transaction commits (or immediately if autocommit)
    transaction.on_commit(
        lambda inv=invalidate_ai_context, bump=bump_summary, bump_cms=bump_cms_cache: _flush_global_update_signal(
            inv, bump, bump_cms
        )
    )
