from typing import Optional

from Features.Repositories.Implementations.reference_repository import ResearchReferenceRepository
from Features.Api.Serializers.reference_serializer import ResearchReferenceSerializer
from Features.Services.Interfaces.i_reference_service import IResearchReferenceService


class ResearchReferenceService(IResearchReferenceService):
    def __init__(self):
        self.repo = ResearchReferenceRepository()

    def get_all_references(self, request=None, query=None, category=None, department=None, ordering='-created_at'):
        qs = self.repo.search(query=query, category=category, department=department, ordering=ordering)
        return ResearchReferenceSerializer(qs, many=True, context={'request': request}).data

    def get_reference_by_id(self, reference_id, request=None):
        ref = self.repo.get_by_id(reference_id)
        if ref:
            return ResearchReferenceSerializer(ref, context={'request': request}).data
        return None

    def get_reference_model_by_id(self, reference_id):
        return self.repo.get_by_id(reference_id)

    def create_reference(self, data, request=None):
        from Features.Helpers.malware_scanner_helper import MalwareScannerHelper
        if 'access_file' in data and data['access_file']:
            MalwareScannerHelper.verify_document_safety(data['access_file'])
            
        serializer = ResearchReferenceSerializer(data=data, context={'request': request})
        if serializer.is_valid():
            ref = self.repo.create(serializer.validated_data)
            if getattr(ref, 'access_type', None) == 'file' and getattr(ref, 'access_file', None):
                try:
                    # Run OCR extraction asynchronously via background worker so large uploads do not 504 at Nginx.
                    from Features.signals import trigger_background_file_extraction
                    trigger_background_file_extraction("ResearchReference", ref.pk)
                    from django.core.cache import cache
                    cache.delete("rizal_institution_context")
                except Exception:
                    pass
            return True, ResearchReferenceSerializer(ref, context={'request': request}).data
        return False, serializer.errors

    def update_reference(self, reference_id, data, request=None):
        from django.db import transaction
        from Features.Helpers.idempotency_helper import IdempotencyHelper
        from Features.Helpers.malware_scanner_helper import MalwareScannerHelper
        from Features.Helpers.media_cleanup_helper import delete_stale_media_and_thumbnail

        ref = self.repo.get_by_id(reference_id)
        if not ref:
            return False, "Reference not found"

        new_file = data.get('access_file')
        if new_file and not isinstance(new_file, str):
            MalwareScannerHelper.verify_document_safety(new_file)
            IdempotencyHelper.ensure_unique_upload_name(new_file)

        serializer = ResearchReferenceSerializer(ref, data=data, partial=True, context={'request': request})
        if not serializer.is_valid():
            return False, serializer.errors

        old_file_name = ref.access_file.name if getattr(ref, 'access_file', None) else ''
        file_replaced = 'access_file' in serializer.validated_data and (
            serializer.validated_data['access_file'] is None
            or serializer.validated_data['access_file'] != ref.access_file
        )

        with transaction.atomic():
            updated_ref = self.repo.update(ref, serializer.validated_data)
            if file_replaced and old_file_name:
                new_file_name = updated_ref.access_file.name if getattr(updated_ref, 'access_file', None) else ''
                if new_file_name != old_file_name:
                    transaction.on_commit(lambda name=old_file_name: delete_stale_media_and_thumbnail(name))

        if getattr(updated_ref, 'access_type', None) == 'file' and getattr(updated_ref, 'access_file', None):
            try:
                from Features.signals import trigger_background_file_extraction
                trigger_background_file_extraction("ResearchReference", updated_ref.pk)
                from django.core.cache import cache
                cache.delete("rizal_institution_context")
            except Exception:
                pass
        return True, ResearchReferenceSerializer(updated_ref, context={'request': request}).data

    def delete(self, pk: int, user_id: Optional[int] = None) -> bool:
        ref = self.repo.get_by_id(pk)
        if not ref:
            return False

        snapshot = ResearchReferenceSerializer(ref).data
        from Features.Repositories.Implementations.recycle_bin_repository import RecycleBinRepository

        RecycleBinRepository().create(
            original_id=ref.id,
            source_module='RESEARCH_REF',
            item_name=str(ref.title or f"Reference {pk}")[:300],
            data_snapshot=snapshot,
            user_id=user_id,
        )
        self.repo.delete(ref)
        return True

    def delete_reference(self, pk, request=None):
        ref = self.repo.get_by_id(pk)
        if not ref:
            return False, "Reference not found"
        
        # Serialize for recycle bin
        snapshot = ResearchReferenceSerializer(ref, context={'request': request}).data
        from Features.Data.Models.recycle_bin_model import RecycleBin
        
        RecycleBin.objects.create(
            original_id=ref.id,
            source_module='RESEARCH_REF',
            item_name=str(ref.title or f"Reference {ref.id}")[:300],
            data_snapshot=snapshot,
            deleted_by=request.user.id if request and request.user.is_authenticated else None
        )
        
        self.repo.delete(ref)
        return True, "Reference deleted and moved to recycle bin"

    def bulk_delete_references(self, ids, user_id=None):
        """
        Deletes multiple references and moves them to the recycle bin atomically.
        """
        from django.db import transaction
        from Features.Data.Models.recycle_bin_model import RecycleBin
        
        deleted_count = 0
        with transaction.atomic():
            for pk in ids:
                ref = self.repo.get_by_id(pk)
                if ref:
                    # Not passing request avoids absolute URL generation which is better for recycle bin backups
                    snapshot = ResearchReferenceSerializer(ref).data
                    RecycleBin.objects.create(
                        original_id=ref.id,
                        source_module='RESEARCH_REF',
                        item_name=str(ref.title or f"Reference {ref.id}")[:300],
                        data_snapshot=snapshot,
                        deleted_by=user_id
                    )
                    self.repo.delete(ref)
                    deleted_count += 1
        
        return True, f"{deleted_count} references deleted"

    def _fingerprint(self, record):
        return (
            (record.get('title') or '').strip().lower(),
            (record.get('author') or '').strip().lower(),
            (record.get('category') or '').strip().lower(),
            (record.get('department') or '').strip().lower(),
        )

    def compute_sync_diff(self, incoming_records):
        """
        Compares incoming_records against DB.
        Returns { to_create, to_update, to_delete, unchanged_count }.
        """
        # Determine scopes from incoming records
        scopes = set()
        for rec in incoming_records:
            category = (rec.get('category') or '').strip()
            dept = (rec.get('department') or '').strip()
            dept = dept if dept else None
            if category:
                scopes.add((category, dept))
        
        # Fetch current universe from DB
        db_records = self.repo.get_by_scopes(scopes)
        db_map = {}
        for db_rec in db_records:
            fp = self._fingerprint({
                'title': db_rec.title,
                'author': db_rec.author,
                'category': db_rec.category,
                'department': db_rec.department
            })
            db_map[fp] = db_rec
        
        to_create = []
        to_update = []
        unchanged = 0
        incoming_fps = set()

        # Compare incoming vs DB
        for rec in incoming_records:
            fp = self._fingerprint(rec)
            incoming_fps.add(fp)

            if fp in db_map:
                db_rec = db_map[fp]
                changes = {}
                # Check for changes in specific fields
                fields_to_check = ['acc_no', 'call_number', 'copyright', 'remarks', 'inventory_year', 'no']
                for f in fields_to_check:
                    # Treat empty strings and None as equivalent for comparison if applicable, but since serializer cleans it up, we compare direct values
                    new_val = rec.get(f)
                    old_val = getattr(db_rec, f)
                    
                    # Normalise Nones and empty strings for loose equality
                    n_new = str(new_val).strip() if new_val is not None else ""
                    n_old = str(old_val).strip() if old_val is not None else ""
                    
                    if n_new != n_old:
                        changes[f] = [old_val, new_val]

                if changes:
                    rec_with_id = {**rec, 'id': db_rec.id, 'changes': changes}
                    to_update.append(rec_with_id)
                else:
                    unchanged += 1
            else:
                to_create.append(rec)

        # Find deleted (in DB but not in incoming_fps)
        to_delete = []
        for fp, db_rec in db_map.items():
            if fp not in incoming_fps:
                to_delete.append({
                    'id': db_rec.id,
                    'title': db_rec.title,
                    'author': db_rec.author,
                    'department': db_rec.department
                })

        return {
            'to_create': to_create,
            'to_update': to_update,
            'to_delete': to_delete,
            'unchanged': unchanged
        }

    def commit_sync(self, to_create, to_update, to_delete_ids, apply_deletions, user_id=None):
        """
        Atomically applies the diff.
        """
        from django.db import transaction
        created_count = 0
        updated_count = 0
        deleted_count = 0
        errors = []

        with transaction.atomic():
            # 1. Create
            if to_create:
                c, errs = self.repo.bulk_create(to_create)
                created_count += c
                errors.extend(errs)

            # 2. Update
            if to_update:
                update_payloads = []
                for rec in to_update:
                    # Extract only the fields to update, plus ID
                    update_payload = {'id': rec['id']}
                    for f in rec.get('changes', {}).keys():
                        update_payload[f] = rec.get(f)
                    update_payloads.append(update_payload)
                
                u, u_errs = self.repo.bulk_update_fields(update_payloads)
                updated_count += u
                errors.extend(u_errs)

            # 3. Delete
            if apply_deletions and to_delete_ids:
                for d_id in to_delete_ids:
                    ref = self.repo.get_by_id(d_id)
                    if ref:
                        # Serialize for recycle bin
                        snapshot = ResearchReferenceSerializer(ref, context=None).data
                        from Features.Data.Models.recycle_bin_model import RecycleBin
                        RecycleBin.objects.create(
                            original_id=ref.id,
                            source_module='RESEARCH_REF',
                            item_name=str(ref.title or f"Reference {ref.id}")[:300],
                            data_snapshot=snapshot,
                            deleted_by=user_id
                        )
                        self.repo.delete(ref)
                        deleted_count += 1
                    else:
                        errors.append({'id': d_id, 'error': 'Failed to delete, not found.'})

        return {
            'created': created_count,
            'updated': updated_count,
            'deleted': deleted_count,
            'errors': errors
        }
