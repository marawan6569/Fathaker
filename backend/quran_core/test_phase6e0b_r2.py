"""Phase 6E.0B-R2: Django connects to the validated target, and publisher and packager agree on ranges.

- L2.2: the arguments that reach the driver are observed, not only what the resolver returns. In the
  tests without a server, psycopg is replaced at the point where Django and the guard call it. The
  tests that run real commands use Unix sockets and ports that only count who connects.
- H6.3: each source range is given to the backend model, and as a record in a release from the real
  publisher to the build-time verifier. Both must accept it, or both must refuse it.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import dj_database_url
from django.core.exceptions import ValidationError
from django.db import ConnectionHandler, connection
from django.test import SimpleTestCase, TestCase, TransactionTestCase
from django.test.runner import DiscoverRunner

from fathaker.disposable_test_runner import DisposableDatabaseTestRunner

from . import test_phase6e0b_r1 as r1
from .exceptions import UnsafeDatabaseTargetError
from .models import MutashabihatOccurrence, canonical_json_bytes, canonical_json_sha256
from .safety import (
    DISPOSABLE_PG_TARGET_ENV,
    assert_pinned_disposable_pg_connection,
    build_disposable_psycopg_connect_kwargs,
    open_verified_secondary_pg_connection,
    pin_disposable_pg_connection,
)
from .services.signing import sign_canonical_artifact

PG_ENGINE = "django.db.backends.postgresql"
ENDPOINT = ("host", "port", "hostaddr", "dbname", "user", "password")


class _Connected(Exception):
    """Raised in place of opening a connection."""


class DriverTargetTests(SimpleTestCase):
    """What Django hands to psycopg for each kind of connection. No connection is ever opened."""

    databases = {"default"}  # Django would otherwise refuse before psycopg is reached

    def setUp(self):
        self.enterContext(mock.patch.dict(os.environ, r1._clean_environment(), clear=True))
        self.connect = self.enterContext(mock.patch("psycopg.connect", side_effect=_Connected))
        self.root = Path(os.path.realpath(self.enterContext(tempfile.TemporaryDirectory(prefix="fathaker-pgsock-"))))

    def _directory(self, name):
        path = self.root / name
        path.mkdir(mode=0o700)
        return str(path)

    def _handler(self, declared, **changes):
        os.environ[DISPOSABLE_PG_TARGET_ENV] = declared
        target = {
            "ENGINE": PG_ENGINE, "NAME": "db", "USER": "tester", "PASSWORD": "pw",
            "HOST": "127.0.0.1", "PORT": "55432", **changes,
        }
        handler = ConnectionHandler({"default": target})
        self.addCleanup(handler.close_all)
        self.enterContext(mock.patch("quran_core.safety.connections", handler))
        self.enterContext(mock.patch("fathaker.disposable_test_runner.connections", handler))
        return handler

    def _driver_arguments(self, open_connection):
        self.connect.reset_mock()
        with self.assertRaises(_Connected):
            open_connection()
        self.connect.assert_called_once()
        return {k: str(v) for k, v in self.connect.call_args.kwargs.items() if k in ENDPOINT}

    def _run_setup(self, **changes):
        """Run the real test runner up to the point where Django would create the test database."""
        handler = self._handler(**changes)
        with mock.patch.object(DiscoverRunner, "setup_databases", return_value="created") as create:
            try:
                self.assertEqual(DisposableDatabaseTestRunner(verbosity=0).setup_databases(aliases={"default"}), "created")
                create.assert_called_once()
            except UnsafeDatabaseTargetError as error:
                create.assert_not_called()
                self.connect.assert_not_called()
                return handler, error.code
        return handler, None

    def test_every_kind_of_connection_uses_the_validated_endpoint(self):
        private = self._directory("private")
        alias = str(self.root / "alias")
        os.symlink(private, alias)
        socket_params = {"host": private, "port": "55433"}
        default_port = {"host": private, "port": "5432"}
        for label, changes, expected in (
            ("TCP", {}, {"host": "127.0.0.1", "port": "55432"}),
            ("TCP, IPv6, numeric port", {"HOST": "::1", "PORT": 55432}, {"host": "::1", "port": "55432"}),
            ("TCP in OPTIONS", {"HOST": "", "PORT": "", "OPTIONS": {"host": "127.0.0.1", "port": 55432}}, {"host": "127.0.0.1", "port": "55432"}),
            ("localhost with an address", {"HOST": "localhost", "OPTIONS": {"hostaddr": "127.0.0.1"}}, {"host": "localhost", "port": "55432", "hostaddr": "127.0.0.1"}),
            ("socket in HOST", {"HOST": private, "PORT": "55433"}, socket_params),
            ("socket in OPTIONS", {"HOST": "", "PORT": "", "OPTIONS": {"host": private, "port": "55433"}}, socket_params),
            ("socket without a port", {"HOST": private, "PORT": ""}, default_port),
            ("socket in OPTIONS without a port", {"HOST": "", "PORT": "", "OPTIONS": {"host": private}}, default_port),
            ("alias in HOST", {"HOST": alias, "PORT": "55433"}, socket_params),
            ("alias in OPTIONS without a port", {"HOST": "", "PORT": "", "OPTIONS": {"host": alias}}, default_port),
            ("path that is not normalized", {"HOST": f"{self.root}//./private/", "PORT": "55433"}, socket_params),
        ):
            with self.subTest(case=label):
                address = expected.get("hostaddr") or expected["host"]
                declared = f"[{address}]:{expected['port']}" if ":" in address else f"{address}:{expected['port']}"
                handler, code = self._run_setup(declared=declared, **changes)
                self.assertIsNone(code)
                primary = handler["default"]
                expected = {**expected, "user": "tester", "password": "pw"}

                self.assertEqual(self._driver_arguments(primary.connect), {**expected, "dbname": "db"})
                # The connection that runs CREATE DATABASE and DROP DATABASE. Django tries it first.
                self.assertEqual(
                    self._driver_arguments(primary.creation._nodb_cursor().__enter__), {**expected, "dbname": "postgres"}
                )
                primary.settings_dict["NAME"] = "test_db"  # as create_test_db() does
                self.assertEqual(self._driver_arguments(primary.connect), {**expected, "dbname": "test_db"})
                worker = type(primary)(primary.creation.get_test_db_clone_settings("1"), "default")
                self.assertEqual(self._driver_arguments(worker.connect), {**expected, "dbname": "test_db_1"})

                in_thread = []
                thread = threading.Thread(
                    target=lambda: in_thread.append((handler["default"] is primary, handler["default"].get_connection_params()))
                )
                thread.start()
                thread.join()
                [(same_wrapper, params)] = in_thread
                self.assertFalse(same_wrapper)
                self.assertEqual({k: str(params[k]) for k in ENDPOINT if k in params}, {**expected, "dbname": "test_db"})

                kwargs = build_disposable_psycopg_connect_kwargs(primary.settings_dict)
                self.assertEqual({k: str(v) for k, v in kwargs.items()}, {**expected, "dbname": "test_db"})

    def test_a_setting_that_would_have_to_be_cleaned_up_is_refused(self):
        private = self._directory("private")
        self._directory("private ")  # the audited case: another directory, and a declaration of the first
        inexact = "INEXACT_SETTING"
        in_options = {"HOST": "", "PORT": ""}
        for label, declared, changes, code in (
            ("socket in OPTIONS with a trailing space", f"{private}:5432", {**in_options, "OPTIONS": {"host": f"{private} "}}, inexact),
            ("socket in HOST with a trailing space", f"{private}:55433", {"HOST": f"{private} ", "PORT": "55433"}, inexact),
            ("address with a leading space", "127.0.0.1:55432", {"HOST": " 127.0.0.1"}, inexact),
            ("address with a line break", "127.0.0.1:55432", {"HOST": "127.0.0.1\n"}, inexact),
            ("address with a NUL", "127.0.0.1:55432", {"HOST": "127.0.0.1\0"}, inexact),
            ("path object", f"{private}:55433", {"HOST": Path(private), "PORT": "55433"}, inexact),
            ("hostaddr with a trailing space", "127.0.0.1:55432", {"HOST": "localhost", "OPTIONS": {"hostaddr": "127.0.0.1 "}}, inexact),
            ("database with a trailing space", "127.0.0.1:55432", {"NAME": "db "}, inexact),
            ("role with a trailing space", "127.0.0.1:55432", {"USER": "tester "}, inexact),
            ("blank role", "127.0.0.1:55432", {"USER": " "}, inexact),
            ("port with a trailing space", "127.0.0.1:55432", {"PORT": "55432 "}, inexact),
            ("Boolean port", "127.0.0.1:1", {"PORT": True}, inexact),
            ("port with a leading zero", "127.0.0.1:55432", {"PORT": "055432"}, "INVALID_PORT"),
            ("port with an underscore", "127.0.0.1:55432", {"PORT": "55_432"}, "INVALID_PORT"),
            ("port in other digits", "127.0.0.1:55432", {"PORT": "٥٥٤٣٢"}, "INVALID_PORT"),
            ("empty database in OPTIONS", "127.0.0.1:55432", {"OPTIONS": {"dbname": ""}}, "FORBIDDEN_OPTION"),
            ("blank service in OPTIONS", "127.0.0.1:55432", {"OPTIONS": {"service": " "}}, "FORBIDDEN_OPTION"),
            ("declaration with a trailing space", f"{private} :5432", {"HOST": private, "PORT": ""}, "DISPOSABLE_TARGET_MISMATCH"),
            ("declaration with a line break", "127.0.0.1:55432\n", {}, "DISPOSABLE_TARGET_MISMATCH"),
        ):
            with self.subTest(case=label):
                self.assertEqual(self._run_setup(declared=declared, **changes)[1], code)
        for declared, changes in (
            ("127.0.0.1:55432", {}),
            (f"{private}:55433", {"HOST": private, "PORT": "55433"}),
            (f"{private}:5432", {**in_options, "OPTIONS": {"host": private}}),
        ):
            with self.subTest(control=declared):
                self.assertIsNone(self._run_setup(declared=declared, **changes)[1])

    def test_an_alias_cannot_lead_to_a_path_that_libpq_reads_differently(self):
        for name in ("a,b", "a b"):
            real = self._directory(name)
            alias = str(self.root / f"alias-{len(name)}{ord(name[1])}")
            os.symlink(real, alias)
            with self.subTest(name=name):
                changes = {"HOST": alias, "PORT": "55433"}
                self.assertEqual(self._run_setup(declared=f"{real}:55433", **changes)[1], "INVALID_SOCKET_DIRECTORY")

    def test_an_alias_that_moves_later_does_not_move_the_connection(self):
        first, second = self._directory("first"), self._directory("second")
        alias = self.root / "alias"
        alias.symlink_to(first)
        handler, code = self._run_setup(declared=f"{first}:55433", HOST=str(alias), PORT="55433")
        self.assertIsNone(code)
        alias.unlink()
        alias.symlink_to(second)
        self.assertEqual(self._driver_arguments(handler["default"].connect)["host"], first)

    def test_a_connection_that_django_would_open_differently_is_refused(self):
        handler = self._handler(declared="127.0.0.1:55432")
        primary = handler["default"]
        pin_disposable_pg_connection()
        assert_pinned_disposable_pg_connection(primary)
        real = primary.get_connection_params

        for label, change in (
            ("other host", {"host": "127.0.0.2"}),
            ("other port", {"port": "5432"}),
            ("added address", {"hostaddr": "203.0.113.10"}),
            ("other database", {"dbname": "other"}),
            ("other role", {"user": "postgres"}),
            ("added service", {"service": "prod"}),
        ):
            with self.subTest(case=label), mock.patch.object(primary, "get_connection_params", lambda: {**real(), **change}):
                for check in (
                    lambda: assert_pinned_disposable_pg_connection(primary),
                    pin_disposable_pg_connection,
                    lambda: open_verified_secondary_pg_connection(primary_connection=primary, user="rt", password="pw"),
                ):
                    with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                        check()
                    self.assertEqual(caught.exception.code, "DRIVER_TARGET_MISMATCH")
                    self.assertIn(f"Different: {next(iter(change))} ", str(caught.exception))
        with mock.patch.object(primary, "get_connection_params", lambda: {**real(), "password": "a-secret"}):
            with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                assert_pinned_disposable_pg_connection(primary)
        self.assertIn("Different: password", str(caught.exception))
        self.assertNotIn("a-secret", str(caught.exception))

        # A session that was opened before, or elsewhere.
        info = dict(host="127.0.0.1", port=55432, dbname="db", user="tester", hostaddr="127.0.0.1")
        for change in ({}, {"host": "localhost"}, {"port": 5432}, {"dbname": "x"}, {"user": "x"}, {"hostaddr": "::1"}):
            with self.subTest(session=change), mock.patch.object(
                primary, "connection", mock.Mock(info=mock.Mock(**{**info, **change}))
            ):
                if change:
                    with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                        assert_pinned_disposable_pg_connection(primary)
                    self.assertEqual(caught.exception.code, "OPEN_SESSION_MISMATCH")
                else:
                    assert_pinned_disposable_pg_connection(primary)
                with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                    pin_disposable_pg_connection()
                self.assertEqual(caught.exception.code, "ALREADY_CONNECTED")
        self.connect.assert_not_called()

    def test_an_alias_that_nobody_pinned_is_not_used_for_a_secondary_connection(self):
        private = self._directory("private")
        alias = self.root / "alias"
        alias.symlink_to(private)
        handler = self._handler(declared=f"{private}:55433", HOST=str(alias), PORT="55433")
        for pinned in (False, True):
            if pinned:
                pin_disposable_pg_connection()
            with self.subTest(pinned=pinned), self.assertRaises(_Connected if pinned else UnsafeDatabaseTargetError) as caught:
                open_verified_secondary_pg_connection(primary_connection=handler["default"], user="rt", password="pw")
            if not pinned:
                self.assertEqual(caught.exception.code, "DRIVER_TARGET_MISMATCH")
                self.connect.assert_not_called()

    def test_every_selected_alias_is_checked_before_the_first_database_is_created(self):
        other = {"ENGINE": PG_ENGINE, "NAME": "db", "USER": "tester", "HOST": "127.0.0.1", "PORT": "55431"}
        handler = self._handler(declared="127.0.0.1:55432")
        handler.settings["replica"] = {**handler.settings["default"], **other}
        for aliases, code in (({"default"}, None), ({"default", "replica"}, "DISPOSABLE_TARGET_MISMATCH"), (None, "DISPOSABLE_TARGET_MISMATCH")):
            with self.subTest(aliases=aliases), mock.patch.object(DiscoverRunner, "setup_databases") as create:
                runner = DisposableDatabaseTestRunner(verbosity=0)
                if code is None:
                    runner.setup_databases(aliases=aliases)
                    create.assert_called_once_with(aliases=aliases)
                    continue
                with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                    runner.setup_databases(aliases=aliases)
                self.assertEqual(caught.exception.code, code)
                create.assert_not_called()


class _SocketListener:
    """`.s.PGSQL.<port>` in a directory, where a client of that directory would connect. Counts them."""

    def __init__(self, directory, port):
        self.connections = 0
        self._socket = socket.socket(socket.AF_UNIX)
        self._socket.bind(f"{directory}/.s.PGSQL.{port}")
        self._socket.listen()
        self._thread = threading.Thread(target=r1._Listener._accept, args=(self,), daemon=True)
        self._thread.start()

    def close(self):
        self._socket.shutdown(socket.SHUT_RDWR)
        self._thread.join(timeout=5)
        self._socket.close()


class SocketTargetGateTests(SimpleTestCase):
    """`manage.py test` itself, with a listener in each directory that it might connect to."""

    def test_the_command_connects_only_to_the_declared_directory(self):
        with tempfile.TemporaryDirectory(prefix="fathaker-pgsock-") as root:
            root = Path(os.path.realpath(root))
            declared, padded, alias = root / "socket", root / "socket ", root / "alias"
            declared.mkdir(mode=0o700)
            padded.mkdir(mode=0o700)
            alias.symlink_to(declared)
            for label, host, port, refused in (
                ("exact", declared, 55433, None),
                ("alias without a port", alias, None, None),
                ("another directory", padded, 55433, "must be text without surrounding whitespace"),
            ):
                with self.subTest(case=label):
                    listeners = [_SocketListener(directory, port or 5432) for directory in (declared, padded)]
                    try:
                        quoted = str(host).replace("/", "%2F").replace(" ", "%20")
                        result = subprocess.run(
                            [sys.executable, "manage.py", "test", "core", "--noinput"],
                            cwd=r1.BACKEND,
                            env=r1._clean_environment(**{
                                "DATABASE_URL": f"postgresql://tester:pw@/db?host={quoted}" + (f"&port={port}" if port else ""),
                                DISPOSABLE_PG_TARGET_ENV: f"{declared}:{port or 5432}",
                            }),
                            capture_output=True, text=True, timeout=100,
                        )
                    finally:
                        for listener in listeners:
                            listener.close()
                            os.unlink(f"{declared if listener is listeners[0] else padded}/.s.PGSQL.{port or 5432}")
                    output = result.stdout + result.stderr
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(listeners[1].connections, 0, output)
                    if refused:
                        self.assertEqual(listeners[0].connections, 0, output)
                        self.assertIn(refused, output)
                    else:
                        self.assertGreater(listeners[0].connections, 0, output)
                        self.assertIn("OperationalError", output)
                        self.assertNotIn("UnsafeDatabaseTargetError", output)

    def test_a_command_with_the_rehearsal_url_uses_the_endpoint_that_was_validated(self):
        """The rehearsal validates the URL, then runs `manage.py` with that URL as DATABASE_URL."""
        url = "postgresql://tester:p%20w@127.0.0.1:55432/fathaker_rehearsal"
        with mock.patch.dict(os.environ, r1._clean_environment(), clear=True):
            validated = build_disposable_psycopg_connect_kwargs(dj_database_url.parse(url))
        code = "import json; from django.db import connection; p = connection.get_connection_params(); print(json.dumps({k: str(p[k]) for k in %r if k in p}))"
        result = subprocess.run(
            [sys.executable, "manage.py", "shell", "-v", "0", "-c", code % (ENDPOINT,)],
            cwd=r1.BACKEND, env=r1._clean_environment(DATABASE_URL=url), capture_output=True, text=True, timeout=100, check=True,
        )
        self.assertEqual(json.loads(result.stdout), {k: str(v) for k, v in validated.items()})


@unittest.skipUnless(connection.vendor == "postgresql", "Requires isolated disposable PostgreSQL 17")
class LiveEndpointTests(TransactionTestCase):
    """On whichever supported endpoint this run was given."""

    def test_the_open_sessions_are_on_the_declared_endpoint(self):
        params = assert_pinned_disposable_pg_connection(connection)
        self.assertEqual(params["endpoint"], os.environ[DISPOSABLE_PG_TARGET_ENV])
        expected = (params["host"], int(params["port"]))

        def session(raw):
            with raw.cursor() as cursor:
                cursor.execute("SELECT pg_postmaster_start_time(), current_database()")
                start, name = cursor.fetchone()
            self.assertEqual((raw.info.host, raw.info.port), expected)
            return start, name

        with connection.cursor():
            start, name = session(connection.connection)
        with connection._nodb_cursor() as cursor:
            self.assertEqual(session(cursor.connection), (start, "postgres"))
        with open_verified_secondary_pg_connection(
            primary_connection=connection, user=params["user"], password=params["password"]
        ) as secondary:
            self.assertEqual(session(secondary), (start, name))


class SourceRangeAgreementTests(TestCase):
    """The model and the packaging verifier judge the same ranges alike."""

    setUp = r1.PublicationPolicyAgreementTests.setUp
    _make_source = r1.PublicationPolicyAgreementTests._make_source
    _build_fixture_corpus = r1.PublicationPolicyAgreementTests._build_fixture_corpus
    _publish = r1.PublicationPolicyAgreementTests._publish

    def _republish(self, repo, report, change):
        """Change the Mutashabihat records of a published release, then hash and sign it again."""
        copied = self.tmp_path / f"changed-{len(list(self.tmp_path.iterdir()))}"
        shutil.copytree(repo, copied)
        manifest = json.loads((copied / report["manifestPath"]).read_text("utf-8"))
        pack = next(p for p in manifest["packs"] if p["id"] == "mutashabihat")
        [artifact] = pack["artifacts"]
        payload = json.loads((copied / artifact["path"]).read_text("utf-8"))
        change(payload["phrases"][0])
        payload["relationshipSha256"] = canonical_json_sha256(payload["phrases"])
        for sidecar in copied.glob(f"{artifact['path']}.*"):
            sidecar.unlink()
        data = canonical_json_bytes(payload)
        digest = hashlib.sha256(data).hexdigest()
        artifact.update(path=f"packs/mutashabihat.{digest[:16]}.json", decodedSha256=digest, decodedBytes=len(data))
        del artifact["compression"]
        described = {k: artifact[k] for k in ("id", "decodedSha256", "decodedBytes", "mediaType")}
        pack.update(packSha256=canonical_json_sha256([described]), totalDecodedBytes=len(data))
        (copied / artifact["path"]).write_bytes(data)

        def write_signed(path, payload, kind):
            data = canonical_json_bytes(payload)
            (copied / path).write_bytes(data)
            envelope = sign_canonical_artifact(
                data, trust_domain="production", artifact_type=kind, subject=path, signing_keys=[self.prod_test_key]
            )
            (copied / path.replace(".json", ".sig.json")).write_bytes(canonical_json_bytes(envelope))
            return hashlib.sha256(data).hexdigest()

        channel = json.loads((copied / "channels/agreement.json").read_text("utf-8"))
        channel["manifestSha256"] = write_signed(report["manifestPath"], manifest, "manifest")
        write_signed("channels/agreement.json", channel, "channel")
        return copied

    def test_model_and_verifier_agree_on_each_range(self):
        node = r1._pinned_node()
        if node is None:
            reason = "Needs the pinned Node version and npm ci in frontend/"
            if os.environ.get("CI"):
                self.fail(reason)
            self.skipTest(reason)
        repo, report, _manifest = self._publish("range-pub", public=True, key=self.prod_test_key)
        # Ayah 1 has tokens 1..3 and ayah 2 has 4..6: two words and an end marker each.
        occurrence = MutashabihatOccurrence.objects.select_related("phrase").get(is_source_ayah=False, corpus__code="range-pub")
        phrase = occurrence.phrase
        tokens = {t.global_token_index: t for t in occurrence.corpus.tokens.all()}
        source, occ = "INVALID_MUTASHABIHAT_SOURCE_RANGE", "INVALID_MUTASHABIHAT_OCCURRENCE"
        roots = json.dumps([self.prod_test_key.to_trust_root().to_dict()])

        for label, record, words, span, field, code in (
            ("source of several words", phrase, (1, 2), (1, 2), None, None),
            ("source of one word", phrase, (2, 2), (2, 2), None, None),
            ("source that runs backwards", phrase, (2, 1), (2, 1), "source_word_to", source),
            ("source that includes the end marker", phrase, (1, 3), (1, 3), "source_end_token", source),
            ("occurrence of one word", occurrence, (1, 1), (4, 4), None, None),
            ("occurrence that runs backwards", occurrence, (2, 1), (5, 4), "word_to", occ),
            ("occurrence that includes the end marker", occurrence, (1, 3), (4, 6), "end_token", occ),
            ("occurrence with the tokens of another word", occurrence, (1, 1), (4, 5), "word_from", occ),
            ("occurrence with the tokens of another ayah", occurrence, (1, 2), (1, 2), "start_token", occ),
        ):
            with self.subTest(case=label):
                changed = copy.copy(record)
                prefix = "source_" if record is phrase else ""
                for name, value in zip(("word_from", "word_to", "start_token", "end_token"), (*words, *(tokens[i] for i in span))):
                    setattr(changed, prefix + name, value)
                if field is None:
                    changed.clean()
                else:
                    with self.assertRaises(ValidationError) as caught:
                        changed.clean()
                    self.assertEqual(list(caught.exception.message_dict), [field])

                def change(exported):
                    if record is phrase:
                        exported["srcFrom"], exported["srcTo"] = words
                    else:
                        exported["occs"][1][2:6] = [*words, *span]

                release = self._republish(repo, report, change)
                for entry in ("channels/agreement.json", report["manifestPath"]):
                    result = subprocess.run(
                        [node, str(r1.FRONTEND / "scripts/verify-v2-bundle.mjs"), str(release), entry, "production"],
                        env=r1._clean_environment(
                            FATHAKER_SYNTHETIC_PACKAGING_TEST="1", FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON=roots
                        ),
                        capture_output=True, text=True, timeout=100,
                    )
                    if code is None:
                        self.assertEqual(result.returncode, 0, result.stderr)
                    else:
                        self.assertEqual((result.returncode, result.stdout), (1, ""))
                        self.assertTrue(result.stderr.startswith(f"{code}: "), result.stderr)
