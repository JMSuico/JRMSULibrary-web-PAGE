# [Layer: Api/Controllers] — bulk_controller.py
import logging
import re

from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from Features.Services.Implementations.tasks import (
    _execute_bulk_delete,
    _execute_bulk_hard_delete,
    _execute_bulk_restore,
)

logger = logging.getLogger(__name__)

MAX_BULK_IDS = 500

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
    Universal bulk operation endpoint executing synchronous bounded bulk actions (<= 500 IDs).
    Requires Staff, Superuser, or Librarian privileges.
    """
    permission_classes = [permissions.IsAuthenticated, IsStaffOrLibrarian]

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
