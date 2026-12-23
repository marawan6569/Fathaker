"""Phase 6E.0B — Focused Release Integrity Hardening Tests (M6 & L2).

Every refusal is asserted by its exact code, next to an accepted control configuration. Covers:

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
  Also: libpq environment variables, shared or aliased socket directories, lists of endpoints,
  and the explicit declaration of the disposable server.
- M6: The complete expected maps against the DDL of migration 0008, without a database.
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
  - Names that only match a prefix when `_` is read as a wildcard.
"""

from __future__ import annotations

import os
import re
import secrets
import tempfile
import unittest
from importlib import import_module
from pathlib import Path
from unittest import mock

import dj_database_url
from django.db import connection
from django.test import SimpleTestCase, TransactionTestCase, override_settings

from .exceptions import UnsafeDatabaseTargetError
from .safety import (
    AMBIENT_PG_TARGET_ENV,
    DISPOSABLE_PG_TARGET_ENV,
    assert_disposable_database,
    assert_pinned_disposable_pg_connection,
    assert_provisioned_disposable_pg_target,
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


PG_ENGINE = "django.db.backends.postgresql"


def _tcp_target(**changes):
    return {
        "ENGINE": PG_ENGINE,
        "NAME": "fathaker_test_pg17",
        "USER": "tester",
        "PASSWORD": "pw",
        "HOST": "127.0.0.1",
        "PORT": "55432",
        **changes,
    }


class L2DatabaseTargetResolutionTests(SimpleTestCase):
    """Exercise the L2 database-target resolution configurations without opening any connection."""

    def setUp(self):
        # libpq's own variables must not leak in from the shell that runs the suite, and nothing in
        # this class may reach a server, whatever a broken guard would let through.
        clean = {k: v for k, v in os.environ.items() if k not in AMBIENT_PG_TARGET_ENV}
        clean.pop(DISPOSABLE_PG_TARGET_ENV, None)
        self.enterContext(mock.patch.dict(os.environ, clean, clear=True))
        self.connect = self.enterContext(mock.patch("psycopg.connect", side_effect=AssertionError("connected")))
        self.addCleanup(lambda: self.assertFalse(self.connect.called))

    def _private_dir(self):
        return os.path.realpath(self.enterContext(tempfile.TemporaryDirectory(prefix="fathaker-pgsock-")))

    def assertRefused(self, code, cfg, *, strict, valid=None):
        """The valid configuration passes, and the one under test is refused for exactly this reason."""
        resolve_effective_pg_connection_params(
            valid or _tcp_target(), require_explicit_disposable_target=strict
        )
        with self.assertRaises(UnsafeDatabaseTargetError) as caught:
            resolve_effective_pg_connection_params(cfg, require_explicit_disposable_target=strict)
        self.assertEqual(caught.exception.code, code, str(caught.exception))

    def test_cfg1_explicit_isolated_tcp_nondefault_port(self):
        cfg = _tcp_target(OPTIONS={"connect_timeout": 5, "application_name": "fathaker_6e0b"})
        kwargs = build_disposable_psycopg_connect_kwargs(cfg, require_explicit_disposable_target=True)
        self.assertEqual(kwargs["host"], "127.0.0.1")
        self.assertEqual(kwargs["port"], 55432)
        self.assertEqual(kwargs["dbname"], "fathaker_test_pg17")
        self.assertEqual(kwargs["user"], "tester")
        self.assertEqual(kwargs["connect_timeout"], 5)
        self.assertEqual(kwargs["application_name"], "fathaker_6e0b")

    def test_cfg2_explicit_private_unix_socket_in_host(self):
        sock_dir = self._private_dir()
        cfg = _tcp_target(HOST=sock_dir, PORT="55433", OPTIONS={"sslmode": "disable"})
        params = resolve_effective_pg_connection_params(cfg, require_explicit_disposable_target=True)
        self.assertEqual(params["transport"], "unix_socket")
        self.assertEqual(params["host"], sock_dir)
        self.assertEqual(params["port"], "55433")
        # sslmode is not applicable to Unix socket transports
        self.assertNotIn("sslmode", params["driver_options"])

    def test_cfg3_private_unix_socket_via_options_with_empty_host(self):
        sock_dir = self._private_dir()
        cfg = _tcp_target(
            HOST="",
            PORT="",
            OPTIONS={"host": sock_dir, "connect_timeout": 3, "application_name": "fathaker_sock_opt"},
        )
        kwargs = build_disposable_psycopg_connect_kwargs(cfg, require_explicit_disposable_target=True)
        self.assertEqual(kwargs["host"], sock_dir)
        # The port names the socket file. Leaving it out would hand the choice back to libpq, so the
        # default it would have used is now always passed explicitly.
        self.assertEqual(kwargs["port"], 5432)
        self.assertEqual(kwargs["connect_timeout"], 3)
        self.assertEqual(kwargs["application_name"], "fathaker_sock_opt")

    def test_supported_database_url_forms_resolve_to_one_explicit_endpoint(self):
        sock_dir = self._private_dir()
        quoted = sock_dir.replace("/", "%2F")
        for url, endpoint in (
            ("postgresql://tester:pw@127.0.0.1:55432/db", "127.0.0.1:55432"),
            ("postgresql://tester:pw@[::1]:55432/db", "[::1]:55432"),
            ("postgresql://tester:pw@localhost:55432/db?hostaddr=127.0.0.1", "127.0.0.1:55432"),
            (f"postgresql://tester:pw@{quoted}:55433/db", f"{sock_dir}:55433"),
            (f"postgresql://tester:pw@/db?host={sock_dir}&port=55433", f"{sock_dir}:55433"),
        ):
            with self.subTest(url=url):
                cfg = dj_database_url.parse(url)
                params = resolve_effective_pg_connection_params(cfg, require_explicit_disposable_target=True)
                self.assertEqual(params["endpoint"], endpoint)
                kwargs = build_disposable_psycopg_connect_kwargs(cfg)
                self.assertLessEqual({"host", "port", "dbname", "user"}, kwargs.keys())

    def test_cfg5_missing_or_ambiguous_target_rejected(self):
        default = "DEFAULT_OR_AMBIGUOUS_TARGET"
        for label, changes, code in (
            ("empty name", {"NAME": ""}, "EMPTY_DATABASE_NAME"),
            ("empty host and empty options", {"HOST": "", "PORT": ""}, default),
            ("empty host with a port", {"HOST": ""}, default),
            ("hostaddr without a host", {"HOST": "", "OPTIONS": {"hostaddr": "127.0.0.1"}}, default),
            ("tcp without port", {"PORT": ""}, default),
            ("tcp default 5432", {"PORT": "5432"}, default),
            ("tcp default 5432 in OPTIONS", {"PORT": "", "OPTIONS": {"port": 5432}}, default),
            ("localhost default 5432", {"HOST": "localhost", "PORT": "5432"}, default),
            ("localhost names two addresses", {"HOST": "localhost"}, "AMBIGUOUS_HOSTNAME"),
            ("invalid port", {"PORT": "abc"}, "INVALID_PORT"),
            ("out of range port", {"PORT": "70000"}, "INVALID_PORT"),
            ("no role", {"USER": ""}, "MISSING_ROLE"),
            ("role switched after login", {"OPTIONS": {"assume_role": "postgres"}}, "UNSUPPORTED_OPTION"),
            ("connection pool", {"OPTIONS": {"pool": True}}, "UNSUPPORTED_OPTION"),
        ):
            with self.subTest(case=label):
                self.assertRefused(code, _tcp_target(**changes), strict=True)

    def test_shared_socket_directories_are_rejected_under_any_name(self):
        private = self._private_dir()
        valid = _tcp_target(HOST=private, PORT="55433")
        alias = Path(private) / "alias"
        alias.symlink_to(tempfile.gettempdir())
        group_writable = Path(private) / "group"
        group_writable.mkdir()
        group_writable.chmod(0o770)
        shared = [tempfile.gettempdir(), str(alias), str(group_writable)]
        shared += [d for d in ("/var/run/postgresql", "/run/postgresql") if Path(d).is_dir()]
        for host in shared:
            for port in ("55433", ""):
                with self.subTest(host=host, port=port):
                    cfg = _tcp_target(HOST=host, PORT=port)
                    self.assertRefused("SHARED_SOCKET_DIRECTORY", cfg, strict=True, valid=valid)

        # The system directory is refused by name too, so its owner cannot use it by accident.
        with mock.patch("quran_core.safety.SYSTEM_DEFAULT_PG_SOCKET_DIRS", {private}):
            with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                resolve_effective_pg_connection_params(valid, require_explicit_disposable_target=True)
        self.assertEqual(caught.exception.code, "SHARED_SOCKET_DIRECTORY")

        # An alias of a private directory is accepted, and only its real path is used.
        named = Path(self._private_dir()) / "named"
        named.symlink_to(private)
        params = resolve_effective_pg_connection_params(
            _tcp_target(HOST=str(named), PORT="55433"), require_explicit_disposable_target=True
        )
        self.assertEqual(params["host"], private)

    def test_cfg6_inconsistent_or_hidden_remote_target_rejected(self):
        sock_dir = self._private_dir()
        remote = "ep-prod.eu-central-1.aws.neon.tech"
        for label, changes, code in (
            ("HOST conflicts with OPTIONS['host']", {"OPTIONS": {"host": sock_dir}}, "CONFLICTING_HOST"),
            ("PORT conflicts with OPTIONS['port']", {"OPTIONS": {"port": "55433"}}, "CONFLICTING_PORT"),
            ("Unix socket combined with TCP hostaddr", {"HOST": sock_dir, "PORT": "", "OPTIONS": {"hostaddr": "127.0.0.1"}}, "CONFLICTING_HOSTADDR"),
            ("Two loopback addresses", {"OPTIONS": {"hostaddr": "::1"}}, "CONFLICTING_HOSTADDR"),
            ("Remote host", {"HOST": remote}, "NON_LOCAL_HOST"),
            ("Hidden remote Neon host in OPTIONS['host']", {"HOST": "", "OPTIONS": {"host": remote}}, "NON_LOCAL_HOST"),
            ("Hidden remote IP in OPTIONS['hostaddr']", {"HOST": "", "OPTIONS": {"hostaddr": "203.0.113.10"}}, "NON_LOCAL_HOSTADDR"),
            ("Remote hostaddr behind a loopback host", {"OPTIONS": {"hostaddr": "203.0.113.10"}}, "NON_LOCAL_HOSTADDR"),
            ("Non-existent Unix socket dir", {"HOST": f"{sock_dir}/missing"}, "INVALID_SOCKET_DIRECTORY"),
            ("Traversal in the socket path", {"HOST": f"{sock_dir}/../"}, "INVALID_SOCKET_DIRECTORY"),
            ("Two hosts", {"HOST": "127.0.0.1,::1"}, "MULTIPLE_ENDPOINTS"),
            ("Two hosts in OPTIONS", {"HOST": "", "OPTIONS": {"host": f"127.0.0.1,{remote}"}}, "MULTIPLE_ENDPOINTS"),
            ("Two addresses", {"OPTIONS": {"hostaddr": "127.0.0.1,203.0.113.10"}}, "MULTIPLE_ENDPOINTS"),
            ("Two ports", {"PORT": "55432,5432"}, "MULTIPLE_ENDPOINTS"),
            ("Redirect service option", {"OPTIONS": {"service": "prod_neon"}}, "FORBIDDEN_OPTION"),
            ("Nested connection string", {"OPTIONS": {"conninfo": f"host={remote}"}}, "FORBIDDEN_OPTION"),
            ("Second database name", {"OPTIONS": {"dbname": "other"}}, "FORBIDDEN_OPTION"),
            ("Second role", {"OPTIONS": {"user": "postgres"}}, "FORBIDDEN_OPTION"),
            ("OPTIONS is not a mapping", {"OPTIONS": ["host"]}, "INVALID_OPTIONS"),
            ("Another engine", {"ENGINE": "django.db.backends.mysql"}, "NOT_POSTGRESQL"),
        ):
            for strict in (False, True):
                with self.subTest(case=label, strict=strict):
                    self.assertRefused(code, _tcp_target(**changes), strict=strict)

    def test_libpq_environment_cannot_change_the_target(self):
        for name in AMBIENT_PG_TARGET_ENV:
            for strict in (False, True):
                with self.subTest(variable=name, strict=strict):
                    resolve_effective_pg_connection_params(
                        _tcp_target(), require_explicit_disposable_target=strict
                    )
                    with mock.patch.dict(os.environ, {name: "203.0.113.10"}):
                        with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                            resolve_effective_pg_connection_params(
                                _tcp_target(), require_explicit_disposable_target=strict
                            )
                    self.assertEqual(caught.exception.code, "AMBIENT_LIBPQ_TARGET")
                    self.assertIn(name, str(caught.exception))

        # The installed libpq decides which variables exist, so ask it.
        from psycopg import pq

        decides_the_target = {
            "dbname", "host", "hostaddr", "load_balance_hosts", "options", "port", "service",
            "servicefile", "target_session_attrs", "user",
        }
        known = {
            option.envvar.decode()
            for option in pq.Conninfo.get_defaults()
            if option.envvar and option.keyword.decode() in decides_the_target
        }
        self.assertIn("PGHOSTADDR", known)
        self.assertLessEqual(known, set(AMBIENT_PG_TARGET_ENV))

    def test_only_a_declared_server_may_be_destroyed(self):
        sock_dir = self._private_dir()
        socket_target = _tcp_target(HOST=sock_dir, PORT="55433")
        for cfg, endpoint in ((_tcp_target(), "127.0.0.1:55432"), (socket_target, f"{sock_dir}:55433")):
            for declared, code in (
                (None, "DISPOSABLE_TARGET_NOT_DECLARED"),
                ("", "DISPOSABLE_TARGET_NOT_DECLARED"),
                ("127.0.0.1:55431", "DISPOSABLE_TARGET_MISMATCH"),
                ("55432", "DISPOSABLE_TARGET_MISMATCH"),
                (endpoint, None),
            ):
                env = {} if declared is None else {DISPOSABLE_PG_TARGET_ENV: declared}
                with self.subTest(endpoint=endpoint, declared=declared), mock.patch.dict(os.environ, env):
                    if code is None:
                        self.assertEqual(assert_provisioned_disposable_pg_target(cfg)["endpoint"], endpoint)
                        continue
                    with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                        assert_provisioned_disposable_pg_target(cfg)
                    self.assertEqual(caught.exception.code, code)

        # Declaring the default server does not make it acceptable.
        with mock.patch.dict(os.environ, {DISPOSABLE_PG_TARGET_ENV: "127.0.0.1:5432"}):
            with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                assert_provisioned_disposable_pg_target(_tcp_target(PORT="5432"))
        self.assertEqual(caught.exception.code, "DEFAULT_OR_AMBIGUOUS_TARGET")

    def test_secondary_connection_needs_the_declaration_before_it_uses_the_primary(self):
        primary = mock.MagicMock(alias="default", settings_dict=_tcp_target())
        with mock.patch("quran_core.safety.connections", {"default": primary}):
            with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                open_verified_secondary_pg_connection(primary_connection=primary, user="rt", password="pw")
        self.assertEqual(caught.exception.code, "DISPOSABLE_TARGET_NOT_DECLARED")
        primary.cursor.assert_not_called()

    def test_cfg7_sqlite_compatibility_and_production_guard(self):
        fake_mem = mock.MagicMock()
        fake_mem.settings_dict = {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}
        with mock.patch("quran_core.safety.connections", {"default": fake_mem}):
            with override_settings(PRODUCTION=False):
                info = assert_disposable_database("default")
                self.assertEqual(info["engine"], "sqlite3")
                self.assertEqual(info["name"], ":memory:")
            with override_settings(PRODUCTION=True):
                with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                    assert_disposable_database("default")
                self.assertEqual(caught.exception.code, "PRODUCTION_MODE")

        repo_db = Path(__file__).resolve().parents[2] / "db.sqlite3"
        fake_prot = mock.MagicMock()
        fake_prot.settings_dict = {"ENGINE": "django.db.backends.sqlite3", "NAME": str(repo_db)}
        with mock.patch("quran_core.safety.connections", {"default": fake_prot}):
            with override_settings(PRODUCTION=False):
                with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                    assert_disposable_database("default")
                self.assertEqual(caught.exception.code, "PROTECTED_SQLITE")

        other = mock.MagicMock(settings_dict={"ENGINE": "django.db.backends.mysql", "NAME": "test_db"})
        with mock.patch("quran_core.safety.connections", {"default": other}), override_settings(PRODUCTION=False):
            with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                assert_disposable_database("default")
        self.assertEqual(caught.exception.code, "UNSUPPORTED_ENGINE")


def _parse_guard_ddl(sql: str):
    """Read triggers and functions out of migration DDL in the form the expected maps use."""
    functions = {}
    for name, args, returns in re.findall(
        r'CREATE OR REPLACE FUNCTION "quran_core_guard"\."(\w+)"\(([^)]*)\)\s+RETURNS (\w+)', sql
    ):
        # PostgreSQL leaves defaults out of a function's identity arguments.
        args = re.sub(r"\s+DEFAULT\s+\w+", "", args).lower()
        functions[name] = (args, returns.lower())
    triggers = {}
    for name, timing, events, table, function in re.findall(
        r'CREATE TRIGGER (\w+)\s+(BEFORE|AFTER) ([A-Z ]+?) ON "public"\."(\w+)"\s+'
        r'FOR EACH ROW EXECUTE FUNCTION "quran_core_guard"\."(\w+)"\(\);',
        sql,
    ):
        triggers[(table, name)] = (function, timing, tuple(sorted(events.split(" OR "))))
    return triggers, functions


class M6MigrationInventoryTests(SimpleTestCase):
    """Compare the preflight's complete expected maps with the DDL of migration 0008, offline."""

    def setUp(self):
        migration = import_module("quran_core.migrations.0008_phase6c_pg_immutability_hardening")
        self.sql = migration._build_forward_sql("public")

    def test_expected_inventory_constants_match_phase6d_contract(self):
        self.assertEqual(EXPECTED_GUARD_TRIGGER_COUNT, 32)
        self.assertEqual(EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT, 21)
        self.assertEqual(EXPECTED_GUARD_HELPER_FUNCTION_COUNT, 9)
        self.assertEqual(EXPECTED_GUARD_TOTAL_FUNCTION_COUNT, 30)
        self.assertEqual(len(EXPECTED_GUARD_TRIGGERS), 32)
        self.assertEqual(len(EXPECTED_GUARD_FUNCTIONS), 30)
        self.assertEqual(sum(1 for _a, r in EXPECTED_GUARD_FUNCTIONS.values() if r == "trigger"), 21)
        self.assertEqual(sum(1 for _a, r in EXPECTED_GUARD_FUNCTIONS.values() if r == "boolean"), 9)

    def test_complete_expected_maps_equal_migration_0008(self):
        triggers, functions = _parse_guard_ddl(self.sql)
        # A statement the parser cannot read would otherwise just be missing from both sides.
        self.assertEqual(len(re.findall(r"^\s*CREATE\b.*\bTRIGGER\b", self.sql, re.M)), len(triggers))
        self.assertEqual(len(re.findall(r"^\s*CREATE\b.*\bFUNCTION\b", self.sql, re.M)), len(functions))
        self.assertEqual(triggers, EXPECTED_GUARD_TRIGGERS)
        self.assertEqual(functions, EXPECTED_GUARD_FUNCTIONS)

    def test_comparison_notices_every_kind_of_drift(self):
        trigger = (
            'CREATE TRIGGER trg_qc_guard_assetfile\n    BEFORE INSERT OR UPDATE OR DELETE ON '
            '"public"."quran_core_assetfile"\n    FOR EACH ROW EXECUTE FUNCTION '
            '"quran_core_guard"."guard_assetfile"();'
        )
        helper = '"quran_core_guard"."is_locked_status"(p_status TEXT)\nRETURNS BOOLEAN'
        for label, old, new in (
            ("trigger removed", trigger, ""),
            ("trigger renamed", trigger, trigger.replace("trg_qc_guard_assetfile", "trg_qc_guard_other")),
            ("table changed", trigger, trigger.replace("quran_core_assetfile", "quran_core_assetpack")),
            ("timing changed", trigger, trigger.replace("BEFORE", "AFTER")),
            ("event dropped", trigger, trigger.replace(" OR DELETE", "")),
            ("function swapped", trigger, trigger.replace("guard_assetfile", "guard_assetpack")),
            ("argument type changed", helper, helper.replace("TEXT", "BIGINT")),
            ("argument renamed", helper, helper.replace("p_status", "status")),
            ("return type changed", helper, helper.replace("BOOLEAN", "TEXT")),
            ("function renamed", helper, helper.replace("is_locked_status", "is_locked")),
        ):
            with self.subTest(drift=label):
                self.assertEqual(self.sql.count(old), 1)
                self.assertNotEqual(
                    _parse_guard_ddl(self.sql.replace(old, new)),
                    (EXPECTED_GUARD_TRIGGERS, EXPECTED_GUARD_FUNCTIONS),
                )


@unittest.skipUnless(connection.vendor == "postgresql", "Requires isolated disposable PostgreSQL 17")
class M6AndL2LivePostgreSQLTests(TransactionTestCase):
    """Live PostgreSQL 17 adversarial tests for M6 exact inventory and L2 secondary identity proof."""

    def _provision_temp_runtime_role(self, db_name: str):
        assert_pinned_disposable_pg_connection(connection)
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
                -- PostgreSQL's default, which other tests rely on whatever order they run in.
                GRANT TEMP ON DATABASE "{db_name}" TO PUBLIC;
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

    def test_l2_cfg4_rejects_a_different_server(self):
        import psycopg

        db_name = connection.settings_dict["NAME"]
        role_name, role_pw = self._provision_temp_runtime_role(db_name)
        real_connect = psycopg.connect

        def answer_differently(sql_fragment, change):
            """Wrap the real secondary connection and alter the answer to one query."""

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
                    return change(row) if sql_fragment in self._last_sql else row

            opened = []

            def connect(*args, **kwargs):
                real = real_connect(*args, **kwargs)
                opened.append(real)
                return mock.Mock(cursor=lambda: _FakeCursor(real.cursor()), close=real.close, commit=real.commit)

            return connect, opened

        try:
            for label, fragment, change, code in (
                ("control", "no such query", None, None),
                ("other postmaster start", "pg_postmaster_start_time", lambda row: (row[0], None), "SECONDARY_SERVER_MISMATCH"),
                ("other database", "pg_postmaster_start_time", lambda row: ("other", row[1]), "SECONDARY_SERVER_MISMATCH"),
                # A different postmaster would not see the lock that the primary holds.
                ("lock is free", "pg_try_advisory_lock", lambda row: (True,), "SECONDARY_LOCK_NOT_SHARED"),
                ("lock stays taken", "pg_try_advisory_lock", lambda row: (False,), "SECONDARY_LOCK_NOT_RELEASED"),
            ):
                connect, opened = answer_differently(fragment, change)
                with self.subTest(case=label), mock.patch("psycopg.connect", side_effect=connect):
                    arguments = dict(
                        primary_connection=connection, user=role_name, password=role_pw, autocommit=True
                    )
                    if code is None:
                        open_verified_secondary_pg_connection(**arguments).close()
                    else:
                        with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                            open_verified_secondary_pg_connection(**arguments)
                        self.assertEqual(caught.exception.code, code)
                    self.assertEqual([conn.closed for conn in opened], [True])

            # The proof needs a lock that only the primary holds. Here another session has it.
            arguments = dict(primary_connection=connection, user=role_name, password=role_pw, autocommit=True)
            with open_verified_secondary_pg_connection(**arguments) as holder, holder.cursor() as cur:
                cur.execute("SELECT pg_try_advisory_lock(7, 7)")
                self.assertEqual(cur.fetchone(), (True,))
                with (
                    mock.patch("quran_core.safety.secrets.randbelow", return_value=6),
                    mock.patch("psycopg.connect") as connect,
                    self.assertRaises(UnsafeDatabaseTargetError) as caught,
                ):
                    open_verified_secondary_pg_connection(**arguments)
            self.assertEqual(caught.exception.code, "PRIMARY_LOCK_UNAVAILABLE")
            connect.assert_not_called()
        finally:
            self._drop_temp_runtime_role(db_name, role_name)

    def test_m6_name_prefixes_are_literal(self):
        """`_` is a wildcard in LIKE, so names such as quranXcore_* used to be inspected as well."""
        db_name = connection.settings_dict["NAME"]
        role_name, _role_pw = self._provision_temp_runtime_role(db_name)
        create = """
            CREATE TABLE public."{table}_owned" (id bigint);
            ALTER TABLE public."{table}_owned" OWNER TO {role};
            CREATE TABLE public."{table}_granted" (id bigint);
            GRANT ALL ON public."{table}_granted" TO {role};
            CREATE SEQUENCE public."{table}_seq";
            CREATE FUNCTION public."{table}_fn"() RETURNS integer LANGUAGE sql AS 'SELECT 1';
            CREATE TRIGGER "{trigger}_decoy" BEFORE UPDATE ON public."{table}_granted"
              FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger();
        """
        try:
            passed, codes, baseline = self._preflight_codes(role_name)
            self.assertTrue(passed, codes)
            for table, trigger, expected in (
                ("quranXcore", "trgXqcXguardX", set()),
                ("quran-core-", "trg-qc-guard-", set()),
                ("quran_core_decoy", "trg_qc_guard_", {
                    "RUNTIME_ROLE_OWNS_QURAN_TABLES",
                    "RUNTIME_ROLE_FORBIDDEN_TABLE_PRIVILEGES",
                    "RUNTIME_ROLE_MISSING_SEQUENCE_PRIVILEGES",
                    "LEGACY_UNQUALIFIED_GUARD_FUNCTIONS_PRESENT",
                    "GUARD_TRIGGER_COUNT_MISMATCH",
                    "GUARD_TRIGGER_DISABLED_OR_WRONG_SCHEMA",
                    "GUARD_TRIGGER_INVENTORY_MISMATCH",
                }),
            ):
                with self.subTest(prefix=table), connection.cursor() as cur:
                    cur.execute("BEGIN")
                    try:
                        cur.execute(create.format(table=table, trigger=trigger, role=role_name))
                        _passed, codes, counts = self._preflight_codes(role_name)
                    finally:
                        cur.execute("ROLLBACK")
                    self.assertEqual(codes, expected)
                    self.assertEqual(counts == baseline, not expected)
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
