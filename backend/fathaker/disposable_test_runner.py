"""Test runner that pins PostgreSQL to a proven disposable target before Django creates a test database."""

from django.db import connections
from django.test.runner import DiscoverRunner

from quran_core.safety import pin_disposable_pg_connection


class DisposableDatabaseTestRunner(DiscoverRunner):
    """Django connects, and creates or drops databases, only inside setup_databases() or later."""

    def setup_databases(self, **kwargs):
        aliases = kwargs.get("aliases")
        for alias in connections:
            if (aliases is None or alias in aliases) and connections[alias].vendor == "postgresql":
                pin_disposable_pg_connection(alias)
        return super().setup_databases(**kwargs)
