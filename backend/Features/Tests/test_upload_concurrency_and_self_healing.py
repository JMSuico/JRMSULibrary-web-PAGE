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


if __name__ == "__main__":
    unittest.main()
