# [Layer: Api/Controllers] -- bulk_controller.py
import logging
import os
import re

from celery.result import AsyncResult
from django.conf import settings
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from Features.Services.Implementations.tasks import (
    _execute_bulk_delete,
    _execute_bulk_hard_delete,
    _execute_bulk_restore,
    generic_bulk_delete_task,
    generic_bulk_hard_delete_task,
    generic_bulk_restore_task,
)

logger = logging.getLogger(__name__)

MAX_BULK_IDS = 500
SYNC_BULK_THRESHOLD = 50
ASYNC_BULK_THRESHOLD = SYNC_BULK_THRESHOLD

ALLOWED_ENTITY_TYPES = frozenset({
    'USER',
    'PERSONNEL',
    'ERESOURCE_DEPT',
    'ERESOURCE_FILE',
    'GALLERY',
    'CMS_LINK',
    'CMS_FILE',
    'CONTACT',
    'BATCH',
    'REPORT',
    'RESEARCH_REF',
    'BOOK',
})

_VALID_STR_ID_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
_VALID_TASK_ID_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$')


def _is_celery_enabled() -> bool:
    """Return True when Celery async dispatch is enabled via Django settings or environment."""
    setting_val = getattr(settings, "USE_CELERY", None)
    if setting_val is not None:
        if isinstance(setting_val, bool):
            return setting_val
        return str(setting_val).strip().lower() in ("true", "1", "yes")
    env_val = os.environ.get("USE_CELERY")
    if env_val is not None:
        return env_val.strip().lower() in ("true", "1", "yes")
    return not bool(getattr(settings, "CELERY_TASK_ALWAYS_EAGER", True))


