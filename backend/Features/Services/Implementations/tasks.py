from celery import shared_task
from Features.Services.Implementations.reference_service import ResearchReferenceService
from Features.Services.Implementations.contact_service import ContactService
from Features.Services.Implementations.report_service import ReportService
from django.contrib.auth import get_user_model

@shared_task
def process_sync_chunk_task(to_create, to_update, to_delete_ids, apply_deletions, user_id=None):
    service = ResearchReferenceService()
    # Execute the sync commit logic asynchronously
    service.commit_sync(to_create, to_update, to_delete_ids, apply_deletions, user_id=user_id)
    return "Sync chunk processed successfully"

@shared_task
def process_bulk_reply_task(message_ids, reply_body):
    service = ContactService()
    results = []
    for msg_id in message_ids:
        try:
            res = service.reply_to_message(int(msg_id), reply_body)
            results.append({'id': msg_id, 'success': res.get('success', False)})
        except Exception as e:
            results.append({'id': msg_id, 'success': False, 'error': str(e)})
    return results

@shared_task
def process_single_reply_task(message_id, reply_body, send_to_chatbot=False):
    service = ContactService()
    try:
        service.reply_to_message(message_id, reply_body, send_to_chatbot)
        return True
    except Exception as e:
        return str(e)

@shared_task
def generate_report_task(title, report_type, date_range, user_id, report_data):
    service = ReportService()
    User = get_user_model()
    user = User.objects.filter(id=user_id).first() if user_id else None
    
    report = service.generate_and_save_report(
        title=title,
        report_type=report_type,
        date_range=date_range,
        generated_by=user,
        report_data=report_data
    )
    return f"Report {report.id} generated"

@shared_task
def process_bulk_import_task(records):
    service = ResearchReferenceService()
    created, errors = service.bulk_import_references(records)
    return {'created': created, 'errors': errors}

@shared_task
def process_bulk_delete_task(ids, user_id=None):
    service = ResearchReferenceService()
    success, result = service.bulk_delete_references(ids, user_id=user_id)
    return result
# [Layer: Services/Implementations] - tasks_bulk.py
import inspect
from celery import shared_task
from django.db import transaction

def get_service_for_type(entity_type):
    if entity_type == 'USER':
        from Features.Services.Implementations.user_service import UserService
        from Features.Repositories.Implementations.user_repository import UserRepository
        return UserService(UserRepository())
    elif entity_type == 'PERSONNEL':
        from Features.Services.Implementations.personnel_service import PersonnelService
        from Features.Repositories.Implementations.personnel_repository import PersonnelRepository
        return PersonnelService(PersonnelRepository())
    elif entity_type == 'ERESOURCE_DEPT':
        from Features.Services.Implementations.eresource_service import EResourceDepartmentService
        from Features.Repositories.Implementations.eresource_repository import EResourceDepartmentRepository
        return EResourceDepartmentService(EResourceDepartmentRepository())
    elif entity_type == 'ERESOURCE_FILE':
        from Features.Services.Implementations.eresource_service import EResourceFileService
        from Features.Repositories.Implementations.eresource_repository import EResourceFileRepository
        return EResourceFileService(EResourceFileRepository())
    elif entity_type == 'GALLERY':
        from Features.Services.Implementations.gallery_service import LibraryInteriorImageService
        from Features.Repositories.Implementations.gallery_repository import LibraryInteriorImageRepository
        return LibraryInteriorImageService(LibraryInteriorImageRepository())
    elif entity_type == 'CMS_LINK':
        from Features.Services.Implementations.cms_service import ManagedLinkService
        from Features.Repositories.Implementations.cms_repository import ManagedLinkRepository
        return ManagedLinkService(ManagedLinkRepository())
    elif entity_type == 'CMS_FILE':
        from Features.Services.Implementations.cms_service import ManagedFileService
        from Features.Repositories.Implementations.cms_repository import ManagedFileRepository
        return ManagedFileService(ManagedFileRepository())
    elif entity_type == 'CONTACT':
        from Features.Services.Implementations.contact_service import ContactService
        return ContactService()
    elif entity_type == 'BATCH':
        from Features.Services.Implementations.batch_service import BatchService
        return BatchService()
    elif entity_type == 'REPORT':
        from Features.Services.Implementations.report_service import ReportService
        return ReportService()
    elif entity_type == 'RESEARCH_REF':
        from Features.Services.Implementations.reference_service import ResearchReferenceService
        return ResearchReferenceService()
    elif entity_type == 'BOOK':
        from Features.Services.Implementations.book_service import NewlyAcquiredBookService
        from Features.Repositories.Implementations.book_repository import NewlyAcquiredBookRepository
        return NewlyAcquiredBookService(NewlyAcquiredBookRepository())
    return None


