"""TDD verification suite for multi-admin upload integrity, idempotency, throttling, and self-healing."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from contextlib import nullcontext
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

BACKEND_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = BACKEND_ROOT.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "core.settings")

try:
    from PIL import Image
    import django
    from django.conf import settings as django_settings
    if not django_settings.configured:
        django.setup()
    from django.core.cache import cache
    from django.core.files.uploadedfile import SimpleUploadedFile
    from rest_framework.exceptions import ValidationError
    HAS_DJANGO_AND_PIL = True
except Exception:
    Image = None
    cache = None
    SimpleUploadedFile = None
    ValidationError = Exception
    HAS_DJANGO_AND_PIL = False


def _make_valid_png_bytes(width: int = 8, height: int = 8, color: tuple[int, int, int] = (12, 64, 180)) -> bytes:
    """Create a real in-memory PNG image byte stream via Pillow."""
    buf = BytesIO()
    img = Image.new("RGB", (width, height), color)
    img.save(buf, format="PNG")
    return buf.getvalue()


@unittest.skipUnless(HAS_DJANGO_AND_PIL, "Requires backend runtime with Django and Pillow installed")
class TestImageSecurityAndOptimization(unittest.TestCase):
    """Tests covering MalwareScannerHelper, ImageOptimizerHelper, and unique naming."""

    def test_verify_image_safety_rejects_corrupt_png_and_resets_cursor(self) -> None:
        from Features.Helpers.malware_scanner_helper import MalwareScannerHelper

        valid_png = SimpleUploadedFile("cover.png", _make_valid_png_bytes(), content_type="image/png")
        valid_png.seek(3)
        self.assertTrue(MalwareScannerHelper.verify_image_safety(valid_png))
        self.assertEqual(valid_png.tell(), 0)

        # PNG magic header followed by garbage bytes must fail Pillow verification
        corrupt_bytes = b"\x89PNG\r\n\x1a\n" + b"NOT_A_VALID_PNG_STREAM" * 4
        corrupt_png = SimpleUploadedFile("broken.png", corrupt_bytes, content_type="image/png")
        with patch("magic.from_buffer", return_value="image/png"):
            with self.assertRaises(ValidationError):
                MalwareScannerHelper.verify_image_safety(corrupt_png)

    def test_optimize_uploaded_image_rejects_corrupt_raster_instead_of_silent_passthrough(self) -> None:
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper

        corrupt_bytes = b"\x89PNG\r\n\x1a\n" + b"TRUNCATED" * 5
        corrupt_png = SimpleUploadedFile("corrupt.png", corrupt_bytes, content_type="image/png")
        with self.assertRaises(ValidationError):
            ImageOptimizerHelper.optimize_uploaded_image(corrupt_png)

    def test_optimize_uploaded_image_produces_unique_webp_filenames_and_0644_perms(self) -> None:
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper

        f1 = SimpleUploadedFile("cover.png", _make_valid_png_bytes(400, 400), content_type="image/png")
        f2 = SimpleUploadedFile("cover.png", _make_valid_png_bytes(400, 400), content_type="image/png")
        opt1 = ImageOptimizerHelper.optimize_uploaded_image(f1)
        opt2 = ImageOptimizerHelper.optimize_uploaded_image(f2)

        self.assertTrue(opt1.name.endswith(".webp"))
        self.assertTrue(opt2.name.endswith(".webp"))
        self.assertNotEqual(opt1.name, opt2.name, "Duplicate raw filenames must receive unique stems to prevent collisions")
        self.assertEqual(opt1.tell(), 0)

        with tempfile.TemporaryDirectory() as tmpdir:
            img_path = os.path.join(tmpdir, "big.png")
            with open(img_path, "wb") as fh:
                fh.write(_make_valid_png_bytes(1600, 1600))
            res = ImageOptimizerHelper.optimize_existing_file_in_place(
                img_path,
                max_width=400,
                max_height=400,
                max_bytes=100,
            )
            self.assertTrue(res["optimized"])
            mode = os.stat(img_path).st_mode & 0o777
            # On POSIX, mode must allow world read (0644); on Windows this checks readable bits cleanly
            self.assertTrue(os.access(img_path, os.R_OK))
            if os.name != "nt":
                self.assertEqual(mode, 0o644)


@unittest.skipUnless(HAS_DJANGO_AND_PIL, "Requires backend runtime with Django and Pillow installed")
class TestIdempotencyAndThrottles(unittest.TestCase):
    """Tests covering X-Idempotency-Key deduplication and multi-upload throttles."""

    def setUp(self) -> None:
        cache.clear()

    def test_idempotency_helper_executes_once_and_replays_cached_response(self) -> None:
        from Features.Helpers.idempotency_helper import IdempotencyHelper

        calls = 0

        def handler():
            nonlocal calls
            calls += 1
            return ({"id": 42, "title": "Concurrency Book"}, 201)

        req1 = SimpleNamespace(
            headers={"X-Idempotency-Key": "book-upload-key-001"},
            META={},
            user=SimpleNamespace(is_authenticated=True, id=7),
        )
        req2 = SimpleNamespace(
            headers={"X-Idempotency-Key": "book-upload-key-001"},
            META={},
            user=SimpleNamespace(is_authenticated=True, id=7),
        )

        res1 = IdempotencyHelper.execute(req1, "books.create", handler)
        res2 = IdempotencyHelper.execute(req2, "books.create", handler)

        self.assertEqual(calls, 1)
        self.assertEqual(res1.status_code, 201)
        self.assertEqual(res2.status_code, 201)
        self.assertEqual(res2.data, {"id": 42, "title": "Concurrency Book"})

    def test_idempotency_helper_releases_lock_on_exception_for_safe_retry(self) -> None:
        from Features.Helpers.idempotency_helper import IdempotencyHelper

        attempts = 0

        def flaky_handler():
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError("Transient error")
            return ({"ok": True}, 200)

        req = SimpleNamespace(
            headers={"X-Idempotency-Key": "retryable-key-002"},
            META={},
            user=SimpleNamespace(is_authenticated=True, id=9),
        )

        with self.assertRaises(RuntimeError):
            IdempotencyHelper.execute(req, "books.update", flaky_handler)

        res = IdempotencyHelper.execute(req, "books.update", flaky_handler)
        self.assertEqual(attempts, 2)
        self.assertEqual(res.status_code, 200)

    def test_admin_upload_rate_throttle_permits_burst_saves(self) -> None:
        from Features.Helpers.throttles import AdminUploadRateThrottle

        throttle = AdminUploadRateThrottle()
        req = SimpleNamespace(
            user=SimpleNamespace(is_authenticated=True, pk=55, id=55),
            META={"REMOTE_ADDR": "10.0.0.12"},
        )
        view = object()
        # Simulate rapid 20-book upload burst
        results = [throttle.allow_request(req, view) for _ in range(20)]
        self.assertTrue(all(results), "AdminUploadRateThrottle must allow >= 20 rapid uploads in a burst")


@unittest.skipUnless(HAS_DJANGO_AND_PIL, "Requires backend runtime with Django and Pillow installed")
class TestRepositoryAndServiceIntegrity(unittest.TestCase):
    """Tests fixing QuerySet.update(), cover preservation, RecycleBin restore, and premature deletions."""

    def test_gallery_repository_update_uses_instance_save_not_queryset_update(self) -> None:
        from Features.Repositories.Implementations.gallery_repository import LibraryInteriorImageRepository

        repo = LibraryInteriorImageRepository()
        fake_instance = MagicMock()
        fake_instance.title = "Old"
        with (
            patch("Features.Repositories.Implementations.gallery_repository.LibraryInteriorImage") as MockModel,
            patch("django.db.transaction.atomic", side_effect=lambda *a, **kw: nullcontext()),
            patch("django.db.transaction.on_commit", side_effect=lambda fn, *a, **kw: fn()),
        ):
            MockModel.objects.filter.return_value.first.return_value = fake_instance
            MockModel.objects.select_for_update.return_value.filter.return_value.first.return_value = fake_instance

            updated = repo.update(5, {"title": "Updated Wing", "image": "new_content_file"})
            MockModel.objects.filter.return_value.update.assert_not_called()
            fake_instance.save.assert_called_once()
            self.assertEqual(updated, fake_instance)

    def test_eresource_repository_update_uses_instance_save_not_queryset_update(self) -> None:
        from Features.Repositories.Implementations.eresource_repository import EResourceFileRepository

        repo = EResourceFileRepository()
        fake_instance = MagicMock()
        with (
            patch("Features.Repositories.Implementations.eresource_repository.EResourceFile") as MockModel,
            patch("django.db.transaction.atomic", side_effect=lambda *a, **kw: nullcontext()),
            patch("django.db.transaction.on_commit", side_effect=lambda fn, *a, **kw: fn()),
        ):
            MockModel.objects.select_related.return_value.filter.return_value.first.return_value = fake_instance
            MockModel.objects.select_for_update.return_value.select_related.return_value.filter.return_value.first.return_value = fake_instance

            updated = repo.update(8, {"name": "Updated PDF", "file": "new_pdf_file"})
            MockModel.objects.filter.return_value.update.assert_not_called()
            fake_instance.save.assert_called_once()
            self.assertEqual(updated, fake_instance)

    def test_update_book_in_batch_preserves_existing_cover_on_blank_or_url_cover_image(self) -> None:
        from Features.Services.Implementations.batch_service import BatchService

        existing_book = MagicMock()
        existing_book.id = 12
        existing_book.batch_id = 1
        existing_book.title = "Old Book"
        existing_book.cover_image = MagicMock(name="books/covers/real_cover.webp")
        existing_book.cover_image.name = "books/covers/real_cover.webp"

        mock_book_repo = MagicMock()
        mock_book_repo.get_by_id.return_value = existing_book
        mock_book_repo.update.return_value = existing_book

        service = BatchService(
            batch_repo=MagicMock(),
            book_repo=mock_book_repo,
            history_repo=MagicMock(),
        )
        with (
            patch("django.db.transaction.atomic", side_effect=lambda *a, **kw: nullcontext()),
            patch("django.db.transaction.on_commit", side_effect=lambda fn, *a, **kw: fn()),
        ):
            service.update_book_in_batch(
                batch_id=1,
                book_id=12,
                data={"title": "Edited Title", "cover_image": ""},
                files={},
                user_id=1,
            )

        called_data = mock_book_repo.update.call_args[0][1]
        self.assertNotIn("cover_image", called_data, "Metadata-only PATCH with empty cover_image string must NOT wipe cover_image")

    def test_recycle_bin_restore_preserves_batch_book_cover_and_cleans_media_prefix(self) -> None:
        from Features.Repositories.Implementations.recycle_bin_repository import RecycleBinRepository

        repo = RecycleBinRepository()
        snapshot_item = SimpleNamespace(
            id=77,
            source_module="BATCH",
            data_snapshot={
                "id": 99,
                "name": "Q1 Batch",
                "description": "Books",
                "status": "archived",
                "is_display_batch": True,
                "remarks": "",
                "books": [
                    {
                        "title": "AI Book",
                        "author": "Author A",
                        "accession_number": "ACC-1",
                        "category": "CS",
                        "cover_image": "/media/books/covers/ai_cover.webp?v=12345",
                    }
                ],
            },
        )
        with patch("Features.Repositories.Implementations.recycle_bin_repository.AcquisitionBatch") as MockBatch, \
             patch("Features.Repositories.Implementations.recycle_bin_repository.NewlyAcquiredBook") as MockBook:
            MockBatch.objects.create.return_value = MagicMock(id=200)
            self.assertTrue(repo.restore_entity(snapshot_item))
            MockBook.objects.create.assert_called_once()
            kwargs = MockBook.objects.create.call_args.kwargs
            self.assertEqual(kwargs.get("cover_image"), "books/covers/ai_cover.webp")

    def test_managed_file_create_validates_before_deleting_existing_files(self) -> None:
        from Features.Services.Implementations.cms_service import ManagedFileService

        mock_repo = MagicMock()
        mock_repo.get_all.return_value = [SimpleNamespace(id=1, category="Manual", name="Old Manual")]
        service = ManagedFileService(repo=mock_repo)

        bad_file = SimpleUploadedFile("bad.exe", b"MZ\x90\x00", content_type="application/octet-stream")
        with self.assertRaises(ValidationError):
            service.create({"category": "Manual", "name": "Bad"}, uploaded_file=bad_file)

        mock_repo.delete.assert_not_called()


class TestSelfHealingRuntimeAndScripts(unittest.TestCase):
    """Verifies self-healing daemon alive guards and CommandStart watchdog checks."""

    def test_knowledge_daemon_restarts_if_previous_thread_died(self) -> None:
        from Features.Helpers import autonomous_knowledge_daemon as akd

        dead_thread = SimpleNamespace(is_alive=lambda: False)
        stale_daemon = akd.AutonomousKnowledgeDaemon()
        stale_daemon._is_running = True
        stale_daemon._thread = dead_thread

        akd._DAEMON_INSTANCE = stale_daemon
        started = []

        def fake_start(self_obj):
            self_obj._is_running = True
            self_obj._thread = SimpleNamespace(is_alive=lambda: True)
            started.append(self_obj)

        with patch.object(akd.AutonomousKnowledgeDaemon, "_start", fake_start):
            instance = akd.AutonomousKnowledgeDaemon.start_daemon()
            self.assertEqual(len(started), 1, "Dead daemon thread must trigger replacement daemon start")
            self.assertIsNot(instance, stale_daemon)
        akd._DAEMON_INSTANCE = None

    @unittest.skipUnless((REPO_ROOT / "CommandStart" / "AutomaticUp.bat").exists(), "Requires host repo root with CommandStart/ mounted")
    def test_automatic_up_watchdog_checks_docker_cloudflared_and_avoids_blind_backend_restart(self) -> None:
        auto_up = (REPO_ROOT / "CommandStart" / "AutomaticUp.bat").read_text(encoding="utf-8", errors="ignore")
        repair_ps1 = (REPO_ROOT / "CommandStart" / "RepairDockerDaemon.ps1").read_text(encoding="utf-8", errors="ignore")

        self.assertIn("name=cloudflared", auto_up, "Watchdog must recognize cloudflared running inside Docker")
        self.assertIn("name=backend", auto_up, "Watchdog must monitor backend container status")
        self.assertIn("health=unhealthy", auto_up, "Watchdog must detect unhealthy containers")
        self.assertIn("Single-Instance Guard", auto_up, "Startup must guard active lock before deleting")
        self.assertNotIn("1. Single-Instance Initialization (Clean stale locks)", auto_up)
        self.assertIn("ConvertFrom-Json", repair_ps1, "RepairDockerDaemon.ps1 must validate JSON syntax via ConvertFrom-Json")

    def test_settings_self_heals_localhost_db_host_inside_docker(self) -> None:
        settings_src = (BACKEND_ROOT / "core" / "settings.py").read_text(encoding="utf-8")
        self.assertIn('os.path.exists("/.dockerenv")', settings_src)
        self.assertIn('_pg_host = "db"', settings_src)

    @unittest.skipUnless((REPO_ROOT / "docker-compose.yml").exists(), "Requires host repo root with docker-compose files")
    def test_docker_compose_files_isolate_db_host_from_localhost_env(self) -> None:
        for fname in ("docker-compose.yml", "docker-compose.prod.yml"):
            text = (REPO_ROOT / fname).read_text(encoding="utf-8")
            self.assertIn("DB_HOST: ${DOCKER_DB_HOST:-db}", text, f"{fname} must use DOCKER_DB_HOST:-db")
            self.assertNotIn("DB_HOST: ${DB_HOST:-db}", text, f"{fname} must not inject host DB_HOST=localhost into containers")


@unittest.skipUnless(HAS_DJANGO_AND_PIL, "Requires backend runtime with Django and Pillow installed")
class TestStartupSignalsMediaAndBatchOptimization(unittest.TestCase):
    """Wave 1 TDD regressions for boot lock, signals, filename sanitization, media thumbs, and batch N+1."""

    def test_ready_does_not_wipe_sessions_repeatedly_after_lock_expiry(self) -> None:
        import Features as features_pkg
        from Features.apps import FeaturesConfig

        fake_now = [1000.0]
        lock_store: dict[str, tuple[object, float | None]] = {}
        recorded_timeouts: list[float | None] = []

        class _FakeCache:
            def add(self, key, value, timeout=None):
                recorded_timeouts.append(timeout)
                entry = lock_store.get(key)
                if entry is not None:
                    _, expires_at = entry
                    if expires_at is None or fake_now[0] < expires_at:
                        return False
                expires_at = None if timeout is None else fake_now[0] + float(timeout)
                lock_store[key] = (value, expires_at)
                return True

        mock_repo = MagicMock()
        app_cfg = FeaturesConfig("Features", features_pkg)

        with (
            patch.object(sys, "argv", ["daphne", "core.asgi:application"]),
            patch.object(app_cfg, "get_models", return_value=[]),
            patch("django.core.cache.cache", _FakeCache()),
            patch(
                "Features.Repositories.Implementations.user_repository.UserRepository",
                return_value=mock_repo,
            ),
            patch("threading.Thread") as mock_thread,
        ):
            app_cfg.ready()
            fake_now[0] += 25.0  # Simulate worker respawn > 20s later
            app_cfg.ready()
            mock_thread.assert_called()

        self.assertLessEqual(
            mock_repo.clear_all_sessions_and_status.call_count,
            1,
            "Worker respawn after >20s must not repeatedly wipe active sessions.",
        )
        for timeout_val in recorded_timeouts:
            if timeout_val is not None:
                self.assertGreater(
                    timeout_val,
                    60,
                    "Boot session clear lock must not use a short 20s TTL that expires across worker respawns.",
                )

    def test_batch_history_excluded_from_global_timestamp_signal(self) -> None:
        from Features.Data.Models import BatchHistory
        from Features.signals import update_global_timestamp

        with patch("Features.signals.transaction.on_commit") as mock_on_commit:
            update_global_timestamp(sender=BatchHistory, instance=SimpleNamespace(id=1))
            mock_on_commit.assert_not_called()

    def test_optimize_uploaded_image_sanitizes_special_chars_in_filename_stem(self) -> None:
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper

        uploaded = SimpleUploadedFile(
            ".hidden #book? 100%.png",
            _make_valid_png_bytes(64, 64),
            content_type="image/png",
        )
        optimized = ImageOptimizerHelper.optimize_uploaded_image(uploaded)

        self.assertTrue(optimized.name.endswith(".webp"))
        self.assertFalse(optimized.name.startswith("."), f"Sanitized filename must not start with '.': {optimized.name}")
        for forbidden in ("#", "?", "%", " "):
            self.assertNotIn(
                forbidden,
                optimized.name,
                f"Sanitized filename must not contain '{forbidden}': {optimized.name}",
            )

    def test_secure_media_serve_generates_missing_thumb_from_source_image(self) -> None:
        from core.urls import secure_media_serve

        with tempfile.TemporaryDirectory() as tmp_media:
            books_dir = os.path.join(tmp_media, "newly_arrived_books")
            os.makedirs(books_dir, exist_ok=True)
            src_path = os.path.join(books_dir, "sample.jpg")
            thumb_path = os.path.join(books_dir, "sample_thumb.webp")

            img = Image.new("RGB", (600, 800), (40, 90, 160))
            img.save(src_path, format="JPEG", quality=85)
            self.assertFalse(os.path.exists(thumb_path))

            request = SimpleNamespace(META={})
            response = secure_media_serve(
                request,
                "newly_arrived_books/sample_thumb.webp",
                document_root=tmp_media,
            )
            try:
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response["Content-Type"], "image/webp")
                self.assertTrue(os.path.isfile(thumb_path))
                self.assertTrue(os.access(thumb_path, os.R_OK))
                if os.name != "nt":
                    self.assertEqual(os.stat(thumb_path).st_mode & 0o777, 0o644)
            finally:
                if hasattr(response, "close"):
                    response.close()

    def test_batch_repository_get_all_batches_annotates_book_count_without_n_plus_1(self) -> None:
        from Features.Api.Serializers.batch_serializer import AcquisitionBatchSerializer
        from Features.Repositories.Implementations import batch_repository as br_mod

        class _BatchQuerySetStub:
            def __init__(self, items):
                self._items = list(items)
                self.calls = []

            def prefetch_related(self, *args, **kwargs):
                self.calls.append(("prefetch_related", args, kwargs))
                return self

            def annotate(self, *args, **kwargs):
                self.calls.append(("annotate", args, kwargs))
                return self

            def all(self):
                self.calls.append(("all", (), {}))
                return self

            def order_by(self, *args, **kwargs):
                self.calls.append(("order_by", args, kwargs))
                return self

            def __iter__(self):
                return iter(self._items)

        stub_batch = SimpleNamespace(
            id=1,
            name="Batch 2026",
            description="New titles",
            status="open",
            is_display_batch=True,
            opened_at=None,
            closed_at=None,
            safety_expiry=None,
            created_by=None,
            remarks="",
            last_interacted_at=None,
            annotated_book_count=7,
            book_count=7,
            books=MagicMock(),
        )
        stub_batch.books.count.side_effect = AssertionError("N+1 obj.books.count() must not run when annotated")
        stub_batch.books.all.return_value = []

        fake_qs = _BatchQuerySetStub([stub_batch])
        with patch.object(br_mod.AcquisitionBatch, "objects", fake_qs):
            batches = br_mod.BatchRepository().get_all_batches()

        self.assertEqual(len(batches), 1)
        self.assertTrue(
            any(call[0] == "annotate" for call in fake_qs.calls),
            "BatchRepository.get_all_batches must annotate book counts in the query",
        )
        serialized = AcquisitionBatchSerializer(stub_batch).data
        self.assertEqual(serialized["book_count"], 7)


@unittest.skipUnless(HAS_DJANGO_AND_PIL, "Requires backend runtime with Django and Pillow installed")
class TestBulkDeleteRecycleBinIntegrity(unittest.TestCase):
    """Wave 1 TDD regressions for uniform bulk delete, RecycleBin truncation/signals, and RBAC sync execution."""

    def test_tasks_all_12_entity_services_support_uniform_delete(self) -> None:
        import inspect
        from Features.Api.Controllers.bulk_controller import ALLOWED_ENTITY_TYPES
        from Features.Services.Implementations.tasks import get_service_for_type

        expected_types = {
            "USER",
            "PERSONNEL",
            "ERESOURCE_DEPT",
            "ERESOURCE_FILE",
            "GALLERY",
            "CMS_LINK",
            "CMS_FILE",
            "CONTACT",
            "BATCH",
            "REPORT",
            "RESEARCH_REF",
            "BOOK",
        }
        self.assertEqual(set(ALLOWED_ENTITY_TYPES), expected_types)
        self.assertEqual(len(ALLOWED_ENTITY_TYPES), 12)

        for entity_type in sorted(expected_types):
            with self.subTest(entity_type=entity_type):
                service = get_service_for_type(entity_type)
                self.assertIsNotNone(service, f"get_service_for_type({entity_type!r}) returned None")
                delete_fn = getattr(service, "delete", None)
                self.assertTrue(
                    callable(delete_fn),
                    f"{entity_type} service {type(service).__name__} must expose a callable .delete(...) method",
                )
                sig = inspect.signature(delete_fn)
                self.assertGreaterEqual(
                    len(sig.parameters),
                    1,
                    f"{entity_type} service .delete(...) must accept at least an item ID parameter",
                )

    def test_recycle_bin_create_truncates_overlong_500_char_item_name(self) -> None:
        from Features.Repositories.Implementations import recycle_bin_repository as rbr_mod

        created_calls: list[dict] = []

        def _fake_create(**kwargs):
            if len(kwargs.get("item_name", "")) > 300:
                raise ValueError("value too long for type character varying(300)")
            created_calls.append(kwargs)
            return SimpleNamespace(id=1, **kwargs)

        with patch.object(rbr_mod.RecycleBin, "objects") as mock_objects:
            mock_objects.create.side_effect = _fake_create
            record = rbr_mod.RecycleBinRepository().create(
                original_id=1,
                source_module="RESEARCH_REF",
                item_name="X" * 500,
                data_snapshot={"id": 1, "title": "X" * 500},
            )

        self.assertEqual(len(created_calls), 1)
        self.assertLessEqual(len(created_calls[0]["item_name"]), 300)
        self.assertGreater(len(created_calls[0]["item_name"]), 0)
        self.assertLessEqual(len(record.item_name), 300)

    def test_recycle_bin_excluded_from_global_timestamp_signal(self) -> None:
        from Features.Data.Models import RecycleBin
        from Features.signals import update_global_timestamp

        with patch("Features.signals.transaction.on_commit") as mock_on_commit:
            update_global_timestamp(sender=RecycleBin, instance=SimpleNamespace(id=1))
            mock_on_commit.assert_not_called()

    def test_personnel_recycle_bin_restore_strips_computed_photo_version(self) -> None:
        from Features.Repositories.Implementations import recycle_bin_repository as rbr_mod

        allowed_personnel_fields = {"name", "title", "photo", "order"}

        def _strict_personnel_create(**kwargs):
            unexpected = set(kwargs.keys()) - allowed_personnel_fields
            if unexpected:
                raise TypeError(f"Personnel() got unexpected keyword arguments: {sorted(unexpected)}")
            return SimpleNamespace(id=55, **kwargs)

        snapshot_item = SimpleNamespace(
            id=88,
            source_module="PERSONNEL",
            data_snapshot={
                "id": 5,
                "name": "Jane",
                "title": "Staff",
                "photo_version": "123456",
            },
        )

        with patch.object(rbr_mod.Personnel, "objects") as mock_personnel_objects:
            mock_personnel_objects.create.side_effect = _strict_personnel_create
            restored = rbr_mod.RecycleBinRepository().restore_entity(snapshot_item)

        self.assertTrue(
            restored,
            "Restoring PERSONNEL snapshot must pop computed 'photo_version' before Personnel.objects.create(**snap)",
        )
        mock_personnel_objects.create.assert_called_once()
        create_kwargs = mock_personnel_objects.create.call_args.kwargs
        self.assertNotIn("photo_version", create_kwargs)
        self.assertNotIn("id", create_kwargs)
        self.assertEqual(create_kwargs.get("name"), "Jane")
        self.assertEqual(create_kwargs.get("title"), "Staff")

    def test_bulk_controller_permits_librarian_account_and_executes_synchronously(self) -> None:
        from rest_framework.test import APIClient
        from Features.Api.Controllers import bulk_controller as bulk_mod
        from Features.Data.Models import Account
        from Features.Services.Implementations import tasks as tasks_mod

        class _FakeBulkDeleteService:
            def __init__(self) -> None:
                self.deleted: list[tuple[object, object]] = []

            def delete(self, item_id, user_id=None) -> bool:
                self.deleted.append((item_id, user_id))
                return True

        fake_service = _FakeBulkDeleteService()
        librarian_user = Account(
            id=77,
            username="librarian_bulk_test",
            is_librarian=True,
            is_staff=False,
            is_superuser=False,
            is_active=True,
        )

        client = APIClient()
        client.force_authenticate(user=librarian_user)

        patches = [
            patch.object(tasks_mod, "get_service_for_type", return_value=fake_service),
            patch("django.db.transaction.atomic", side_effect=lambda *a, **kw: nullcontext()),
        ]
        if hasattr(bulk_mod, "get_service_for_type"):
            patches.append(patch.object(bulk_mod, "get_service_for_type", return_value=fake_service))

        with patches[0], patches[1]:
            if len(patches) > 2:
                with patches[2]:
                    response = client.post(
                        "/api/system/bulk-actions/delete/",
                        data={"type": "PERSONNEL", "ids": [10, 11]},
                        format="json",
                        HTTP_HOST="localhost",
                    )
            else:
                response = client.post(
                    "/api/system/bulk-actions/delete/",
                    data={"type": "PERSONNEL", "ids": [10, 11]},
                    format="json",
                    HTTP_HOST="localhost",
                )

        self.assertEqual(
            response.status_code,
            200,
            f"Bulk delete must permit is_librarian=True, is_staff=False and complete synchronously with 200 OK (got {response.status_code}: {getattr(response, 'data', None)})",
        )
        self.assertGreaterEqual(response.data.get("deleted_count", 0), 2)
        self.assertEqual([item_id for item_id, _ in fake_service.deleted], [10, 11])


if __name__ == "__main__":
    unittest.main()
