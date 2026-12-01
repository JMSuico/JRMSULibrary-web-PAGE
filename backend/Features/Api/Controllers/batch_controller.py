# [Layer: Api/Controllers] — batch_controller.py
# Endpoints for Batch management

from collections.abc import Mapping
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated, AllowAny
from Features.Services.Implementations.batch_service import BatchService
from Features.Services.Implementations.book_category_service import BookCategoryService
from Features.Helpers.idempotency_helper import IdempotencyHelper
from Features.Helpers.throttles import AdminUploadRateThrottle
from Features.Api.Serializers.batch_serializer import (
    AcquisitionBatchSerializer,
    AcquisitionBatchDetailSerializer,
    BatchHistorySerializer,
    BatchBookSerializer,
    BookCategorySerializer
)

class AcquisitionBatchViewSet(viewsets.ViewSet):
    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.service = BatchService()
        self.category_service = BookCategoryService()

    def get_permissions(self):
        if self.action == 'current':
            return [AllowAny()]
        return [IsAuthenticated()]

    def get_throttles(self):
        if self.action in ['books', 'book_detail', 'create', 'partial_update', 'close', 'archive', 'activate', 'reopen']:
            return [AdminUploadRateThrottle()]
        return super().get_throttles()

    def list(self, request):
        batches = self.service.get_all_batches()
        serializer = AcquisitionBatchSerializer(batches, many=True)
        return Response(serializer.data)

    def retrieve(self, request, pk=None):
        batch = self.service.get_batch_by_id(pk)
        if not batch:
            return Response({"error": "Batch not found"}, status=status.HTTP_404_NOT_FOUND)
        serializer = AcquisitionBatchDetailSerializer(batch, context={'request': request})
        return Response(serializer.data)

    def create(self, request):
        def _run():
            try:
                batch = self.service.create_batch(request.data, request.user.id)
                serializer = AcquisitionBatchSerializer(batch)
                return serializer.data, status.HTTP_201_CREATED
            except Exception as e:
                return {"error": str(e)}, status.HTTP_400_BAD_REQUEST

        return IdempotencyHelper.execute(request, "batches.create", _run)

    def partial_update(self, request, pk=None):
        def _run():
            try:
                batch = self.service.update_batch(pk, request.data, request.user.id)
                if not batch:
                    return {"error": "Batch not found"}, status.HTTP_404_NOT_FOUND
                serializer = AcquisitionBatchSerializer(batch)
                return serializer.data, status.HTTP_200_OK
            except Exception as e:
                return {"error": str(e)}, status.HTTP_400_BAD_REQUEST

        return IdempotencyHelper.execute(request, f"batches.update.{pk}", _run)

    @action(detail=True, methods=['post'])
    def close(self, request, pk=None):
        try:
            batch = self.service.close_batch(pk, request.user.id)
            if not batch:
                return Response({"error": "Batch not found"}, status=status.HTTP_404_NOT_FOUND)
            return Response({"status": "Batch closed"})
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def archive(self, request, pk=None):
        try:
            batch = self.service.archive_batch(pk, request.user.id)
            if not batch:
                return Response({"error": "Batch not found"}, status=status.HTTP_404_NOT_FOUND)
            return Response({"status": "Batch archived"})
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def activate(self, request, pk=None):
        try:
            batch = self.service.activate_batch(pk, request.user.id)
            if not batch:
                return Response({"error": "Batch not found"}, status=status.HTTP_404_NOT_FOUND)
            return Response({"status": "Batch activated as display"})
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def reopen(self, request, pk=None):
        try:
            batch = self.service.reopen_batch(pk, request.user.id)
            if not batch:
                return Response({"error": "Batch not found"}, status=status.HTTP_404_NOT_FOUND)
            return Response({"status": "Batch reopened"})
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['post'])
    def touch(self, request, pk=None):
        try:
            batch = self.service.touch_batch(pk)
            if not batch:
                return Response({"error": "Batch not found"}, status=status.HTTP_404_NOT_FOUND)
            return Response({"status": "Batch touched"})
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['get'])
    def current(self, request):
        batch = self.service.get_current_display_batch()
        if not batch:
            return Response({"message": "No newly acquired books available."})
        serializer = AcquisitionBatchDetailSerializer(batch, context={'request': request})
        return Response(serializer.data)

    @action(detail=True, methods=['post'])
    def books(self, request, pk=None):
        """Add a book to a batch. Supports multipart/form-data for cover_image uploads."""
        def _run():
            try:
                data = request.data.dict() if hasattr(request.data, 'dict') else dict(request.data)
                data.pop('cover_image', None)
                files = request.FILES
                book = self.service.add_book_to_batch(pk, data, files, request.user.id)
                serializer = BatchBookSerializer(book, context={'request': request})
                return serializer.data, status.HTTP_201_CREATED
            except Exception as e:
                return {"error": str(e)}, status.HTTP_400_BAD_REQUEST

        return IdempotencyHelper.execute(request, f"batches.{pk}.books.create", _run)

    @action(detail=True, methods=['delete', 'patch'], url_path='books/(?P<book_id>[^/.]+)')
    def book_detail(self, request, pk=None, book_id=None):
        """Update or remove a book from a batch."""
        if request.method == 'DELETE':
            try:
                deleted = self.service.remove_book_from_batch(pk, book_id, request.user.id)
                if not deleted:
                    return Response({"error": "Book not found in this batch"}, status=status.HTTP_404_NOT_FOUND)
                return Response(status=status.HTTP_204_NO_CONTENT)
            except Exception as e:
                return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)
        elif request.method == 'PATCH':
            def _run():
                try:
                    data = request.data.dict() if hasattr(request.data, 'dict') else dict(request.data)
                    data.pop('cover_image', None)
                    files = request.FILES
                    book = self.service.update_book_in_batch(pk, book_id, data, files, request.user.id)
                    if not book:
                        return {"error": "Book not found in this batch"}, status.HTTP_404_NOT_FOUND
                    serializer = BatchBookSerializer(book, context={'request': request})
                    return serializer.data, status.HTTP_200_OK
                except Exception as e:
                    return {"error": str(e)}, status.HTTP_400_BAD_REQUEST

            return IdempotencyHelper.execute(request, f"batches.{pk}.books.update.{book_id}", _run)

    @action(detail=True, methods=['get'])
    def history(self, request, pk=None):
        history = self.service.get_batch_history(pk)
        serializer = BatchHistorySerializer(history, many=True)
        return Response(serializer.data)

    def destroy(self, request, pk=None):
        try:
            user_id = request.user.id if request.user.is_authenticated else None
            if self.service.delete_batch(pk, user_id):
                return Response(status=status.HTTP_204_NO_CONTENT)
            return Response({'error': 'Batch not found'}, status=status.HTTP_404_NOT_FOUND)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @staticmethod
    def _extract_category_name(data: object) -> object:
        """Safely read category name from dict-like payloads; non-mappings yield None for 400 validation."""
        return data.get('name') if isinstance(data, Mapping) else None

    @action(detail=False, methods=['get', 'post'], url_path='categories')
    def categories(self, request):
        """List all book categories or create a new book category."""
        if request.method == 'GET':
            items = self.category_service.get_all_categories()
            serializer = BookCategorySerializer(items, many=True)
            return Response(serializer.data, status=status.HTTP_200_OK)

        try:
            category = self.category_service.create_category(self._extract_category_name(request.data))
            serializer = BookCategorySerializer(category)
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        except ValueError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['patch', 'delete'], url_path='categories/(?P<category_id>[0-9]+)')
    def category_detail(self, request, category_id=None):
        """Rename or permanently delete a book category."""
        cat_id = int(category_id)
        if request.method == 'PATCH':
            try:
                updated = self.category_service.rename_category(cat_id, self._extract_category_name(request.data))
                if updated is None:
                    return Response({"error": "Category not found"}, status=status.HTTP_404_NOT_FOUND)
                serializer = BookCategorySerializer(updated)
                return Response(serializer.data, status=status.HTTP_200_OK)
            except ValueError as exc:
                return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        deleted = self.category_service.delete_category_permanently(cat_id)
        if not deleted:
            return Response({"error": "Category not found"}, status=status.HTTP_404_NOT_FOUND)
        return Response(status=status.HTTP_204_NO_CONTENT)
