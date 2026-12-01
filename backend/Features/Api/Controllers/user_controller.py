# [Layer: Api/Controllers] — user_controller.py

import hmac
import os
import secrets
import string
import time
import threading
import uuid

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout, update_session_auth_hash
from django.contrib.auth.password_validation import validate_password
from django.core.cache import cache
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.mail import send_mail
from django.core.validators import validate_email
from django.utils import timezone
from rest_framework import parsers, permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle

from Features.Api.Serializers.user_serializer import UserCreateUpdateSerializer, UserSerializer
from Features.Data.Models.account_model import Account
from Features.Helpers.malware_scanner_helper import MalwareScannerHelper
from Features.Services.Implementations.user_service import UserService


class IsSuperUser(permissions.BasePermission):
    """Restrict administrative user-management operations strictly to superusers."""

    def has_permission(self, request, view):
        return bool(
            request.user
            and request.user.is_authenticated
            and request.user.is_superuser
        )


class IsSuperUserOrSelf(permissions.BasePermission):
    """Allow superusers full access, or authenticated users to access only their own pk."""

    def has_permission(self, request, view):
        if not (request.user and request.user.is_authenticated):
            return False
        if request.user.is_superuser:
            return True
        pk = view.kwargs.get("pk")
        return pk is not None and str(pk) == str(request.user.id)


class LoginRateThrottle(AnonRateThrottle):
    scope = 'login'


class PasswordResetRateThrottle(AnonRateThrottle):
    """Scoped brute-force throttle for password reset request and verification endpoints."""

    scope = 'password_reset'
    rate = '5/minute'

    def get_cache_key(self, request, view):
        return self.cache_format % {
            'scope': self.scope,
            'ident': self.get_ident(request),
        }


