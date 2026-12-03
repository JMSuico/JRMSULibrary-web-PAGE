# [Layer: Repositories/Implementations] — recycle_bin_repository.py
from typing import List, Optional, Any
from datetime import timedelta
from django.utils import timezone
from Features.Data.Models import RecycleBin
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

class RecycleBinRepository(IRecycleBinRepository):
    @staticmethod
    def _clean_media_value(val: Any) -> Any:
        if isinstance(val, str) and '/media/' in val:
            cleaned = val.split('/media/')[-1]
            return cleaned.split('?', 1)[0].split('#', 1)[0]
        return val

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
        def _clean_urls(snap_dict):
            for k, v in snap_dict.items():
                snap_dict[k] = self._clean_media_value(v)
            return snap_dict

        try:
            if item.source_module == 'BATCH':
                snap = _clean_urls(dict(item.data_snapshot))
                books_data = snap.pop('books', [])
                snap.pop('id', None)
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
            elif item.source_module == 'CMS_CONTENT':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                PageContent.objects.create(**snap)
                
            elif item.source_module == 'CMS_IMAGE':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                PageImage.objects.create(**snap)

            elif item.source_module == 'CMS_LINK':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                ManagedLink.objects.create(**snap)

            elif item.source_module == 'CMS_FILE':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                ManagedFile.objects.create(**snap)

            elif item.source_module == 'PERSONNEL':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                snap.pop('photo_version', None)
                snap.pop('updated_at', None)
                Personnel.objects.create(**snap)

            elif item.source_module == 'RESEARCH_REF':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                snap.pop('created_at', None)
                snap.pop('updated_at', None)
                ResearchReference.objects.create(**snap)

            elif item.source_module == 'ERESOURCE_DEPT':
                def restore_dept(dept_snap, parent_id=None):
                    snap = _clean_urls(dict(dept_snap))
                    snap.pop('id', None)
                    children_data = snap.pop('children', [])
                    files_data = snap.pop('files', [])
                    
                    if parent_id is None:
                        p_id = snap.pop('parent', None)
                        if p_id and EResourceDepartment.objects.filter(id=p_id).exists():
                            parent_id = p_id
                    else:
                        snap.pop('parent', None)
                    
                    dept = EResourceDepartment.objects.create(parent_id=parent_id, **snap)
                    
                    # Restore files
                    for file_snap in files_data:
                        f_snap = _clean_urls(dict(file_snap))
                        f_snap.pop('id', None)
                        f_snap.pop('department', None)
                        f_snap.pop('created_at', None)
                        f_snap.pop('updated_at', None)
                        EResourceFile.objects.create(department=dept, **f_snap)
                        
                    # Restore sub-departments recursively
                    for child_snap in children_data:
                        restore_dept(child_snap, parent_id=dept.id)
                        
                    return dept

                restore_dept(item.data_snapshot)

            elif item.source_module == 'ERESOURCE_FILE':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                snap.pop('children', None)
                snap.pop('files', None)
                snap.pop('created_at', None)
                snap.pop('updated_at', None)
                
                dept_id = snap.pop('department', None)
                if dept_id:
                    dept = EResourceDepartment.objects.filter(id=dept_id).first()
                    if dept:
                        EResourceFile.objects.create(department=dept, **snap)

            elif item.source_module == 'CONTACT_MSG':
                snap = _clean_urls(dict(item.data_snapshot))
                snap.pop('id', None)
                snap.pop('attachments', None)
                ContactMessage.objects.create(**snap)
                
            return True
        except Exception as e:
            print(f"Restore failed in ORM: {e}")
            return False