def _coerce_item_id(item_id):
    """Convert numeric string IDs to int while preserving non-numeric string IDs."""
    if isinstance(item_id, str):
        stripped = item_id.strip()
        if stripped.isdigit():
            return int(stripped)
    return item_id


def _call_service_delete(service, item_id, actor_user_id=None) -> bool:
    """Invoke service.delete(...) safely without colliding when param 0 is named 'user_id'."""
    sig = inspect.signature(service.delete)
    params = list(sig.parameters.values())
    first_param_name = params[0].name if params else None

    if 'actor_user_id' in sig.parameters:
        return bool(service.delete(item_id, actor_user_id=actor_user_id))
    if 'deleted_by' in sig.parameters:
        return bool(service.delete(item_id, deleted_by=actor_user_id))
    if 'user_id' in sig.parameters and first_param_name != 'user_id':
        return bool(service.delete(item_id, user_id=actor_user_id))
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params) and first_param_name != 'user_id':
        return bool(service.delete(item_id, user_id=actor_user_id))
    return bool(service.delete(item_id))


def _execute_bulk_delete(entity_type, ids, user_id=None) -> dict:
    """Execute bulk soft-delete across any supported entity service and return structured counts."""
    service = get_service_for_type(entity_type)
    if not service:
        return {
            "entity_type": entity_type,
            "deleted_count": 0,
            "error_count": 1,
            "errors": [f"Unknown entity type {entity_type}"],
        }

    deleted_count = 0
    errors = []

    for raw_id in ids:
        item_id = _coerce_item_id(raw_id)
        try:
            with transaction.atomic():
                if _call_service_delete(service, item_id, actor_user_id=user_id):
                    deleted_count += 1
        except Exception as e:
            errors.append(f"Failed to delete {raw_id}: {str(e)}")

    return {
        "entity_type": entity_type,
        "deleted_count": deleted_count,
        "error_count": len(errors),
        "errors": errors,
    }


def _execute_bulk_restore(ids, user_id=None) -> dict:
    """Execute bulk restore from RecycleBin and return structured counts."""
    from Features.Services.Implementations.recycle_bin_service import RecycleBinService
    service = RecycleBinService()

    restored_count = 0
    errors = []
    for raw_id in ids:
        item_id = _coerce_item_id(raw_id)
        try:
            with transaction.atomic():
                if service.restore_item(item_id):
                    restored_count += 1
        except Exception as e:
            errors.append(f"Failed to restore {raw_id}: {str(e)}")

    return {
        "restored_count": restored_count,
        "error_count": len(errors),
        "errors": errors,
    }


def _execute_bulk_hard_delete(ids, user_id=None) -> dict:
    """Execute bulk permanent deletion from RecycleBin and return structured counts."""
    from Features.Services.Implementations.recycle_bin_service import RecycleBinService
    service = RecycleBinService()

    deleted_count = 0
    errors = []
    for raw_id in ids:
        item_id = _coerce_item_id(raw_id)
        try:
            with transaction.atomic():
                if service.delete_permanently(item_id):
                    deleted_count += 1
        except Exception as e:
            errors.append(f"Failed to hard delete {raw_id}: {str(e)}")

    return {
        "deleted_count": deleted_count,
        "error_count": len(errors),
        "errors": errors,
    }


@shared_task
def generic_bulk_delete_task(entity_type, ids, user_id=None):
    result = _execute_bulk_delete(entity_type, ids, user_id=user_id)
    if result["errors"] == [f"Unknown entity type {entity_type}"]:
        return f"Unknown entity type {entity_type}"
    return f"Successfully deleted {result['deleted_count']} {entity_type}s. Errors: {result['error_count']}"


@shared_task
def generic_bulk_restore_task(ids, user_id=None):
    result = _execute_bulk_restore(ids, user_id=user_id)
    return f"Restored {result['restored_count']} items"


@shared_task
def generic_bulk_hard_delete_task(ids, user_id=None):
    result = _execute_bulk_hard_delete(ids, user_id=user_id)
    return f"Hard deleted {result['deleted_count']} items"
