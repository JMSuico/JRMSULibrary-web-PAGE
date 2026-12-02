from typing import List, Optional, Any
from django.db.models import Q
from Features.Data.Models.research_reference_model import ResearchReference
from Features.Repositories.Interfaces.i_reference_repository import IResearchReferenceRepository


class ResearchReferenceRepository(IResearchReferenceRepository):
    _DEFERRED_HEAVY_FIELDS = ('extracted_text',)

    def get_all(self):
        return ResearchReference.objects.defer(*self._DEFERRED_HEAVY_FIELDS).order_by('-created_at')

    def get_by_id(self, reference_id):
        try:
            return ResearchReference.objects.defer(*self._DEFERRED_HEAVY_FIELDS).get(id=reference_id)
        except ResearchReference.DoesNotExist:
            return None

    def get_by_id_with_full_text(self, reference_id):
        try:
            return ResearchReference.objects.get(id=reference_id)
        except ResearchReference.DoesNotExist:
            return None

    def get_count(self) -> int:
        return ResearchReference.objects.count()

    def get_recent(self, limit: int = 10):
        return list(ResearchReference.objects.defer(*self._DEFERRED_HEAVY_FIELDS).order_by('-created_at')[:limit])

    def get_oldest(self, limit: int = 10):
        return list(ResearchReference.objects.defer(*self._DEFERRED_HEAVY_FIELDS).order_by('created_at')[:limit])

    def search(self, query=None, category=None, department=None, ordering='-created_at'):
        qs = ResearchReference.objects.defer(*self._DEFERRED_HEAVY_FIELDS)
        if ordering:
            qs = qs.order_by(ordering)
        else:
            qs = qs.order_by('-created_at')

        if category and category != 'All':
            qs = qs.filter(category=category)

        if department and department != 'All':
            qs = qs.filter(department=department)

        if query:
            qs = qs.filter(
                Q(title__icontains=query) |
                Q(author__icontains=query) |
                Q(call_number__icontains=query) |
                Q(acc_no__icontains=query)
            )
        return qs

    def _execute_deferred_token_query(self, q_filter: Q, limit: Optional[int]) -> List[Any]:
        qs = ResearchReference.objects.filter(q_filter).defer(*self._DEFERRED_HEAVY_FIELDS)
        if limit is not None:
            qs = qs[:limit]
        return list(qs)

    def search_multi_token(self, tokens: list, limit: int = 5) -> List[Any]:
        if not tokens:
            return []

        if isinstance(tokens, str):
            tokens = [tokens]

        clean_tokens = [str(token).strip() for token in tokens if token and str(token).strip()]
        if not clean_tokens:
            return []

        # Phase 1: Fast metadata/abstract search first to avoid full-table extracted_text TOAST scans.
        meta_q = Q()
        for token_str in clean_tokens:
            meta_q |= (
                Q(title__icontains=token_str) |
                Q(author__icontains=token_str) |
                Q(department__icontains=token_str) |
                Q(category__icontains=token_str) |
                Q(call_number__icontains=token_str) |
                Q(acc_no__icontains=token_str) |
                Q(abstract__icontains=token_str) |
                Q(methodology__icontains=token_str) |
                Q(findings_conclusion__icontains=token_str)
            )

        meta_results = self._execute_deferred_token_query(meta_q, limit)
        if meta_results:
            return meta_results

        # Phase 2: Fall back to extracted_text only when metadata search finds 0 matches.
        text_q = Q()
        for token_str in clean_tokens:
            text_q |= Q(extracted_text__icontains=token_str)

        return self._execute_deferred_token_query(text_q, limit)

    def create(self, data):
        return ResearchReference.objects.create(**data)

    def bulk_create(self, records_list):
        """
        Bulk insert a list of dicts. Returns (created_count, errors).
        Uses individual saves so that validation errors are captured per-row.
        """
        created = 0
        errors = []
        for idx, record in enumerate(records_list):
            try:
                ResearchReference.objects.create(**record)
                created += 1
            except Exception as e:
                errors.append({'row': idx + 1, 'error': str(e), 'title': record.get('title', '')})
        return created, errors

    def get_by_scopes(self, scopes):
        """
        Fetches all DB records that belong to any of the (category, department) scope tuples.
        Used by Smart Sync to determine the 'current universe' for diffing.
        scopes = list of (category_str, department_str_or_None)
        """
        if not scopes:
            return ResearchReference.objects.none()
        q = Q()
        for category, dept in scopes:
            if dept:
                q |= Q(category=category, department=dept)
            else:
                q |= Q(category=category, department__isnull=True)
        return ResearchReference.objects.filter(q)

    def bulk_update_fields(self, updates):
        """
        Applies field-level patches per record.
        updates = list of dicts, each must contain 'id' plus the fields to update.
        Returns (updated_count, errors).
        """
        updated = 0
        errors = []
        for item in updates:
            ref_id = item.get('id')
            fields = {k: v for k, v in item.items() if k != 'id'}
            try:
                ref = self.get_by_id(ref_id)
                if ref:
                    for field, value in fields.items():
                        setattr(ref, field, value)
                    ref.save()
                    updated += 1
                else:
                    errors.append({'id': ref_id, 'error': 'Record not found'})
            except Exception as e:
                errors.append({'id': ref_id, 'error': str(e)})
        return updated, errors

    def update(self, reference, data):
        for field, value in data.items():
            setattr(reference, field, value)
        reference.save()
        return reference

    def delete(self, reference):
        reference.delete()
