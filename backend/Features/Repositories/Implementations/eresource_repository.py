# [Layer: Repositories/Implementations] — eresource_repository.py
from typing import List, Optional, Any
from django.db.models import Prefetch, Q
from Features.Data.Models import EResourceDepartment, EResourceFile
from Features.Repositories.Interfaces import IEResourceDepartmentRepository, IEResourceFileRepository

# Heavy document blobs are excluded from list/tree queries to prevent 100s of MB of TCP/RAM overhead.
_DEFERRED_FILE_LIST_FIELDS = ('extracted_text', 'summary', 'table_of_contents', 'keywords')
_DEFERRED_FILE_AI_FIELDS = ('extracted_text',)
_FILE_DEPARTMENT_SELECT_RELATED = (
    'department',
    'department__parent',
    'department__parent__parent',
    'department__parent__parent__parent',
)
_TREE_PREFETCH_MAX_DEPTH = 6


def _build_department_tree_prefetches(max_depth: int = _TREE_PREFETCH_MAX_DEPTH) -> List[Prefetch]:
    """Build Prefetch descriptors so tree serialization avoids N+1 queries and heavy text blobs."""
    prefetches: List[Prefetch] = []
    deferred_files_qs = EResourceFile.objects.defer(*_DEFERRED_FILE_LIST_FIELDS).order_by('name')
    ordered_children_qs = EResourceDepartment.objects.order_by('order', 'id')
    for depth in range(max_depth):
        prefix = 'children__' * depth
        prefetches.append(Prefetch(f'{prefix}files', queryset=deferred_files_qs))
        if depth + 1 < max_depth:
            prefetches.append(Prefetch(f'{prefix}children', queryset=ordered_children_qs))
    return prefetches


class EResourceDepartmentRepository(IEResourceDepartmentRepository):
    def get_root_departments(self) -> List[Any]:
        return list(
            EResourceDepartment.objects.filter(parent=None)
            .prefetch_related(*_build_department_tree_prefetches())
            .order_by('order', 'id')
        )

    def get_root_department_names(self) -> List[str]:
        return list(
            EResourceDepartment.objects.filter(parent=None)
            .order_by('order', 'id')
            .values_list('name', flat=True)
        )

    def get_all(self):
        return list(EResourceDepartment.objects.all())

    def get_all_with_parents(self) -> List[Any]:
        return list(EResourceDepartment.objects.select_related('parent', 'parent__parent').order_by('order', 'id'))
        
    def get_by_id(self, id: int):
        return EResourceDepartment.objects.filter(id=id).first()

    def create(self, data: dict):
        return EResourceDepartment.objects.create(**data)

    def update(self, id: int, data: dict):
        EResourceDepartment.objects.filter(id=id).update(**data)
        return self.get_by_id(id)

    def delete(self, id: int) -> bool:
        obj = self.get_by_id(id)
        if obj:
            obj.delete()
            return True
        return False


class EResourceFileRepository(IEResourceFileRepository):
    def get_all_active(self) -> List[Any]:
        # Defer extracted_text (hundreds of MB across 500+ books); keep summary/TOC/keywords for AI matching.
        return list(
            EResourceFile.objects.filter(is_active=True)
            .select_related(*_FILE_DEPARTMENT_SELECT_RELATED)
            .defer(*_DEFERRED_FILE_AI_FIELDS)
        )

    def get_all(self):
        return list(EResourceFile.objects.defer(*_DEFERRED_FILE_LIST_FIELDS))

    def search_active_files(self, tokens: List[str], limit: int = 15) -> List[Any]:
        clean_tokens = [tok.strip() for tok in (tokens or []) if tok and tok.strip()]
        if not clean_tokens or (limit is not None and limit <= 0):
            return []

        base_qs = (
            EResourceFile.objects.filter(is_active=True)
            .defer(*_DEFERRED_FILE_AI_FIELDS)
            .select_related(*_FILE_DEPARTMENT_SELECT_RELATED)
        )

        # Phase 1: Fast metadata search (title/name, department, keywords, TOC).
        # Skip heavy full-table summary/extracted_text TOAST scans whenever metadata matches exist.
        meta_query = Q()
        for tok in clean_tokens:
            meta_query |= (
                Q(name__icontains=tok) |
                Q(department__name__icontains=tok) |
                Q(keywords__icontains=tok) |
                Q(table_of_contents__icontains=tok)
            )
        meta_matches = list(base_qs.filter(meta_query)[: max(limit * 3, 40)])
        if meta_matches:
            return meta_matches

        # Phase 2: Lightweight summary fallback before touching full-text TOAST storage.
        summary_query = Q()
        for tok in clean_tokens:
            summary_query |= Q(summary__icontains=tok)
        summary_matches = list(base_qs.filter(summary_query)[:limit])
        if summary_matches:
            return summary_matches

        # Phase 3: Last-resort extracted_text scan only when metadata and summary yield 0 matches.
        text_query = Q()
        for tok in clean_tokens:
            text_query |= Q(extracted_text__icontains=tok)
        return list(base_qs.filter(text_query)[:limit])

    def get_by_id(self, id: int):
        return EResourceFile.objects.select_related('department', 'department__parent').filter(id=id).first()

    def get_by_id_with_full_text(self, id: int):
        return EResourceFile.objects.select_related('department', 'department__parent').filter(id=id).first()

    def create(self, data: dict):
        return EResourceFile.objects.create(**data)

    def update(self, id: int, data: dict):
        from django.db import transaction
        from Features.Helpers.media_cleanup_helper import delete_stale_media_and_thumbnail

        with transaction.atomic():
            obj = EResourceFile.objects.select_for_update().select_related('department', 'department__parent').filter(id=id).first()
            if not obj:
                return None

            old_file_name = obj.file.name if getattr(obj, 'file', None) else ''
            file_replaced = 'file' in data and data['file'] is not None and not isinstance(data['file'], str)

            for key, value in data.items():
                if key == 'file' and isinstance(value, str):
                    continue
                setattr(obj, key, value)
            obj.save()

            if file_replaced and old_file_name:
                new_file_name = obj.file.name if getattr(obj, 'file', None) else ''
                if new_file_name != old_file_name:
                    transaction.on_commit(lambda name=old_file_name: delete_stale_media_and_thumbnail(name))
            return obj

    def delete(self, id: int) -> bool:
        obj = self.get_by_id(id)
        if obj:
            obj.delete()
            return True
        return False
