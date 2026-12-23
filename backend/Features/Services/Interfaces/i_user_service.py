# [Layer: Services/Interfaces] — i_user_service.py
from abc import ABC, abstractmethod
from typing import List, Optional, Any

class IUserService(ABC):
    @abstractmethod
    def get_all(self) -> List[Any]:
        pass

    @abstractmethod
    def get_by_id(self, user_id: int) -> Optional[Any]:
        pass

    @abstractmethod
    def create(self, data: dict) -> Any:
        pass

    @abstractmethod
    def update(self, user_id: int, data: dict) -> Optional[Any]:
        pass

    @abstractmethod
    def delete(self, user_id: int) -> bool:
        pass

    @abstractmethod
    def get_by_email(self, email: str) -> Optional[Any]:
        pass

    @abstractmethod
    def username_exists_exclude_user(self, username: str, exclude_user_id: int) -> bool:
        pass

    @abstractmethod
    def email_exists_exclude_user(self, email: str, exclude_user_id: int) -> bool:
        pass

    @abstractmethod
    def clear_user_sessions(self, user_id: int, current_session_key: str = None):
        pass

    @abstractmethod
    def check_login_lockout(self, username: str) -> Optional[str]:
        pass

    @abstractmethod
    def record_failed_login(self, username: str) -> int:
        pass

    @abstractmethod
    def clear_login_lockout(self, username: str) -> None:
        pass

    @abstractmethod
    def claim_active_session(self, user: Any, stale_seconds: int = 60) -> bool:
        pass

    @abstractmethod
    def send_async_security_email(self, recipient: str, subject: str, message: str) -> None:
        pass
