# [Layer: Management/Commands] -- validate_prod_env.py
import os

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

INSECURE_SECRET_MARKERS = (
    "replace-this",
    "changeme",
    "change-me",
    "your-secret",
    "insecure",
)


class Command(BaseCommand):
    help = "Validate production .env settings (ALLOWED_HOSTS, SECRET_KEY, DEBUG, DB_ENGINE)."

    def handle(self, *args, **options):
        errors = []

        debug = os.environ.get("DEBUG", "False").strip().lower() in ("true", "1", "yes")
        secret_key = (os.environ.get("SECRET_KEY") or os.environ.get("DJANGO_SECRET_KEY") or "").strip()
        raw_hosts = os.environ.get("ALLOWED_HOSTS", "")
        hosts = [h.strip() for h in raw_hosts.split(",") if h.strip()]

        raw_db_engine = os.environ.get("DB_ENGINE", "").strip().lower()
        effective_db_engine = raw_db_engine or str(
            settings.DATABASES.get("default", {}).get("ENGINE", "")
        ).strip().lower()

        if debug:
            errors.append("DEBUG must be False in production.")

        secret_lower = secret_key.lower()
        if (
            not secret_key
            or secret_key.startswith("django-insecure-")
            or any(marker in secret_lower for marker in INSECURE_SECRET_MARKERS)
            or len(secret_key) < 32
        ):
            errors.append(
                "SECRET_KEY is missing, uses a default/placeholder value, or is shorter than 32 characters."
            )

        if not hosts:
            errors.append("ALLOWED_HOSTS must not be empty in production.")
        elif "*" in hosts and not debug:
            errors.append("ALLOWED_HOSTS must not contain wildcard '*' when DEBUG=False.")
        elif "*" in hosts:
            errors.append("ALLOWED_HOSTS must not contain wildcard '*' in production.")

        if "sqlite" in effective_db_engine:
            errors.append("DB_ENGINE must not be sqlite in production.")

        if errors:
            raise CommandError("Production environment validation failed:\n - " + "\n - ".join(errors))

        self.stdout.write(self.style.SUCCESS("Production environment validation passed."))