def _is_truthy_flag(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ("true", "1", "yes")
    return False


def _should_dispatch_async(request, validated_ids) -> bool:
    """
    Keep batches <= SYNC_BULK_THRESHOLD synchronous by default.
    Route > SYNC_BULK_THRESHOLD (when Celery is enabled and sync is not forced)
    or explicit async=True requests to Celery.
    """
    data = getattr(request, "data", None) or {}
    query_params = getattr(request, "query_params", None) or {}

    if _is_truthy_flag(data.get("sync")) or _is_truthy_flag(query_params.get("sync")):
        return False

    if _is_truthy_flag(data.get("async")) or _is_truthy_flag(query_params.get("async")):
        return True

    return len(validated_ids) > SYNC_BULK_THRESHOLD and _is_celery_enabled()


def _is_valid_bulk_id(item) -> bool:
    """Return True if item is a positive integer or a valid bounded string ID."""
    if isinstance(item, bool):
        return False
    if isinstance(item, int):
        return item > 0
    if isinstance(item, str):
        s = item.strip()
        if not s or s != item or len(s) > 64:
            return False
        if s.isdigit():
            return int(s) > 0
        return bool(_VALID_STR_ID_RE.fullmatch(s))
    return False


def _validate_ids(ids):
    """Validate that ids is a non-empty list of <= 500 valid positive integer or string IDs."""
    if not isinstance(ids, list) or len(ids) == 0:
        return None, "ids must be a non-empty list."
    if len(ids) > MAX_BULK_IDS:
        return None, f"Too many ids; maximum allowed per request is {MAX_BULK_IDS}."
    if not all(_is_valid_bulk_id(item) for item in ids):
        return None, "All ids must be positive integers or valid string IDs."
    return ids, None


class IsStaffOrLibrarian(permissions.BasePermission):
    """Allow authenticated staff, superusers, or librarian accounts to perform bulk operations."""

    def has_permission(self, request, view):
        user = getattr(request, 'user', None)
        return bool(
            user
            and user.is_authenticated
            and (user.is_staff or user.is_superuser or getattr(user, 'is_librarian', False))
        )


class BulkActionViewSet(viewsets.ViewSet):
    """
    Universal bulk operation endpoint (bounded to <= 500 IDs per request).
    Executes synchronously (200 OK) for batches <= 50 IDs by default, and dispatches
    larger batches (when USE_CELERY is enabled) or explicit async=True requests to Celery (202 Accepted)
    with graceful synchronous fallback if broker dispatch fails.
    Requires Staff, Superuser, or Librarian privileges.
    """
    permission_classes = [permissions.IsAuthenticated, IsStaffOrLibrarian]

    def _try_dispatch_celery(self, action_label: str, task_fn, delay_args: tuple, validated_ids, user_id):
        """Dispatch a bulk task to Celery, returning a 202 Response or None to trigger sync fallback."""
        try:
            async_result = task_fn.delay(*delay_args, user_id=user_id)
            task_id = str(async_result.id)
            return Response(
                {
                    "detail": f"Bulk {action_label} queued for {len(validated_ids)} item(s).",
                    "task_id": task_id,
                    "status": "queued",
                    "queued": True,
                    "count": len(validated_ids),
                    "status_url": f"/api/system/bulk-actions/status/{task_id}/",
                },
                status=status.HTTP_202_ACCEPTED,
            )
        except Exception as exc:
            logger.warning(
                "Celery broker dispatch failed for bulk %s (%d items); falling back to synchronous execution: %s",
                action_label,
                len(validated_ids),
                exc,
            )
            return None

    @action(detail=False, methods=['post'])
    def delete(self, request):
        entity_type = request.data.get('type')
        if not isinstance(entity_type, str) or entity_type not in ALLOWED_ENTITY_TYPES:
            return Response(
                {"detail": "Invalid or unsupported entity type."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        validated_ids, err = _validate_ids(request.data.get('ids'))
        if err:
            return Response({"detail": err}, status=status.HTTP_400_BAD_REQUEST)

        if _should_dispatch_async(request, validated_ids):
            queued_resp = self._try_dispatch_celery(
                "delete",
                generic_bulk_delete_task,
                (entity_type, validated_ids),
                validated_ids,
                request.user.id,
            )
            if queued_resp is not None:
                return queued_resp

        try:
            result = _execute_bulk_delete(entity_type, validated_ids, user_id=request.user.id)
        except Exception:
            logger.exception("Bulk delete failed unexpectedly")
            return Response(
                {"detail": "Bulk delete failed."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "detail": f"Successfully deleted {result['deleted_count']} {entity_type} item(s).",
                "deleted_count": result["deleted_count"],
                "error_count": result["error_count"],
                "errors": result["errors"],
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=['post'])
    def restore(self, request):
        validated_ids, err = _validate_ids(request.data.get('ids'))
        if err:
            return Response({"detail": err}, status=status.HTTP_400_BAD_REQUEST)

        if _should_dispatch_async(request, validated_ids):
            queued_resp = self._try_dispatch_celery(
                "restore",
                generic_bulk_restore_task,
                (validated_ids,),
                validated_ids,
                request.user.id,
            )
            if queued_resp is not None:
                return queued_resp

        try:
            result = _execute_bulk_restore(validated_ids, user_id=request.user.id)
        except Exception:
            logger.exception("Bulk restore failed unexpectedly")
            return Response(
                {"detail": "Bulk restore failed."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "detail": f"Restored {result['restored_count']} item(s).",
                "restored_count": result["restored_count"],
                "error_count": result["error_count"],
                "errors": result["errors"],
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=['post'])
    def hard_delete(self, request):
        validated_ids, err = _validate_ids(request.data.get('ids'))
        if err:
            return Response({"detail": err}, status=status.HTTP_400_BAD_REQUEST)

        if _should_dispatch_async(request, validated_ids):
            queued_resp = self._try_dispatch_celery(
                "hard_delete",
                generic_bulk_hard_delete_task,
                (validated_ids,),
                validated_ids,
                request.user.id,
            )
            if queued_resp is not None:
                return queued_resp

        try:
            result = _execute_bulk_hard_delete(validated_ids, user_id=request.user.id)
        except Exception:
            logger.exception("Bulk hard delete failed unexpectedly")
            return Response(
                {"detail": "Bulk hard delete failed."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "detail": f"Hard deleted {result['deleted_count']} item(s).",
                "deleted_count": result["deleted_count"],
                "error_count": result["error_count"],
                "errors": result["errors"],
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=['get'], url_path=r'status/(?P<task_id>[^/.]+)')
    def task_status(self, request, task_id=None):
        if not task_id or not _VALID_TASK_ID_RE.fullmatch(task_id):
            return Response(
                {"detail": "Invalid task_id."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            async_result = AsyncResult(task_id)
            state = async_result.state
            ready = bool(async_result.ready())
            result = async_result.result if async_result.successful() else None
            error = str(async_result.result) if async_result.failed() else None
        except Exception:
            logger.exception("Failed to poll Celery task status for task_id=%s", task_id)
            return Response(
                {"detail": "Unable to retrieve task status."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        payload = {
            "task_id": task_id,
            "state": state,
            "ready": ready,
            "result": result,
        }
        if error is not None:
            payload["error"] = error

        return Response(payload, status=status.HTTP_200_OK)
