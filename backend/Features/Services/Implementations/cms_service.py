# [Layer: Services/Implementations] — cms_service.py
from typing import List, Optional, Any
from Features.Services.Interfaces import (
    IPageContentService, IPageImageService, IManagedLinkService, IManagedFileService
)
from Features.Repositories.Interfaces import (
    IPageContentRepository, IPageImageRepository, IManagedLinkRepository, IManagedFileRepository
)
from Features.Repositories.Implementations.recycle_bin_repository import RecycleBinRepository
from Features.Api.Serializers.cms_serializers import ManagedLinkSerializer, ManagedFileSerializer
from Features.Helpers.malware_scanner_helper import MalwareScannerHelper
from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper
from rest_framework.exceptions import ValidationError

class PageContentService(IPageContentService):
    def __init__(self, repo: IPageContentRepository = None):
        if repo is None:
            from Features.Repositories.Implementations.cms_repository import PageContentRepository
            repo = PageContentRepository()
        self._repo = repo

    def get_all_content(self) -> List[Any]:
        return self._repo.get_all()

    def get_content_by_slug(self, slug: str) -> Optional[Any]:
        return self._repo.get_by_slug(slug)

    def update_content(self, slug: str, data: dict) -> Optional[Any]:
        return self._repo.update(slug, data)

    def seed_defaults(self, defaults: list) -> int:
        return self._repo.seed_defaults(defaults)

class PageImageService(IPageImageService):
    def __init__(self, repo: IPageImageRepository = None):
        if repo is None:
            from Features.Repositories.Implementations.cms_repository import PageImageRepository
            repo = PageImageRepository()
        self._repo = repo

    def get_all_images(self) -> List[Any]:
        return self._repo.get_all_active()

class ManagedLinkService(IManagedLinkService):
    def __init__(self, repo: IManagedLinkRepository = None):
        if repo is None:
            from Features.Repositories.Implementations.cms_repository import ManagedLinkRepository
            repo = ManagedLinkRepository()
        self._repo = repo
        self._recycle_repo = RecycleBinRepository()

    def get_all_links(self) -> List[Any]:
        return self._repo.get_all_active()

    def get_all(self):
        return self._repo.get_all()
        
    def get_by_id(self, id: int):
        return self._repo.get_by_id(id)

    def create(self, data: dict):
        return self._repo.create(data)

    def create_with_auto_order(self, data: dict):
        if 'order' not in data or data.get('order') is None:
            max_order = self._repo.get_max_order()
            data['order'] = max_order + 1
        return self._repo.create(data)

    def import_defaults(self, links: list) -> int:
        return self._repo.import_defaults(links)

    def update(self, id: int, data: dict):
        return self._repo.update(id, data)

    def delete(self, id: int, user_id: int = None) -> bool:
        item = self._repo.get_by_id(id)
        if item:
            snapshot = ManagedLinkSerializer(item).data
            self._recycle_repo.create(
                original_id=id,
                source_module='CMS_LINK',
                item_name=item.name or f"Link {id}",
                data_snapshot=snapshot,
                user_id=user_id
            )
        return self._repo.delete(id)


class ManagedFileService(IManagedFileService):
    def __init__(self, repo: IManagedFileRepository = None):
        if repo is None:
            from Features.Repositories.Implementations.cms_repository import ManagedFileRepository
            repo = ManagedFileRepository()
        self._repo = repo
        self._recycle_repo = RecycleBinRepository()

    def get_all_files(self) -> List[Any]:
        return self._repo.get_all_active()

    def get_all(self):
        return self._repo.get_all()
        
    def get_by_id(self, id: int):
        return self._repo.get_by_id(id)

    def create(self, data: dict, uploaded_file=None):
        from django.db import transaction
        from Features.Helpers.idempotency_helper import IdempotencyHelper

        category = data.get('category')
        if uploaded_file:
            ext = uploaded_file.name.split('.')[-1].lower()
            allowed_extensions = {'pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg', 'webp', 'txt', 'csv', 'xlsx', 'xls', 'ppt', 'pptx', 'pub', 'zip'}
            if category == 'Manual':
                allowed_extensions = {'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'pub'}
            elif category in ['OrgStructure', 'Excellence']:
                allowed_extensions = {'png', 'jpg', 'jpeg', 'webp', 'svg'}

            if ext not in allowed_extensions:
                raise ValidationError({'error': f'Invalid file type for category {category}. Allowed: {", ".join(sorted(allowed_extensions))}'})

            if category in ['OrgStructure', 'Excellence'] and ext != 'svg':
                MalwareScannerHelper.verify_image_safety(uploaded_file)
                uploaded_file = ImageOptimizerHelper.optimize_uploaded_image(uploaded_file)
            elif ext == 'svg':
                uploaded_file.seek(0)
                raw_svg = uploaded_file.read(524288)
                uploaded_file.seek(0)
                lowered = raw_svg.decode('utf-8', errors='ignore').lower()
                if '<svg' not in lowered or '<script' in lowered or 'javascript:' in lowered:
                    raise ValidationError({'error': 'Invalid or unsafe SVG image payload.'})
                IdempotencyHelper.ensure_unique_upload_name(uploaded_file)
            else:
                MalwareScannerHelper.verify_file_safety(uploaded_file)
                IdempotencyHelper.ensure_unique_upload_name(uploaded_file)
            data['file'] = uploaded_file

        if 'is_active' in data:
            val = data['is_active']
            if isinstance(val, str):
                data['is_active'] = val.lower() in ('true', '1', 'on', 'yes')
        else:
            data['is_active'] = False

        with transaction.atomic():
            if category in ['Manual', 'OrgStructure', 'Excellence']:
                all_files = self._repo.get_all()
                for f in all_files:
                    if getattr(f, 'category', '') == category:
                        self.delete(f.id)

            item = self._repo.create(data)

        if category in ['OrgStructure', 'Excellence'] and item and getattr(item, 'file', None):
            ImageOptimizerHelper.ensure_thumbnail_for_field(item.file)
        return item

    def delete(self, id: int, user_id: int = None) -> bool:
        item = self._repo.get_by_id(id)
        if item:
            snapshot = ManagedFileSerializer(item).data
            self._recycle_repo.create(
                original_id=id,
                source_module='CMS_FILE',
                item_name=item.name or f"File {id}",
                data_snapshot=snapshot,
                user_id=user_id
            )
        return self._repo.delete(id)



