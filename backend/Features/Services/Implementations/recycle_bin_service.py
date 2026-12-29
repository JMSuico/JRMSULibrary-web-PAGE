# [Layer: Services/Implementations] — recycle_bin_service.py
import logging
from typing import List, Optional, Any
from Features.Services.Interfaces import IRecycleBinService
from Features.Repositories.Interfaces import (
    IRecycleBinRepository, 
    INewlyAcquiredBookRepository, 
    ILibraryInteriorImageRepository
)

logger = logging.getLogger(__name__)

class RecycleBinService(IRecycleBinService):
    def __init__(self, 
                 repo: IRecycleBinRepository = None, 
                 book_repo: INewlyAcquiredBookRepository = None,
                 gallery_repo: ILibraryInteriorImageRepository = None,
                 report_repo=None):
        if repo is None:
            from Features.Repositories.Implementations.recycle_bin_repository import RecycleBinRepository
            repo = RecycleBinRepository()
        if book_repo is None:
            from Features.Repositories.Implementations.book_repository import NewlyAcquiredBookRepository
            book_repo = NewlyAcquiredBookRepository()
        if gallery_repo is None:
            from Features.Repositories.Implementations.gallery_repository import LibraryInteriorImageRepository
            gallery_repo = LibraryInteriorImageRepository()
        self._repo = repo
        self._book_repo = book_repo
        self._gallery_repo = gallery_repo
        self._report_repo = report_repo

    def get_all(self) -> List[Any]:
        return self._repo.get_all()

    def get_by_module(self, module: str) -> List[Any]:
        return self._repo.get_by_module(module)

    @staticmethod
    def _clean_snapshot_media(data: dict) -> dict:
        from Features.Helpers.media_cleanup_helper import clean_snapshot_media_dict
        return clean_snapshot_media_dict(data)

    def restore_item(self, id: int) -> bool:
        from django.db import transaction

        try:
            with transaction.atomic():
                get_for_update = getattr(self._repo, 'get_by_id_for_update', None)
                item = get_for_update(id) if callable(get_for_update) else None
                if not item:
                    item = self._repo.get_by_id(id)
                if not item:
                    return False

                if item.source_module == 'BOOKS' and self._book_repo:
                    data = self._clean_snapshot_media(item.data_snapshot)
                    data.pop('date_encoded', None)
                    raw_batch_id = data.pop('batch', None) if 'batch' in data else data.pop('batch_id', None)
                    batch_exists = getattr(self._repo, 'batch_exists', None)
                    if raw_batch_id is not None and (not callable(batch_exists) or batch_exists(raw_batch_id)):
                        data['batch_id'] = raw_batch_id
                    else:
                        data['batch_id'] = None
                    try:
                        self._book_repo.create(data, allow_existing_cover_path=True)
                    except TypeError:
                        self._book_repo.create(data)

                elif item.source_module == 'GALLERY' and self._gallery_repo:
                    gallery_data = self._clean_snapshot_media(item.data_snapshot)
                    gallery_data.pop('created_at', None)
                    self._gallery_repo.create(gallery_data)

                elif item.source_module == 'REPORT' and self._report_repo:
                    data = dict(item.data_snapshot)
                    self._report_repo.create_report_from_snapshot(data)

                else:
                    success = getattr(self._repo, 'restore_entity', lambda x: False)(item)
                    if not success:
                        return False

                self._repo.delete_permanently(id)
                return True
        except Exception:
            logger.exception("Restore failed for RecycleBin item #%s.", id)
            return False

    def delete_permanently(self, id: int) -> bool:
        return self._repo.delete_permanently(id)

    def move_to_bin(self, original_id: int, source_module: str, item_name: str, data_snapshot: dict, user_id: int = None) -> Any:
        return self._repo.create(original_id, source_module, item_name, data_snapshot, user_id)

    def auto_cleanup(self) -> int:
        # Cleanup items older than 30 days
        return self._repo.delete_older_than(30)
