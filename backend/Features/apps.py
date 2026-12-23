import logging
from django.apps import AppConfig
from django.db.models.signals import post_save, post_delete

logger = logging.getLogger(__name__)

BOOT_LOCK_TTL_SECONDS = 30 * 24 * 60 * 60  # 30 days; scoped by container boot ID


def should_clear_sessions_on_boot(env=None) -> bool:
    """Only wipe DB sessions on boot when explicitly opted in (disabled for multi-replica stacks)."""
    import os as _os

    source = _os.environ if env is None else env
    return str(source.get("CLEAR_SESSIONS_ON_BOOT", "False")).strip().lower() in ("true", "1", "yes")


def _get_container_boot_id() -> str:
    """Return a boot-scoped identifier shared across workers in the same container."""
    try:
        with open("/proc/1/stat", "r", encoding="utf-8") as fh:
            stat_line = fh.read().strip()
        rparen = stat_line.rfind(")")
        if rparen != -1:
            fields = stat_line[rparen + 2 :].split()
            if len(fields) > 19:
                return f"pid1-{fields[19]}"
    except OSError:
        pass

    import socket
    return f"host-{socket.gethostname()}"


class FeaturesConfig(AppConfig):
    name = "Features"

    def ready(self):
        from .signals import update_global_timestamp

        # Connect the signal for all models in this app
        for model in self.get_models():
            post_save.connect(update_global_timestamp, sender=model)
            post_delete.connect(update_global_timestamp, sender=model)

        import sys
        # Only run this if we are starting the actual web server (daphne or runserver)
        is_server = False
        if len(sys.argv) > 0 and ('daphne' in sys.argv[0] or 'gunicorn' in sys.argv[0]):
            is_server = True
        elif 'runserver' in sys.argv:
            is_server = True

        if is_server:
            boot_id = _get_container_boot_id()
            session_lock_key = f"jrmsu:boot_session_clear_lock:{boot_id}"
            bootstrap_lock_key = f"jrmsu:post_boot_knowledge_bootstrap_lock:{boot_id}"

            try:
                from django.core.cache import cache
                should_clear = bool(cache.add(session_lock_key, "1", timeout=BOOT_LOCK_TTL_SECONDS))
                should_bootstrap = bool(cache.add(bootstrap_lock_key, "1", timeout=BOOT_LOCK_TTL_SECONDS))
            except Exception:
                should_clear = False
                should_bootstrap = False

            if should_clear and should_clear_sessions_on_boot():
                try:
                    from Features.Repositories.Implementations.user_repository import UserRepository
                    repo = UserRepository()
                    repo.clear_all_sessions_and_status()
                    print("Server starting: Successfully cleared all active sessions and online statuses.")
                except Exception as e:
                    print(f"Exception in apps.py ready(): {e}")

            if should_bootstrap:
                # Run catalog auto-seeding + background OCR daemon outside ready() critical path
                # so ASGI/WSGI server binds immediately without risking 502 startup timeouts.
                def _post_boot_knowledge_bootstrap():
                    import time
                    from django.db import close_old_connections, connection
                    time.sleep(1.5)
                    close_old_connections()
                    try:
                        from Features.Helpers.local_books_auto_seeder import auto_seed_local_books_catalog
                        auto_seed_local_books_catalog(force=False, extract_pdfs_sync=False)
                    except Exception as e:
                        print(f"Auto-seed exception in post-boot bootstrap: {e}")
                    finally:
                        try:
                            connection.close()
                        except Exception as close_exc:
                            logger.debug("Post-boot connection.close() warning: %s", close_exc)

                    try:
                        from Features.Helpers.autonomous_knowledge_daemon import AutonomousKnowledgeDaemon
                        AutonomousKnowledgeDaemon.start_daemon()
                    except Exception as de:
                        print(f"AutonomousKnowledgeDaemon start exception: {de}")

                import threading
                threading.Thread(
                    target=_post_boot_knowledge_bootstrap,
                    daemon=True,
                    name="PostBootKnowledgeBootstrap",
                ).start()