class UserViewSet(viewsets.ViewSet):
    parser_classes = [parsers.MultiPartParser, parsers.FormParser, parsers.JSONParser]

    def get_permissions(self):
        if self.action in ['list', 'create', 'update', 'partial_update', 'destroy', 'force_logout']:
            return [permissions.IsAuthenticated(), IsSuperUser()]
        if self.action in ['retrieve', 'upload_avatar']:
            return [permissions.IsAuthenticated(), IsSuperUserOrSelf()]
        if self.action in ['login', 'request_password_reset', 'reset_password_with_code', 'heartbeat']:
            return [permissions.AllowAny()]
        return [permissions.IsAuthenticated()]

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.service = UserService()

    def _serialize(self, user, request=None):
        return UserSerializer(user, context={"request": request}).data

    def list(self, request):
        if not request.user.is_superuser:
            return Response({"error": "Superuser privileges required."}, status=status.HTTP_403_FORBIDDEN)
        return Response([self._serialize(u, request) for u in self.service.get_all()])

    def retrieve(self, request, pk=None):
        if not request.user.is_superuser and str(pk) != str(request.user.id):
            return Response({"error": "Permission denied."}, status=status.HTTP_403_FORBIDDEN)
        item = self.service.get_by_id(pk)
        return Response(self._serialize(item, request)) if item else Response(status=404)

    @action(detail=False, methods=["get"])
    def me(self, request):
        if not request.user.is_authenticated:
            return Response({"error": "Not authenticated"}, status=401)
        return Response(self._serialize(request.user, request))

    @action(detail=False, methods=["post"], throttle_classes=[LoginRateThrottle], authentication_classes=[])
    def login(self, request):
        from django.contrib.auth import authenticate, login
        from django.core.cache import cache
        username = request.data.get("username")
        password = request.data.get("password")
        
        if not username:
            return Response({"error": "Username required"}, status=400)
            
        cache_key = f"login_attempts_{username}"
        cache_key_ts = f"login_lockout_ts_{username}"
        attempts = cache.get(cache_key, 0)
        if attempts >= 5:
            import time
            lockout_start = cache.get(cache_key_ts, 0)
            elapsed = int(time.time() - lockout_start) if lockout_start else 0
            remaining = max(600 - elapsed, 0)
            remaining_min = remaining // 60
            remaining_sec = remaining % 60
            return Response({"error": f"Account temporarily locked due to too many failed attempts. Try again in {remaining_min}m {remaining_sec}s."}, status=429)

        user = authenticate(request, username=username, password=password)
        if user is not None:
            cache.delete(cache_key)
            cache.delete(cache_key_ts)
            
            from django.utils import timezone
            from datetime import timedelta
            # Enforce single device login: Only block if the session is truly active (< 60 seconds).
            # If the gap is >= 60 seconds, treat the old session as stale/dead (e.g., Render woke up
            # from sleep with a stale last_active in DB, or browser crashed without calling logout).
            if user.last_active:
                seconds_since_active = (timezone.now() - user.last_active).total_seconds()
                if seconds_since_active < 60:
                    return Response({"error": "Account already online cant be Login!"}, status=403)
                # Session is stale — clear it so the new login is clean
                user.last_active = None
                user.save(update_fields=['last_active'])
            
            user.last_active = timezone.now()
            user.save(update_fields=['last_active'])
            
            # Clear old sessions just to be clean
            # current_session_key = request.session.session_key
            # self.service.clear_user_sessions(user.pk, current_session_key)
            
            login(request, user)
            return Response(self._serialize(user, request))
            
        import time
        new_attempts = attempts + 1
        cache.set(cache_key, new_attempts, timeout=600)  # 10 minutes lockout
        if new_attempts >= 5:
            cache.set(cache_key_ts, time.time(), timeout=600)
        remaining_attempts = max(5 - new_attempts, 0)
        return Response({"error": f"Invalid username or password. You have {remaining_attempts} attempt(s) remaining."}, status=400)

    @action(detail=False, methods=["post"])
    def logout(self, request):
        from django.contrib.auth import logout
        from django.core.cache import cache
        if request.user.is_authenticated:
            user_id = request.user.pk
            username = request.user.username
            cache.delete(f"login_attempts_{username}")
            cache.delete(f"login_lockout_ts_{username}")
            # Atomically update DB via Service -> Repository so all replicas immediately see last_active = None
            self.service.clear_last_active(user_id)
            request.user.last_active = None
            # Clear user sessions in database
            self.service.clear_user_sessions(user_id)
        logout(request)
        return Response({"message": "Successfully logged out."})

    @action(detail=True, methods=["post"])
    def force_logout(self, request, pk=None):
        if not request.user.is_superuser:
            return Response({"error": "Superuser privileges required."}, status=status.HTTP_403_FORBIDDEN)

        user = self.service.get_by_id(pk)
        if not user:
            return Response(status=404)
            
        if getattr(user, 'is_terminal_created', False) and not getattr(request.user, 'is_terminal_created', False):
            return Response({"error": "Terminal-created admins cannot be modified or forced out by UI-created admins."}, status=403)
        
        # Clear their last active timestamp
        user.last_active = None
        user.save(update_fields=['last_active'])
        
        # Clear their sessions from the database
        self.service.clear_user_sessions(user.pk)
                
        # Also clear any cache locks
        cache.delete(f"login_attempts_{user.username}")
        cache.delete(f"login_lockout_ts_{user.username}")
        
        return Response({"message": f"User {user.username} was forced to log out."})

    @action(detail=False, methods=["post"], permission_classes=[permissions.AllowAny])
    def heartbeat(self, request):
        session = getattr(request, 'session', None)
        has_session = session is not None and getattr(session, 'session_key', None) is not None
        if has_session and session.get('force_logout', False):
            return Response(
                {'status': 'inactive', 'authenticated': False},
                status=status.HTTP_401_UNAUTHORIZED
            )

        if not request.user or not request.user.is_authenticated:
            return Response(
                {'status': 'inactive', 'authenticated': False},
                status=status.HTTP_401_UNAUTHORIZED
            )

        now = timezone.now()
        updated = self.service.touch_heartbeat_if_active(request.user.id, now)
        if updated == 0:
            return Response(
                {'status': 'inactive', 'authenticated': False},
                status=status.HTTP_401_UNAUTHORIZED
            )

        request.user.last_active = now
        return Response(
            {'status': 'active', 'last_active': now.isoformat()},
            status=status.HTTP_200_OK
        )

    def create(self, request):
        from Features.Helpers.idempotency_helper import IdempotencyHelper
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper

        def _run():
            mutable_data = request.data.copy() if hasattr(request.data, 'copy') else dict(request.data)
            avatar_file = request.FILES.get('avatar')
            if avatar_file:
                MalwareScannerHelper.verify_image_safety(avatar_file)
                mutable_data['avatar'] = ImageOptimizerHelper.optimize_uploaded_image(avatar_file)
            ser = UserCreateUpdateSerializer(data=mutable_data)
            if ser.is_valid():
                item = self.service.create(ser.validated_data)
                return self._serialize(item, request), 201
            return ser.errors, 400

        return IdempotencyHelper.execute(request, "users.create", _run)

    def update(self, request, pk=None):
        from django.db import transaction
        from Features.Helpers.idempotency_helper import IdempotencyHelper
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper
        from Features.Helpers.media_cleanup_helper import delete_stale_media_and_thumbnail

        item = self.service.get_by_id(pk)
        if not item:
            return Response(status=404)

        if getattr(item, 'is_terminal_created', False) and not getattr(request.user, 'is_terminal_created', False):
            return Response({"error": "Terminal-created admins cannot be modified by UI-created admins."}, status=403)

        def _run():
            mutable_data = request.data.copy() if hasattr(request.data, 'copy') else dict(request.data)
            avatar_file = request.FILES.get('avatar')
            old_avatar = item.avatar.name if getattr(item, 'avatar', None) else ''
            if avatar_file:
                MalwareScannerHelper.verify_image_safety(avatar_file)
                mutable_data['avatar'] = ImageOptimizerHelper.optimize_uploaded_image(avatar_file)
            ser = UserCreateUpdateSerializer(item, data=mutable_data, partial=True)
            if ser.is_valid():
                with transaction.atomic():
                    updated = ser.save()
                    if avatar_file and old_avatar:
                        new_avatar = updated.avatar.name if getattr(updated, 'avatar', None) else ''
                        if new_avatar != old_avatar:
                            transaction.on_commit(lambda name=old_avatar: delete_stale_media_and_thumbnail(name))
                return self._serialize(updated, request), 200
            return ser.errors, 400

        return IdempotencyHelper.execute(request, f"users.update.{pk}", _run)

    def partial_update(self, request, pk=None):
        return self.update(request, pk)

    def destroy(self, request, pk=None):
        item = self.service.get_by_id(pk)
        if not item:
            return Response(status=404)
            
        if getattr(item, 'is_terminal_created', False) and not getattr(request.user, 'is_terminal_created', False):
            return Response({"error": "Terminal-created admins cannot be deleted by UI-created admins."}, status=403)
            
        return Response(status=204) if self.service.delete(pk) else Response(status=404)

    @action(detail=True, methods=["post"], parser_classes=[parsers.MultiPartParser, parsers.FormParser])
    def upload_avatar(self, request, pk=None):
        """Dedicated endpoint to update only the avatar of a user."""
        from django.db import transaction
        from Features.Helpers.idempotency_helper import IdempotencyHelper
        from Features.Helpers.image_optimizer_helper import ImageOptimizerHelper
        from Features.Helpers.media_cleanup_helper import delete_stale_media_and_thumbnail

        if not request.user.is_superuser and str(pk) != str(request.user.id):
            return Response({"error": "Permission denied."}, status=status.HTTP_403_FORBIDDEN)

        item = self.service.get_by_id(pk)
        if not item:
            return Response(status=404)

        if getattr(item, 'is_terminal_created', False) and not getattr(request.user, 'is_terminal_created', False):
            return Response({"error": "Terminal-created admins cannot be modified by UI-created admins."}, status=403)

        def _run():
            avatar_file = request.FILES.get("avatar")
            if not avatar_file:
                return {"error": "No avatar file provided"}, 400

            try:
                MalwareScannerHelper.verify_image_safety(avatar_file)
                optimized_avatar = ImageOptimizerHelper.optimize_uploaded_image(avatar_file)
            except ValidationError as e:
                return {"error": str(e)}, 400

            optimized_avatar.name = f"{uuid.uuid4().hex}.webp"
            old_avatar = item.avatar.name if getattr(item, 'avatar', None) else ''

            with transaction.atomic():
                item.avatar = optimized_avatar
                item.save()
                if old_avatar:
                    new_avatar = item.avatar.name if getattr(item, 'avatar', None) else ''
                    if new_avatar != old_avatar:
                        transaction.on_commit(lambda name=old_avatar: delete_stale_media_and_thumbnail(name))
            return self._serialize(item, request), 200

        return IdempotencyHelper.execute(request, f"users.upload_avatar.{pk}", _run)

    @action(detail=False, methods=["post"])
    def change_password(self, request):
        if not request.user.is_authenticated:
            return Response({"error": "Not authenticated"}, status=401)
        old_password = request.data.get("old_password")
        new_password = request.data.get("new_password")
        if not old_password or not new_password:
            return Response({"error": "Both old and new passwords are required"}, status=400)
        if not request.user.check_password(old_password):
            return Response({"error": "Incorrect old password"}, status=400)
        from django.contrib.auth.password_validation import validate_password
        from django.core.exceptions import ValidationError
        try:
            validate_password(new_password, request.user)
        except ValidationError as e:
            return Response({"error": " ".join(e.messages)}, status=400)
            
        request.user.set_password(new_password)
        request.user.save()
        from django.contrib.auth import update_session_auth_hash
        update_session_auth_hash(request, request.user)
        
        # Send notification email asynchronously
        import threading
        from django.core.mail import send_mail
        from django.conf import settings
        if request.user.email:
            def send_pwd_change():
                try:
                    send_mail(
                        subject="Your password has been changed",
                        message="This is a confirmation that the password for your JRMSU Library account has been changed. If you did not make this change, please contact an administrator immediately.",
                        from_email=settings.DEFAULT_FROM_EMAIL,
                        recipient_list=[request.user.email],
                        fail_silently=True
                    )
                except Exception:
                    pass
            t = threading.Thread(target=send_pwd_change)
            t.daemon = True
            t.start()
                
        return Response({"message": "Password changed successfully"})

    @action(detail=False, methods=["post"])
    def update_profile(self, request):
        """Let the current authenticated user update their own profile fields."""
        if not request.user.is_authenticated:
            return Response({"error": "Not authenticated"}, status=401)

        user = request.user
        allowed_fields = ["first_name", "last_name", "email", "username"]
        updated = False

        for field in allowed_fields:
            value = request.data.get(field)
            if value is not None and value != getattr(user, field):
                # Validate username uniqueness
                if field == "username":
                    if self.service.username_exists_exclude_user(value, user.pk):
                        return Response({"error": "Username already taken"}, status=400)
                # Validate email format and uniqueness
                if field == "email":
                    if value:
                        try:
                            validate_email(value)
                        except DjangoValidationError:
                            return Response({"error": "Enter a valid email address."}, status=400)
                    if self.service.email_exists_exclude_user(value, user.pk):
                        return Response({"error": "this email is already exist try another email."}, status=400)
                setattr(user, field, value)
                updated = True

        if updated:
            user.save()

        return Response(self._serialize(user, request))

    @action(detail=False, methods=["post"], throttle_classes=[PasswordResetRateThrottle, AnonRateThrottle])
    def request_password_reset(self, request):
        email = request.data.get("email")
        if not email or not isinstance(email, str):
            return Response({"error": "Email is required"}, status=400)

        norm_email = email.strip().lower()
        if not norm_email:
            return Response({"error": "Email is required"}, status=400)

        reset_attempt_key = f"reset_attempts_{norm_email}"
        reset_lockout_key = f"reset_lockout_ts_{norm_email}"
        reset_attempts = cache.get(reset_attempt_key, 0)
        if reset_attempts >= 3:
            lockout_start = cache.get(reset_lockout_key, 0)
            elapsed = int(time.time() - lockout_start) if lockout_start else 0
            remaining = max(300 - elapsed, 0)
            remaining_min = remaining // 60
            remaining_sec = remaining % 60
            return Response({"error": f"Too many reset requests. Try again in {remaining_min}m {remaining_sec}s."}, status=429)

        # Increment uniformly regardless of user existence to prevent email-enumeration via 429 side-channel
        new_reset_attempts = reset_attempts + 1
        cache.set(reset_attempt_key, new_reset_attempts, timeout=300)  # 5 minutes cooldown
        if new_reset_attempts >= 3:
            cache.set(reset_lockout_key, time.time(), timeout=300)

        user = self.service.get_by_email(norm_email) or self.service.get_by_email(email.strip())
        if not user:
            return Response({"message": "If that email exists in our system, a reset code has been sent."})

        code = ''.join(secrets.choice(string.digits) for _ in range(8))

        cache_key = f"pwd_reset_{norm_email}"
        cache.set(cache_key, code, timeout=900)  # 15 minutes
        cache.delete(f"pwd_reset_fails_{norm_email}")

        def send_pwd_reset():
            try:
                send_mail(
                    subject="Password Reset Code",
                    message=f"Your password reset code for JRMSU Library Admin Portal is: {code}\n\nThis code is valid for 15 minutes. If you did not request this, please ignore this email.",
                    from_email=settings.DEFAULT_FROM_EMAIL,
                    recipient_list=[user.email],
                    fail_silently=True
                )
            except Exception:
                pass

        t = threading.Thread(target=send_pwd_reset)
        t.daemon = True
        t.start()

        return Response({"message": "If that email exists in our system, a reset code has been sent."})

    @action(detail=False, methods=["post"], throttle_classes=[PasswordResetRateThrottle, AnonRateThrottle])
    def reset_password_with_code(self, request):
        email = request.data.get("email")
        code = request.data.get("code")
        new_password = request.data.get("new_password")

        if not email or not code or not new_password or not isinstance(email, str) or not isinstance(code, str):
            return Response({"error": "Email, code, and new password are required"}, status=400)

        norm_email = email.strip().lower()
        cache_key = f"pwd_reset_{norm_email}"
        fail_key = f"pwd_reset_fails_{norm_email}"

        fails = cache.get(fail_key, 0)
        if fails >= 5:
            cache.delete(cache_key)
            return Response({"error": "Too many invalid reset attempts. Please request a new reset code."}, status=429)

        cached_code = cache.get(cache_key)
        if not cached_code or not hmac.compare_digest(str(cached_code), code.strip()):
            new_fails = fails + 1
            cache.set(fail_key, new_fails, timeout=900)
            if new_fails >= 5:
                cache.delete(cache_key)
            return Response({"error": "Invalid or expired reset code"}, status=400)

        user = self.service.get_by_email(norm_email) or self.service.get_by_email(email.strip())
        if not user:
            # Never leak whether an account exists
            return Response({"error": "Invalid or expired reset code"}, status=400)

        try:
            validate_password(new_password, user)
        except DjangoValidationError as e:
            return Response({"error": " ".join(e.messages)}, status=400)

        user.set_password(new_password)
        user.save()
        cache.delete(cache_key)  # Invalidate code immediately
        cache.delete(fail_key)

        return Response({"message": "Password successfully reset. You can now log in."})
