# [Layer: Api/Controllers] — settings_controller.py
# GET/PUT /api/settings — manages global site configuration.

from rest_framework import viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.response import Response
from Features.Api.Serializers.settings_serializer import SiteSettingsSerializer
from Features.Services.Implementations.settings_service import SettingsService



class SettingsViewSet(viewsets.ViewSet):
    # Only authenticated admins can modify settings, anyone can read them
    permission_classes = [permissions.IsAuthenticatedOrReadOnly]

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.service = SettingsService()

    def list(self, request):
        """Get the global site settings."""
        settings = self.service.get_settings()
        serializer = SiteSettingsSerializer(settings)
        return Response(serializer.data)

    def create(self, request):
        """Update the global site settings with image safety, WebP optimization, and atomic row lock."""
        from django.db import transaction
        from rest_framework.exceptions import ValidationError
        from Features.Data.Models.site_settings_model import SiteSettings
        from Features.Helpers.idempotency_helper import IdempotencyHelper
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper
        from Features.Helpers.malware_scanner_helper import MalwareScannerHelper
        from Features.Helpers.media_cleanup_helper import delete_stale_media_and_thumbnail

        def _run():
            mutable_data = request.data.copy() if hasattr(request.data, 'copy') else dict(request.data)
            bg_file = request.FILES.get('background_image')
            if bg_file:
                try:
                    MalwareScannerHelper.verify_image_safety(bg_file)
                    mutable_data['background_image'] = ImageOptimizerHelper.optimize_uploaded_image(bg_file)
                except ValidationError as exc:
                    return exc.detail, status.HTTP_400_BAD_REQUEST

            existing_settings = self.service.get_settings()
            with transaction.atomic():
                locked_settings = SiteSettings.objects.select_for_update().filter(id=existing_settings.id).first() or existing_settings
                old_bg = locked_settings.background_image.name if getattr(locked_settings, 'background_image', None) else ''
                serializer = SiteSettingsSerializer(
                    locked_settings,
                    data=mutable_data,
                    partial=True
                )
                if serializer.is_valid():
                    updated_settings = serializer.save()
                    if bg_file and old_bg:
                        new_bg = updated_settings.background_image.name if getattr(updated_settings, 'background_image', None) else ''
                        if new_bg != old_bg:
                            transaction.on_commit(lambda name=old_bg: delete_stale_media_and_thumbnail(name))
                    return SiteSettingsSerializer(updated_settings).data, status.HTTP_200_OK
                return serializer.errors, status.HTTP_400_BAD_REQUEST

        return IdempotencyHelper.execute(request, "settings.update", _run)


    @action(detail=False, methods=['get'], permission_classes=[permissions.AllowAny])
    def last_update(self, request):
        """Returns the timestamp of the last global update (useful for frontend auto-refresh)."""
        settings = self.service.get_settings()
        return Response({
            'last_updated': settings.updated_at,
        })
