"""Phase 6E.0B — Focused Release Integrity Hardening Tests (M6 & L2).

Covers:
- L2: Effective PostgreSQL connection parameter resolution (7-configuration matrix):
  1. Explicit isolated TCP loopback host + non-default port.
  2. Explicit private PostgreSQL Unix socket directory via HOST.
  3. Explicit private PostgreSQL Unix socket directory via OPTIONS['host'] with empty HOST
     (plus preserved safe driver options).
  4. Secondary ordinary runtime-role connection via open_verified_secondary_pg_connection
     proving live postmaster & shared-memory advisory-lock contention match.
  5. Missing or ambiguous connection configuration rejection (empty HOST, default :5432,
     system /var/run/postgresql default socket, empty NAME).
  6. Inconsistent or hidden remote target configuration rejection (HOST vs OPTIONS['host'],
     PORT vs OPTIONS['port'], Unix socket + TCP hostaddr, OPTIONS['host'] remote,
     OPTIONS['service'] redirect).
  7. SQLite compatibility (:memory: disposable allowed; protected db.sqlite3 rejected;
     PRODUCTION=True rejected).
- M6: Exact PostgreSQL security preflight inventory validation (32 triggers, 21 trigger
  functions + 9 helper functions = 30 total SECURITY DEFINER functions in quran_core_guard):
  - Clean baseline pass.
  - Missing trigger & missing helper function.
  - Trigger substitution preserving aggregate count=32 (must name missing AND unexpected).
  - Incorrect trigger-to-function association.
  - Disabled trigger.
  - Incorrect timing (AFTER vs BEFORE), event set (missing DELETE), orientation (STATEMENT
    vs ROW), weakened WHEN clause (tgqual IS NOT NULL), and column-scoped UPDATE OF filter.
  - Unexpected EXECUTE privilege grant to PUBLIC or runtime role on helper/trigger function.
  - Incorrect function configuration (SECURITY INVOKER or altered search_path).
  - Incorrect ownership (function or quran_core_guard schema owned by runtime role).
  - Unexpected extra function in quran_core_guard.
"""

from __future__ import annotations

import secrets
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from django.db import connection
from django.test import SimpleTestCase, TestCase, TransactionTestCase, override_settings

from .exceptions import UnsafeDatabaseTargetError
from .safety import (
    assert_disposable_database,
    build_disposable_psycopg_connect_kwargs,
    open_verified_secondary_pg_connection,
    resolve_effective_pg_connection_params,
)
from .services.pg_preflight import (
    EXPECTED_GUARD_FUNCTIONS,
    EXPECTED_GUARD_HELPER_FUNCTION_COUNT,
    EXPECTED_GUARD_TOTAL_FUNCTION_COUNT,
    EXPECTED_GUARD_TRIGGER_COUNT,
    EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT,
    EXPECTED_GUARD_TRIGGERS,
    run_pg_runtime_security_preflight,
)


