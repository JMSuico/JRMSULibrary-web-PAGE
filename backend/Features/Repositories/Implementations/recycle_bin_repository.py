# [Layer: Repositories/Implementations] — recycle_bin_repository.py
import logging
from typing import List, Optional, Any
from datetime import timedelta
from django.utils import timezone
from Features.Data.Models import RecycleBin
from Features.Helpers.media_cleanup_helper import (
    clean_snapshot_media_dict,
    normalize_restored_media_path,
)
from Features.Repositories.Interfaces import IRecycleBinRepository

from Features.Data.Models.acquisition_batch_model import AcquisitionBatch
from Features.Data.Models.newly_acquired_book_model import NewlyAcquiredBook
from Features.Data.Models.page_content_model import PageContent
from Features.Data.Models.page_image_model import PageImage
from Features.Data.Models.managed_link_model import ManagedLink
from Features.Data.Models.managed_file_model import ManagedFile
from Features.Data.Models.eresource_model import EResourceDepartment, EResourceFile
from Features.Data.Models.contact_message_model import ContactMessage
from Features.Data.Models.personnel_model import Personnel
from Features.Data.Models.research_reference_model import ResearchReference

logger = logging.getLogger(__name__)


class RecycleBinRepository(IRecycleBinRepository):
    @staticmethod
    def _clean_media_value(val: Any) -> Any:
        return normalize_restored_media_path(val)

    def _auto_purge_if_due(self) -> None:
        from django.core.cache import cache
        try:
            if cache.add("recycle_bin:auto_purge_guard", "1", timeout=3600):
                self.delete_older_than(30)
        except Exception:
            self.delete_older_than(30)

    def get_all(self) -> List[Any]:
        self._auto_purge_if_due()
        return list(RecycleBin.objects.all())

    def get_by_module(self, module: str) -> List[Any]:
        self._auto_purge_if_due()
        return list(RecycleBin.objects.filter(source_module=module))

    def get_by_id(self, id: int) -> Optional[Any]:
        return RecycleBin.objects.filter(id=id).first()

    def get_by_id_for_update(self, id: int) -> Optional[Any]:
        return RecycleBin.objects.select_for_update().filter(id=id).first()

    def batch_exists(self, batch_id: int) -> bool:
        return AcquisitionBatch.objects.filter(id=batch_id).exists()

    def create(self, original_id: int, source_module: str, item_name: str, data_snapshot: dict, user_id: int = None) -> Any:
        safe_item_name = str(item_name or "Deleted Item")[:300]
        return RecycleBin.objects.create(
            original_id=original_id,
            source_module=source_module,
            item_name=safe_item_name,
            data_snapshot=data_snapshot,
            deleted_by=user_id
        )

    def delete_permanently(self, id: int) -> bool:
        obj = self.get_by_id(id)
        if obj:
            obj.delete()
            return True
        return False

    def delete_older_than(self, days: int) -> int:
        cutoff = timezone.now() - timedelta(days=days)
        deleted_count, _ = RecycleBin.objects.filter(deleted_at__lt=cutoff).delete()
        return deleted_count

    def restore_entity(self, item: Any) -> bool:
        try:
            if item.source_module == 'BATCH':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                books_data = snap.pop('books', [])
                snap.pop('is_display_batch', None)

                batch = AcquisitionBatch.objects.create(
                    name=snap.get('name', 'Restored Batch'),
                    description=snap.get('description', ''),
                    status=snap.get('status', 'archived'),
                    is_display_batch=False,
                    remarks=snap.get('remarks', ''),
                )

                for book_data in books_data:
                    cover_val = self._clean_media_value(book_data.get('cover_image'))
                    create_kwargs = dict(
                        batch=batch,
                        title=book_data.get('title', ''),
                        author=book_data.get('author', ''),
                        accession_number=book_data.get('accession_number', ''),
                        category=book_data.get('category', ''),
                    )
                    if cover_val:
                        create_kwargs['cover_image'] = cover_val
                    NewlyAcquiredBook.objects.create(**create_kwargs)
                return True

            elif item.source_module == 'CMS_CONTENT':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                snap.pop('updated_at', None)
                PageContent.objects.create(**snap)
                return True

            elif item.source_module == 'CMS_IMAGE':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                PageImage.objects.create(**snap)
                return True

            elif item.source_module == 'CMS_LINK':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                ManagedLink.objects.create(**snap)
                return True

            elif item.source_module == 'CMS_FILE':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                snap.pop('uploaded_at', None)
                ManagedFile.objects.create(**snap)
                return True

            elif item.source_module == 'PERSONNEL':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                snap.pop('photo_version', None)
                snap.pop('updated_at', None)
                Personnel.objects.create(**snap)
                return True

            elif item.source_module == 'RESEARCH_REF':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                snap.pop('created_at', None)
                snap.pop('updated_at', None)
                ResearchReference.objects.create(**snap)
                return True

            elif item.source_module == 'ERESOURCE_DEPT':
                def restore_dept(dept_snap, parent_id=None):
                    snap = clean_snapshot_media_dict(dept_snap)
                    children_data = snap.pop('children', [])
                    files_data = snap.pop('files', [])

                    if parent_id is None:
                        p_id = snap.pop('parent', None)
                        if p_id and EResourceDepartment.objects.filter(id=p_id).exists():
                            parent_id = p_id
                    else:
                        snap.pop('parent', None)

                    dept = EResourceDepartment.objects.create(parent_id=parent_id, **snap)

                    for file_snap in files_data:
                        f_snap = clean_snapshot_media_dict(file_snap)
                        f_snap.pop('department', None)
                        f_snap.pop('created_at', None)
                        f_snap.pop('updated_at', None)
                        EResourceFile.objects.create(department=dept, **f_snap)

                    for child_snap in children_data:
                        restore_dept(child_snap, parent_id=dept.id)

                    return dept

                restore_dept(item.data_snapshot)
                return True

            elif item.source_module == 'ERESOURCE_FILE':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                snap.pop('children', None)
                snap.pop('files', None)
                snap.pop('created_at', None)
                snap.pop('updated_at', None)

                dept_id = snap.pop('department', None)
                if not dept_id:
                    logger.warning("Cannot restore EResourceFile #%s: missing parent department id.", item.id)
                    return False
                dept = EResourceDepartment.objects.filter(id=dept_id).first()
                if not dept:
                    logger.warning(
                        "Cannot restore EResourceFile #%s: parent department #%s no longer exists.",
                        item.id,
                        dept_id,
                    )
                    return False
                EResourceFile.objects.create(department=dept, **snap)
                return True

            elif item.source_module == 'CONTACT_MSG':
                snap = clean_snapshot_media_dict(item.data_snapshot)
                snap.pop('attachments', None)
                snap.pop('created_at', None)
                ContactMessage.objects.create(**snap)
                return True

            logger.warning("Unsupported RecycleBin source_module=%r on item #%s.", item.source_module, item.id)
            return False
        except Exception:
            logger.exception("Restore failed in ORM for RecycleBin item #%s (%s).", getattr(item, 'id', None), getattr(item, 'source_module', None))
            return False
