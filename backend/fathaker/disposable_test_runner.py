"""Test runner that proves a PostgreSQL target is disposable before Django creates a test database."""

from django.db import connections
from django.test.runner import DiscoverRunner

from quran_core.safety import assert_disposable_database, assert_provisioned_disposable_pg_target


class DisposableDatabaseTestRunner(DiscoverRunner):
    """Django connects, and creates or drops databases, only inside setup_databases()."""

    def setup_databases(self, **kwargs):
        aliases = kwargs.get("aliases")
        for alias in connections:
            if (aliases is None or alias in aliases) and connections[alias].vendor == "postgresql":
                assert_disposable_database(alias)
                assert_provisioned_disposable_pg_target(using=alias)
        return super().setup_databases(**kwargs)
