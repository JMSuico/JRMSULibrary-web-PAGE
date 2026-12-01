# [Layer: Repositories/Implementations] — gallery_repository.py
from typing import List, Optional, Any
from django.db import transaction
from Features.Data.Models import LibraryInteriorImage
from Features.Helpers.media_cleanup_helper import delete_stale_media_and_thumbnail
from Features.Repositories.Interfaces import ILibraryInteriorImageRepository

class LibraryInteriorImageRepository(ILibraryInteriorImageRepository):
    def get_all_active(self):
        return list(LibraryInteriorImage.objects.filter(is_active=True).order_by('-created_at'))

    def get_all(self):
        return list(LibraryInteriorImage.objects.all().order_by('-created_at'))
        
    def get_by_id(self, image_id: int):
        return LibraryInteriorImage.objects.filter(id=image_id).first()

    def create(self, data: dict):
        return LibraryInteriorImage.objects.create(**data)

    def update(self, image_id: int, data: dict):
        with transaction.atomic():
            obj = LibraryInteriorImage.objects.select_for_update().filter(id=image_id).first()
            if not obj:
                return None

            old_image_name = obj.image.name if getattr(obj, 'image', None) else ''
            image_replaced = 'image' in data and data['image'] is not None and not isinstance(data['image'], str)

            for key, value in data.items():
                if key == 'image' and isinstance(value, str):
                    continue
                setattr(obj, key, value)
            obj.save()

            if image_replaced and old_image_name:
                new_image_name = obj.image.name if getattr(obj, 'image', None) else ''
                if new_image_name != old_image_name:
                    transaction.on_commit(lambda name=old_image_name: delete_stale_media_and_thumbnail(name))
            return obj

    def delete(self, image_id: int) -> bool:
        obj = self.get_by_id(image_id)
        if obj:
            obj.delete()
            return True
        return False

    def get_physical_setup_zones(self) -> List[Any]:
        return list(LibraryInteriorImage.objects.filter(is_active=True).exclude(title__istartswith='IMG').order_by('title', 'id'))

    def get_interior_photos(self) -> List[Any]:
        return list(LibraryInteriorImage.objects.filter(is_active=True, title__istartswith='IMG').order_by('-created_at'))
