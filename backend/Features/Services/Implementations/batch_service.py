# [Layer: Services/Implementations] — batch_service.py
# Batch business logic implementation

from typing import List, Optional, Any
from django.db import transaction
from django.utils import timezone
from Features.Services.Interfaces.i_batch_service import IBatchService
from Features.Repositories.Implementations.batch_repository import BatchRepository
from Features.Repositories.Implementations.book_repository import NewlyAcquiredBookRepository
from Features.Repositories.Implementations.recycle_bin_repository import RecycleBinRepository
from Features.Data.Enums.batch_status import BatchStatus
from Features.Api.Serializers.cms_serializers import NewlyAcquiredBookSerializer

class BatchService(IBatchService):
    def __init__(self, batch_repo=None, book_repo=None, recycle_repo=None, history_repo=None):
        self.batch_repo = batch_repo or BatchRepository()
        self.book_repo = book_repo or NewlyAcquiredBookRepository()
        self.recycle_repo = recycle_repo or RecycleBinRepository()
        self.history_repo = history_repo

    @transaction.atomic
    def create_batch(self, data: dict, user_id: int) -> Any:
        data_copy = dict(data)
        # 1. Archive previous display batches with row locking so concurrent creates cannot leave two active
        current = self.batch_repo.get_current_display_batch()
        if hasattr(self.batch_repo, 'clear_display_batch_flags'):
            self.batch_repo.clear_display_batch_flags()
        if current:
            self.batch_repo.update_batch(current.id, {'status': BatchStatus.ARCHIVED, 'is_display_batch': False})
            self.batch_repo.record_history(current.id, "Archived Automatically", "Replaced by new batch", user_id)

        # 2. Create the new batch and set it as display batch
        data_copy['status'] = BatchStatus.OPEN
        data_copy['is_display_batch'] = True
        data_copy['created_by_id'] = user_id
        new_batch = self.batch_repo.create_batch(data_copy)
        self.batch_repo.record_history(new_batch.id, "Created", "New batch created and set as active display", user_id)
        
        return new_batch

    @staticmethod
    def _prepare_cover_files(files: dict) -> dict:
        from Features.Helpers.malware_scanner_helper import MalwareScannerHelper
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper

        files_copy = {k: files[k] for k in files} if files else {}
        if 'cover_image' in files_copy and files_copy['cover_image']:
            MalwareScannerHelper.verify_image_safety(files_copy['cover_image'])
            files_copy['cover_image'] = ImageOptimizerHelper.optimize_uploaded_image(
                files_copy['cover_image']
            )
        return files_copy

    @staticmethod
    def _ensure_book_thumbnail_safely(book: Any) -> None:
        """Generate thumbnail after DB transaction commit so Pillow CPU never holds DB row locks."""
        if not book or not getattr(book, 'cover_image', None):
            return
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper
        try:
            ImageOptimizerHelper.ensure_thumbnail_for_field(book.cover_image)
        except Exception:
            # Non-fatal: full WebP cover is already committed and readable
            pass

    def add_book_to_batch(self, batch_id: int, data: dict, files: dict, user_id: int) -> Any:
        batch = self.batch_repo.get_batch_by_id(batch_id)
        if not batch:
            raise ValueError("Batch not found")
        if batch.status != BatchStatus.OPEN:
            raise ValueError("Cannot add books to a closed or archived batch")

        # Validate & optimize cover image BEFORE opening any database transaction lock
        files_copy = self._prepare_cover_files(files)
        data_copy = dict(data)
        data_copy['batch_id'] = batch_id

        with transaction.atomic():
            book = self.book_repo.create(data_copy, files_copy)
            self.batch_repo.record_history(batch_id, "Book Added", f"Added book: {book.title}", user_id)

        self._ensure_book_thumbnail_safely(book)
        return book

    def update_book_in_batch(self, batch_id: int, book_id: int, data: dict, files: dict, user_id: int) -> Optional[Any]:
        batch = self.batch_repo.get_batch_by_id(batch_id)
        if not batch:
            raise ValueError("Batch not found")
        # Allow editing books in any batch status — admins must be able to
        # correct data errors in imported/migrated books even in closed batches.

        existing = self.book_repo.get_by_id(book_id)
        if not existing or str(existing.batch_id) != str(batch_id):
            return None

        # Validate & optimize cover image OUTSIDE @transaction.atomic so concurrent admin edits
        # do not hold open PostgreSQL locks while Pillow resizes/encodes images.
        files_copy = self._prepare_cover_files(files)
        data_copy = {k: v for k, v in data.items() if k != 'cover_image'}

        with transaction.atomic():
            updated_book = self.book_repo.update(book_id, data_copy, files_copy)
            if not updated_book:
                return None
            self.batch_repo.record_history(
                batch_id,
                "Book Updated",
                f"Updated book: {updated_book.title}",
                user_id,
            )

        if 'cover_image' in files_copy:
            self._ensure_book_thumbnail_safely(updated_book)
        return updated_book

    @transaction.atomic
    def remove_book_from_batch(self, batch_id: int, book_id: int, user_id: int) -> bool:
        batch = self.batch_repo.get_batch_by_id(batch_id)
        if not batch:
            raise ValueError("Batch not found")
        book = self.book_repo.get_by_id(book_id)
        if not book or str(book.batch_id) != str(batch_id):
            return False
        title = book.title
        
        # Soft delete: move to recycle bin
        snapshot = NewlyAcquiredBookSerializer(book).data
        self.recycle_repo.create(
            original_id=book_id,
            source_module='BOOKS',
            item_name=title,
            data_snapshot=snapshot,
            user_id=user_id
        )

        deleted = self.book_repo.delete(book_id)
        if deleted:
            self.batch_repo.record_history(batch_id, "Book Removed", f"Removed book: {title}", user_id)
        return deleted

    def continue_batch(self, batch_id: int) -> Optional[Any]:
        # Mostly a read operation on frontend, returning the batch if it's OPEN
        batch = self.batch_repo.get_batch_by_id(batch_id)
        if batch and batch.status == BatchStatus.OPEN:
            return batch
        raise ValueError("Cannot continue batch. It is not open.")

    @transaction.atomic
    def close_batch(self, batch_id: int, user_id: int) -> Optional[Any]:
        batch = self.batch_repo.update_batch(batch_id, {
            'status': BatchStatus.CLOSED,
            'closed_at': timezone.now(),
            'is_display_batch': False
        })
        if batch:
            self.batch_repo.record_history(batch_id, "Closed", "Batch closed for further additions and removed from display", user_id)
        return batch

    @transaction.atomic
    def archive_batch(self, batch_id: int, user_id: int) -> Optional[Any]:
        batch = self.batch_repo.update_batch(batch_id, {
            'status': BatchStatus.ARCHIVED,
            'is_display_batch': False
        })
        if batch:
            self.batch_repo.record_history(batch_id, "Archived", "Batch archived manually", user_id)
        return batch

    @transaction.atomic
    def activate_batch(self, batch_id: int, user_id: int) -> Optional[Any]:
        # Archive current
        current = self.batch_repo.get_current_display_batch()
        if current and current.id != batch_id:
            self.batch_repo.update_batch(current.id, {'status': BatchStatus.ARCHIVED, 'is_display_batch': False})
            self.batch_repo.record_history(current.id, "Archived", "Replaced by manual activation of another batch", user_id)
            
        # Activate target
        batch = self.batch_repo.update_batch(batch_id, {
            'is_display_batch': True
        })
        if batch:
            self.batch_repo.record_history(batch_id, "Activated", "Set as current display batch", user_id)
        return batch

    @transaction.atomic
    def reopen_batch(self, batch_id: int, user_id: int) -> Optional[Any]:
        batch = self.batch_repo.update_batch(batch_id, {
            'status': BatchStatus.OPEN,
            'closed_at': None
        })
        if batch:
            self.batch_repo.record_history(batch_id, "Reopened", "Batch reopened for additions", user_id)
        return batch

    @transaction.atomic
    def touch_batch(self, batch_id: int) -> Optional[Any]:
        # Simple save to trigger auto_now on last_interacted_at
        batch = self.batch_repo.get_batch_by_id(batch_id)
        if batch:
            batch.save(update_fields=['last_interacted_at'])
            return batch
        return None

    def get_current_display_batch(self) -> Optional[Any]:
        return self.batch_repo.get_current_display_batch()

    def get_all_batches(self) -> List[Any]:
        return self.batch_repo.get_all_batches()

    def get_batch_history(self, batch_id: int) -> List[Any]:
        return self.batch_repo.get_batch_history(batch_id)

    @transaction.atomic
    def update_batch(self, batch_id: int, data: dict, user_id: int) -> Optional[Any]:
        # Intercept status changes to enforce business logic
        if 'status' in data:
            if data['status'] == BatchStatus.CLOSED or data['status'] == BatchStatus.ARCHIVED:
                data['is_display_batch'] = False
                if data['status'] == BatchStatus.CLOSED:
                    data['closed_at'] = timezone.now()
            elif data['status'] == BatchStatus.OPEN:
                # If reopening, make it the active display batch
                data['is_display_batch'] = True
                data['closed_at'] = None
                
                # Archive the current active batch if it's different
                current = self.batch_repo.get_current_display_batch()
                if current and current.id != batch_id:
                    self.batch_repo.update_batch(current.id, {'status': BatchStatus.ARCHIVED, 'is_display_batch': False})
                    self.batch_repo.record_history(current.id, "Archived Automatically", "Replaced by reopened batch", user_id)
        
        batch = self.batch_repo.update_batch(batch_id, data)
        if batch:
            self.batch_repo.record_history(batch_id, "Updated", "Batch metadata updated", user_id)
        return batch

    def get_batch_by_id(self, batch_id: int) -> Optional[Any]:
        return self.batch_repo.get_batch_by_id(batch_id)

    @transaction.atomic
    def delete_batch(self, batch_id: int, user_id: int = None) -> bool:
        batch = self.batch_repo.get_batch_by_id(batch_id)
        if not batch:
            return False

        books_snapshot = []
        for book in batch.books.all():
            books_snapshot.append({
                'title': book.title,
                'author': book.author,
                'accession_number': book.accession_number,
                'category': book.category,
                'cover_image': book.cover_image.name if book.cover_image else None,
                'date_encoded': book.date_encoded.isoformat() if book.date_encoded else None,
            })

        snapshot = {
            'id': batch.id,
            'name': batch.name,
            'description': batch.description,
            'status': batch.status,
            'is_display_batch': batch.is_display_batch,
            'opened_at': batch.opened_at.isoformat() if batch.opened_at else None,
            'closed_at': batch.closed_at.isoformat() if batch.closed_at else None,
            'remarks': batch.remarks,
            'books': books_snapshot,
        }

        self.recycle_repo.create(
            original_id=batch.id,
            source_module='BATCH',
            item_name=batch.name,
            data_snapshot=snapshot,
            user_id=user_id,
        )

        batch.delete()
        return True

    def delete(self, batch_id: int, user_id: Optional[int] = None) -> bool:
        return self.delete_batch(batch_id, user_id=user_id)