class L2DatabaseTargetResolutionTests(SimpleTestCase):
    """Exercise all 7 L2 database-target resolution configurations without needing PG DDL."""

    def test_cfg1_explicit_isolated_tcp_nondefault_port(self):
        cfg = {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": "fathaker_test_pg17",
            "USER": "tester",
            "PASSWORD": "pw",
            "HOST": "127.0.0.1",
            "PORT": "55432",
            "OPTIONS": {"connect_timeout": 5, "application_name": "fathaker_6e0b"},
        }
        kwargs = build_disposable_psycopg_connect_kwargs(cfg, require_explicit_disposable_target=True)
        self.assertEqual(kwargs["host"], "127.0.0.1")
        self.assertEqual(kwargs["port"], 55432)
        self.assertEqual(kwargs["dbname"], "fathaker_test_pg17")
        self.assertEqual(kwargs["connect_timeout"], 5)
        self.assertEqual(kwargs["application_name"], "fathaker_6e0b")

    def test_cfg2_explicit_private_unix_socket_in_host(self):
        with tempfile.TemporaryDirectory(prefix="fathaker-pgsock-") as sock_dir:
            cfg = {
                "ENGINE": "django.db.backends.postgresql",
                "NAME": "fathaker_test_pg17",
                "USER": "tester",
                "PASSWORD": "pw",
                "HOST": sock_dir,
                "PORT": "55433",
                "OPTIONS": {"sslmode": "disable"},
            }
            params = resolve_effective_pg_connection_params(cfg, require_explicit_disposable_target=True)
            self.assertEqual(params["transport"], "unix_socket")
            self.assertEqual(params["host"], sock_dir)
            self.assertEqual(params["port"], "55433")
            # sslmode is not applicable to Unix socket transports
            self.assertNotIn("sslmode", params["driver_options"])

    def test_cfg3_private_unix_socket_via_options_with_empty_host(self):
        with tempfile.TemporaryDirectory(prefix="fathaker-pgsock-") as sock_dir:
            cfg = {
                "ENGINE": "django.db.backends.postgresql",
                "NAME": "fathaker_test_pg17",
                "USER": "tester",
                "PASSWORD": "pw",
                "HOST": "",
                "PORT": "",
                "OPTIONS": {
                    "host": sock_dir,
                    "connect_timeout": 3,
                    "application_name": "fathaker_sock_opt",
                },
            }
            kwargs = build_disposable_psycopg_connect_kwargs(cfg, require_explicit_disposable_target=True)
            self.assertEqual(kwargs["host"], sock_dir)
            self.assertNotIn("port", kwargs)
            self.assertEqual(kwargs["connect_timeout"], 3)
            self.assertEqual(kwargs["application_name"], "fathaker_sock_opt")

    def test_cfg5_missing_or_ambiguous_target_rejected(self):
        cases = [
            ("empty name", {"ENGINE": "django.db.backends.postgresql", "NAME": "", "HOST": "127.0.0.1", "PORT": "55432"}),
            ("empty host and empty options", {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "", "PORT": ""}),
            ("tcp without port", {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": ""}),
            ("tcp default 5432", {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": "5432"}),
            ("localhost default 5432", {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "localhost", "PORT": "5432"}),
            ("invalid port", {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": "abc"}),
            ("out of range port", {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": "70000"}),
        ]
        if Path("/var/run/postgresql").is_dir():
            cases.append((
                "system default socket without non-default port",
                {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "/var/run/postgresql", "PORT": ""},
            ))
            cases.append((
                "system default socket with default port 5432",
                {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "/var/run/postgresql", "PORT": "5432"},
            ))
        for label, cfg in cases:
            with self.subTest(case=label):
                with self.assertRaises(UnsafeDatabaseTargetError):
                    resolve_effective_pg_connection_params(cfg, require_explicit_disposable_target=True)

    def test_cfg6_inconsistent_or_hidden_remote_target_rejected(self):
        with tempfile.TemporaryDirectory(prefix="fathaker-pgsock-") as sock_dir:
            cases = [
                (
                    "HOST conflicts with OPTIONS['host']",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": "55432", "OPTIONS": {"host": sock_dir}},
                ),
                (
                    "PORT conflicts with OPTIONS['port']",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": "55432", "OPTIONS": {"port": "55433"}},
                ),
                (
                    "Unix socket combined with TCP hostaddr",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": sock_dir, "PORT": "", "OPTIONS": {"hostaddr": "127.0.0.1"}},
                ),
                (
                    "Hidden remote Neon host in OPTIONS['host']",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "", "PORT": "55432", "OPTIONS": {"host": "ep-prod.eu-central-1.aws.neon.tech"}},
                ),
                (
                    "Hidden remote IP in OPTIONS['hostaddr']",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "", "PORT": "55432", "OPTIONS": {"hostaddr": "203.0.113.10"}},
                ),
                (
                    "Non-existent Unix socket dir",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "/tmp/does-not-exist-fathaker-pgsock-xyz", "PORT": "55432"},
                ),
                (
                    "Redirect service option",
                    {"ENGINE": "django.db.backends.postgresql", "NAME": "db1", "HOST": "127.0.0.1", "PORT": "55432", "OPTIONS": {"service": "prod_neon"}},
                ),
            ]
            for label, cfg in cases:
                with self.subTest(case=label):
                    with self.assertRaises(UnsafeDatabaseTargetError):
                        resolve_effective_pg_connection_params(cfg, require_explicit_disposable_target=False)

    def test_cfg7_sqlite_compatibility_and_production_guard(self):
        fake_mem = mock.MagicMock()
        fake_mem.settings_dict = {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}
        with mock.patch("quran_core.safety.connections", {"default": fake_mem}):
            with override_settings(PRODUCTION=False):
                info = assert_disposable_database("default")
                self.assertEqual(info["engine"], "sqlite3")
                self.assertEqual(info["name"], ":memory:")
            with override_settings(PRODUCTION=True):
                with self.assertRaises(UnsafeDatabaseTargetError):
                    assert_disposable_database("default")

        repo_db = Path(__file__).resolve().parents[2] / "db.sqlite3"
        fake_prot = mock.MagicMock()
        fake_prot.settings_dict = {"ENGINE": "django.db.backends.sqlite3", "NAME": str(repo_db)}
        with mock.patch("quran_core.safety.connections", {"default": fake_prot}):
            with override_settings(PRODUCTION=False):
                with self.assertRaises(UnsafeDatabaseTargetError):
                    assert_disposable_database("default")

    def test_expected_inventory_constants_match_phase6d_contract(self):
        self.assertEqual(EXPECTED_GUARD_TRIGGER_COUNT, 32)
        self.assertEqual(EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT, 21)
        self.assertEqual(EXPECTED_GUARD_HELPER_FUNCTION_COUNT, 9)
        self.assertEqual(EXPECTED_GUARD_TOTAL_FUNCTION_COUNT, 30)
        self.assertEqual(len(EXPECTED_GUARD_TRIGGERS), 32)
        self.assertEqual(len(EXPECTED_GUARD_FUNCTIONS), 30)
        self.assertEqual(sum(1 for _a, r in EXPECTED_GUARD_FUNCTIONS.values() if r == "trigger"), 21)
        self.assertEqual(sum(1 for _a, r in EXPECTED_GUARD_FUNCTIONS.values() if r == "boolean"), 9)


@unittest.skipUnless(connection.vendor == "postgresql", "Requires isolated disposable PostgreSQL 17")
class M6AndL2LivePostgreSQLTests(TransactionTestCase):
    """Live PostgreSQL 17 adversarial tests for M6 exact inventory and L2 secondary identity proof."""

    def _provision_temp_runtime_role(self, db_name: str):
        suffix = secrets.token_hex(4)
        role_name = f"fathaker_6e0b_rt_{suffix}"
        role_pw = f"pw_{secrets.token_hex(12)}"
        with connection.cursor() as cur:
            cur.execute(
                f"""
                CREATE ROLE {role_name} LOGIN PASSWORD %s
                  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
                REVOKE TEMP ON DATABASE "{db_name}" FROM PUBLIC;
                REVOKE CREATE ON SCHEMA public FROM PUBLIC;
                REVOKE ALL ON SCHEMA quran_core_guard FROM PUBLIC;
                GRANT CONNECT ON DATABASE "{db_name}" TO {role_name};
                GRANT USAGE ON SCHEMA public TO {role_name};
                GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {role_name};
                GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {role_name};
                """,
                [role_pw],
            )
        return role_name, role_pw

    def _drop_temp_runtime_role(self, db_name: str, role_name: str):
        with connection.cursor() as cur:
            cur.execute(
                f"""
                REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM {role_name};
                REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM {role_name};
                REVOKE USAGE ON SCHEMA public FROM {role_name};
                REVOKE ALL PRIVILEGES ON DATABASE "{db_name}" FROM {role_name};
                DROP ROLE IF EXISTS {role_name};
                """
            )

    def _preflight_codes(self, role_name: str) -> tuple[bool, set[str], dict[str, int]]:
        report = run_pg_runtime_security_preflight(db_connection=connection, runtime_role=role_name)
        return report.passed, {f.code for f in report.findings}, report.catalog_counts

    def test_l2_cfg4_live_secondary_runtime_connection_identity_proof(self):
        db_name = connection.settings_dict["NAME"]
        role_name, role_pw = self._provision_temp_runtime_role(db_name)
        try:
            with open_verified_secondary_pg_connection(
                primary_connection=connection,
                user=role_name,
                password=role_pw,
                autocommit=True,
            ) as sec_conn:
                with sec_conn.cursor() as cur:
                    cur.execute("SELECT current_user, current_database()")
                    u, d = cur.fetchone()
                    self.assertEqual(u, role_name)
                    self.assertEqual(d, db_name)
        finally:
            self._drop_temp_runtime_role(db_name, role_name)

    def test_l2_cfg4_rejects_non_matching_cluster_advisory_lock_response(self):
        import psycopg

        db_name = connection.settings_dict["NAME"]
        role_name, role_pw = self._provision_temp_runtime_role(db_name)
        real_connect = psycopg.connect

        class _FakeCursor:
            def __init__(self, real_cur):
                self._real = real_cur
                self._last_sql = ""

            def __enter__(self):
                self._real.__enter__()
                return self

            def __exit__(self, *exc):
                return self._real.__exit__(*exc)

            def execute(self, sql, params=None):
                self._last_sql = sql
                return self._real.execute(sql, params)

            def fetchone(self):
                row = self._real.fetchone()
                # Simulate accidentally connecting to a DIFFERENT postmaster where lock is NOT held!
                if "pg_try_advisory_lock" in self._last_sql:
                    return (True,)
                return row

        class _FakeConn:
            def __init__(self, real_conn):
                self._real = real_conn

            def cursor(self):
                return _FakeCursor(self._real.cursor())

            def close(self):
                return self._real.close()

            def commit(self):
                return self._real.commit()

        try:
            with mock.patch(
                "psycopg.connect",
                side_effect=lambda *a, **kw: _FakeConn(real_connect(*a, **kw)),
            ):
                with self.assertRaises(UnsafeDatabaseTargetError):
                    open_verified_secondary_pg_connection(
                        primary_connection=connection,
                        user=role_name,
                        password=role_pw,
                        autocommit=True,
                    )
        finally:
            self._drop_temp_runtime_role(db_name, role_name)

    def test_m6_exact_inventory_passes_and_catches_all_misconfigurations(self):
        db_name = connection.settings_dict["NAME"]
        role_name, _role_pw = self._provision_temp_runtime_role(db_name)
        try:
            # Baseline clean pass
            passed, codes, counts = self._preflight_codes(role_name)
            self.assertTrue(passed, f"Expected clean baseline pass, got codes={codes}")
            self.assertEqual(counts["guardTriggersTotal"], 32)
            self.assertEqual(counts["guardTriggersEnabled"], 32)
            self.assertEqual(counts["guardFunctionsTotal"], 30)
            self.assertEqual(counts["guardTriggerFunctions"], 21)
            self.assertEqual(counts["guardHelperFunctions"], 9)
            self.assertEqual(counts["legacyPublicFunctions"], 0)

            def _run_in_rolled_back_tx(ddl: str, expected_code: str, subtest_label: str):
                with self.subTest(misconfig=subtest_label):
                    with connection.cursor() as cur:
                        cur.execute("BEGIN")
                        try:
                            cur.execute(ddl)
                            rep = run_pg_runtime_security_preflight(
                                db_connection=connection, runtime_role=role_name
                            )
                            self.assertFalse(rep.passed, f"{subtest_label} unexpectedly passed preflight")
                            rep_codes = {f.code for f in rep.findings}
                            self.assertIn(expected_code, rep_codes, f"Expected {expected_code}, got {rep_codes}")
                        finally:
                            cur.execute("ROLLBACK")

            # 1. Missing trigger
            _run_in_rolled_back_tx(
                "DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile",
                "GUARD_TRIGGER_INVENTORY_MISMATCH",
                "missing_trigger",
            )
            # 2. Substituted trigger preserving aggregate count = 32
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile;
                CREATE TRIGGER trg_qc_guard_unexpected
                  BEFORE UPDATE ON public.quran_core_assetfile
                  FOR EACH ROW EXECUTE FUNCTION quran_core_guard.guard_assetfile();
                """,
                "GUARD_TRIGGER_INVENTORY_MISMATCH",
                "substituted_trigger_same_count_32",
            )
            # 3. Wrong function association on trigger
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile;
                CREATE TRIGGER trg_qc_guard_assetfile
                  BEFORE INSERT OR UPDATE OR DELETE ON public.quran_core_assetfile
                  FOR EACH ROW EXECUTE FUNCTION quran_core_guard.guard_assetpack();
                """,
                "GUARD_TRIGGER_CONFIG_MISMATCH",
                "wrong_function_association",
            )
            # 4. Disabled trigger
            _run_in_rolled_back_tx(
                "ALTER TABLE public.quran_core_contentrelease DISABLE TRIGGER trg_qc_guard_contentrelease",
                "GUARD_TRIGGER_DISABLED_OR_WRONG_SCHEMA",
                "disabled_trigger",
            )
            # 5. Wrong timing (AFTER instead of BEFORE)
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile;
                CREATE TRIGGER trg_qc_guard_assetfile
                  AFTER INSERT OR UPDATE OR DELETE ON public.quran_core_assetfile
                  FOR EACH ROW EXECUTE FUNCTION quran_core_guard.guard_assetfile();
                """,
                "GUARD_TRIGGER_CONFIG_MISMATCH",
                "wrong_timing_after",
            )
            # 6. Wrong event set (missing DELETE)
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile;
                CREATE TRIGGER trg_qc_guard_assetfile
                  BEFORE INSERT OR UPDATE ON public.quran_core_assetfile
                  FOR EACH ROW EXECUTE FUNCTION quran_core_guard.guard_assetfile();
                """,
                "GUARD_TRIGGER_CONFIG_MISMATCH",
                "wrong_events_missing_delete",
            )
            # 7. Statement-level trigger instead of ROW
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile;
                CREATE TRIGGER trg_qc_guard_assetfile
                  BEFORE INSERT OR UPDATE OR DELETE ON public.quran_core_assetfile
                  FOR EACH STATEMENT EXECUTE FUNCTION quran_core_guard.guard_assetfile();
                """,
                "GUARD_TRIGGER_CONFIG_MISMATCH",
                "wrong_orientation_statement",
            )
            # 8. Weakened WHEN clause (tgqual IS NOT NULL)
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_assetfile ON public.quran_core_assetfile;
                CREATE TRIGGER trg_qc_guard_assetfile
                  BEFORE INSERT OR UPDATE OR DELETE ON public.quran_core_assetfile
                  FOR EACH ROW WHEN (false) EXECUTE FUNCTION quran_core_guard.guard_assetfile();
                """,
                "GUARD_TRIGGER_CONFIG_MISMATCH",
                "weakened_when_clause",
            )
            # 9. Weakened column-scoped UPDATE OF filter (cardinality(tgattr) > 0)
            _run_in_rolled_back_tx(
                """
                DROP TRIGGER trg_qc_guard_scriptfontcompatibility ON public.quran_core_scriptfontcompatibility;
                CREATE TRIGGER trg_qc_guard_scriptfontcompatibility
                  BEFORE UPDATE OF id ON public.quran_core_scriptfontcompatibility
                  FOR EACH ROW EXECUTE FUNCTION quran_core_guard.guard_scriptfontcompatibility();
                """,
                "GUARD_TRIGGER_CONFIG_MISMATCH",
                "column_scoped_trigger",
            )
            # 10. Unexpected helper function EXECUTE grant to PUBLIC
            _run_in_rolled_back_tx(
                "GRANT EXECUTE ON FUNCTION quran_core_guard.is_locked_status(text) TO PUBLIC",
                "PUBLIC_CAN_EXECUTE_GUARD_FUNCTIONS",
                "helper_exec_public",
            )
            # 11. Unexpected helper function EXECUTE grant to runtime role
            _run_in_rolled_back_tx(
                f"GRANT EXECUTE ON FUNCTION quran_core_guard.is_locked_status(text) TO {role_name}",
                "RUNTIME_ROLE_CAN_EXECUTE_GUARD_FUNCTIONS",
                "helper_exec_runtime_role",
            )
            # 12. SECURITY INVOKER instead of SECURITY DEFINER
            _run_in_rolled_back_tx(
                "ALTER FUNCTION quran_core_guard.is_locked_status(text) SECURITY INVOKER",
                "GUARD_FUNCTION_CONFIG_INVALID",
                "function_security_invoker",
            )
            # 13. Altered search_path
            _run_in_rolled_back_tx(
                "ALTER FUNCTION quran_core_guard.is_locked_status(text) SET search_path = public, pg_temp",
                "GUARD_FUNCTION_CONFIG_INVALID",
                "function_altered_search_path",
            )
            # 14. Missing helper function
            _run_in_rolled_back_tx(
                "DROP FUNCTION quran_core_guard.is_locked_status(text) CASCADE",
                "GUARD_FUNCTION_INVENTORY_MISMATCH",
                "missing_helper_function",
            )
            # 15. Unexpected extra function in quran_core_guard
            _run_in_rolled_back_tx(
                """
                CREATE FUNCTION quran_core_guard.extra_unexpected() RETURNS boolean
                  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
                  AS $$ SELECT true $$;
                REVOKE ALL ON FUNCTION quran_core_guard.extra_unexpected() FROM PUBLIC;
                """,
                "GUARD_FUNCTION_INVENTORY_MISMATCH",
                "unexpected_extra_function",
            )
            # 16. Function owned by runtime role
            _run_in_rolled_back_tx(
                f"ALTER FUNCTION quran_core_guard.is_locked_status(text) OWNER TO {role_name}",
                "RUNTIME_ROLE_OWNS_GUARD_FUNCTIONS",
                "function_owned_by_runtime_role",
            )
            # 17. Guard schema owned by runtime role
            _run_in_rolled_back_tx(
                f"ALTER SCHEMA quran_core_guard OWNER TO {role_name}",
                "RUNTIME_ROLE_OWNS_GUARD_SCHEMA",
                "guard_schema_owned_by_runtime_role",
            )

            # Confirm catalog is still 100% intact after all rolled-back misconfiguration checks
            passed_after, codes_after, counts_after = self._preflight_codes(role_name)
            self.assertTrue(passed_after, f"Catalog not clean after rollbacks: {codes_after}")
            self.assertEqual(counts_after["guardTriggersEnabled"], 32)
            self.assertEqual(counts_after["guardFunctionsTotal"], 30)
        finally:
            self._drop_temp_runtime_role(db_name, role_name)
