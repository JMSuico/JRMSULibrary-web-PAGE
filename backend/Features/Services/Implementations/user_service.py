# [Layer: Services/Implementations] — user_service.py
import logging
import threading
import time
from typing import Any, Optional

from django.conf import settings
from django.core.cache import cache
from django.core.mail import send_mail
from django.utils import timezone

from Features.Services.Interfaces.i_user_service import IUserService
from Features.Repositories.Interfaces.i_user_repository import IUserRepository

logger = logging.getLogger(__name__)

LOGIN_MAX_ATTEMPTS = 5
LOGIN_LOCKOUT_SECONDS = 600
SESSION_STALE_SECONDS = 60

class UserService(IUserService):
    def __init__(self, repo: IUserRepository = None):
        if repo is None:
            from Features.Repositories.Implementations.user_repository import UserRepository
            repo = UserRepository()
        self._repo = repo

    def get_all(self):
        return self._repo.get_all()
        
    def get_by_id(self, user_id: int):
        return self._repo.get_by_id(user_id)

    def create(self, data: dict):
        return self._repo.create(data)

    def update(self, user_id: int, data: dict):
        return self._repo.update(user_id, data)

    def delete(self, user_id: int, actor_user_id: Optional[int] = None) -> bool:
        return self._repo.delete(user_id)

    def get_by_email(self, email: str):
        return self._repo.get_by_email(email)

    def username_exists_exclude_user(self, username: str, exclude_user_id: int) -> bool:
        return self._repo.username_exists_exclude_user(username, exclude_user_id)

    def email_exists_exclude_user(self, email: str, exclude_user_id: int) -> bool:
        return self._repo.email_exists_exclude_user(email, exclude_user_id)

    def clear_user_sessions(self, user_id: int, current_session_key: str = None):
        self._repo.clear_user_sessions(user_id, current_session_key)

    def clear_last_active(self, user_id: int) -> int:
        return self._repo.clear_last_active(user_id)

    def touch_heartbeat_if_active(self, user_id: int, now) -> int:
        return self._repo.touch_heartbeat_if_active(user_id, now)

    def check_login_lockout(self, username: str) -> Optional[str]:
        cache_key = f"login_attempts_{username}"
        cache_key_ts = f"login_lockout_ts_{username}"
        attempts = cache.get(cache_key, 0)
        if attempts < LOGIN_MAX_ATTEMPTS:
            return None
        lockout_start = cache.get(cache_key_ts, 0)
        elapsed = int(time.time() - lockout_start) if lockout_start else 0
        remaining = max(LOGIN_LOCKOUT_SECONDS - elapsed, 0)
        remaining_min = remaining // 60
        remaining_sec = remaining % 60
        return (
            f"Account temporarily locked due to too many failed attempts. "
            f"Try again in {remaining_min}m {remaining_sec}s."
        )

    def record_failed_login(self, username: str) -> int:
        cache_key = f"login_attempts_{username}"
        cache_key_ts = f"login_lockout_ts_{username}"
        attempts = cache.get(cache_key, 0)
        new_attempts = attempts + 1
        cache.set(cache_key, new_attempts, timeout=LOGIN_LOCKOUT_SECONDS)
        if new_attempts >= LOGIN_MAX_ATTEMPTS:
            cache.set(cache_key_ts, time.time(), timeout=LOGIN_LOCKOUT_SECONDS)
        return max(LOGIN_MAX_ATTEMPTS - new_attempts, 0)

    def clear_login_lockout(self, username: str) -> None:
        cache.delete(f"login_attempts_{username}")
        cache.delete(f"login_lockout_ts_{username}")

    def claim_active_session(self, user: Any, stale_seconds: int = SESSION_STALE_SECONDS) -> bool:
        if user.last_active:
            seconds_since_active = (timezone.now() - user.last_active).total_seconds()
            if seconds_since_active < stale_seconds:
                return False
            user.last_active = None
            user.save(update_fields=["last_active"])
        user.last_active = timezone.now()
        user.save(update_fields=["last_active"])
        return True

    def send_async_security_email(self, recipient: str, subject: str, message: str) -> None:
        if not recipient:
            return

        def _deliver() -> None:
            try:
                send_mail(
                    subject=subject,
                    message=message,
                    from_email=settings.DEFAULT_FROM_EMAIL,
                    recipient_list=[recipient],
                    fail_silently=False,
                )
            except Exception as exc:
                logger.warning("[UserService] Failed sending security email (%s): %s", subject, exc)

        t = threading.Thread(target=_deliver, daemon=True)
        t.start()
