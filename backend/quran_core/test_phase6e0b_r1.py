"""Phase 6E.0B-R1: the disposable-target gate where it is wired in, CI, and publication policy.

- The gate runs before Django's test runner or the migration rehearsal opens any connection. This is
  observed from outside: a loopback listener counts who connects to it.
- The CI workflow provisions a server that the strict guard accepts.
- `shared/contracts/v2/publication-policy.json`, which the build-time verifier follows, agrees with
  the models and with what the real publisher writes. The verifier also runs on that release. This
  needs the pinned Node version: without it the test is skipped, except in CI, where it fails.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
from pathlib import Path
from unittest import mock

import dj_database_url
import yaml
from django.conf import settings
from django.test import SimpleTestCase, TestCase
from django.test.runner import DiscoverRunner

from fathaker.disposable_test_runner import DisposableDatabaseTestRunner

from . import test_phase5
from .exceptions import UnsafeDatabaseTargetError
from .models import MutashabihatOccurrence, MutashabihatPhrase, SourceVersion
from .safety import (
    AMBIENT_PG_TARGET_ENV,
    DISPOSABLE_PG_TARGET_ENV,
    assert_provisioned_disposable_pg_target,
)
from .services.publisher import compose_standard_content_release, publish_content_release

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent
FRONTEND = REPO / "frontend"
POLICY = json.loads((REPO / "shared/contracts/v2/publication-policy.json").read_text("utf-8"))


def _clean_environment(**extra) -> dict[str, str]:
    dropped = {*AMBIENT_PG_TARGET_ENV, DISPOSABLE_PG_TARGET_ENV, "DATABASE_URL", "REHEARSAL_DATABASE_URL"}
    kept = {k: v for k, v in os.environ.items() if k not in dropped}
    return {**kept, "DEBLOYED": "0", "K_SERVICE": "", "DATABASE_URL": "", "SQLITE_PATH": ":memory:", **extra}


class _Listener:
    """A loopback port that is not PostgreSQL. It counts connections and closes them at once."""

    def __enter__(self):
        self.connections = 0
        self._socket = socket.create_server(("127.0.0.1", 0))
        self.endpoint = "127.0.0.1:%d" % self._socket.getsockname()[1]
        self._thread = threading.Thread(target=self._accept, daemon=True)
        self._thread.start()
        return self

    def _accept(self):
        while True:
            try:
                client, _address = self._socket.accept()
            except OSError:
                return
            self.connections += 1
            client.close()

    def __exit__(self, *_exc):
        self._socket.shutdown(socket.SHUT_RDWR)
        self._thread.join(timeout=5)
        self._socket.close()


class DisposableTargetGateTests(SimpleTestCase):
    """Run the real commands against a port that is only listening."""

    def _run(self, *command, **env):
        result = subprocess.run(
            [sys.executable, *command],
            cwd=BACKEND,
            env=_clean_environment(**env),
            capture_output=True,
            text=True,
            timeout=100,
        )
        return result.returncode, result.stdout + result.stderr

    def _check_gate(self, database, command, url_variables):
        cases = (
            ("not declared", {}, "DISPOSABLE_TARGET_NOT_DECLARED"),
            ("another server declared", {DISPOSABLE_PG_TARGET_ENV: "127.0.0.1:1"}, "DISPOSABLE_TARGET_MISMATCH"),
            ("redirected by libpq", {"PGHOSTADDR": "127.0.0.1"}, "AMBIENT_LIBPQ_TARGET"),
            ("declared", {}, None),
        )
        for label, env, code in cases:
            with self.subTest(case=label), _Listener() as listener:
                url = f"postgresql://tester:pw@{listener.endpoint}/{database}"
                if code != "DISPOSABLE_TARGET_NOT_DECLARED":
                    env = {DISPOSABLE_PG_TARGET_ENV: listener.endpoint, **env}
                status, output = self._run(*command, **dict.fromkeys(url_variables, url), **env)
                self.assertNotEqual(status, 0)
                if code is None:
                    # The control gets past the gate, so the listener would have noticed the others.
                    self.assertGreater(listener.connections, 0, output)
                    self.assertIn("OperationalError", output)
                    self.assertNotIn("UnsafeDatabaseTargetError", output)
                else:
                    self.assertEqual(listener.connections, 0, output)
                    self.assertIn(self._message(code), output)

    @staticmethod
    def _message(code):
        return {
            "DISPOSABLE_TARGET_NOT_DECLARED": f"Set {DISPOSABLE_PG_TARGET_ENV}=127.0.0.1:",
            "DISPOSABLE_TARGET_MISMATCH": f"but {DISPOSABLE_PG_TARGET_ENV} names '127.0.0.1:1'",
            "AMBIENT_LIBPQ_TARGET": "Unset PGHOSTADDR",
        }[code]

    def test_manage_py_test_is_gated_before_it_connects(self):
        self._check_gate("fathaker_gate", ("manage.py", "test", "core", "--noinput"), ("DATABASE_URL",))

    def test_migration_rehearsal_is_gated_before_it_connects(self):
        self._check_gate(
            "fathaker_rehearsal", ("deployment/rehearse_migration.py",), ("REHEARSAL_DATABASE_URL",)
        )

    def test_runner_checks_the_requested_postgresql_aliases_only(self):
        self.assertEqual(
            settings.TEST_RUNNER, "fathaker.disposable_test_runner.DisposableDatabaseTestRunner"
        )
        target = {
            "ENGINE": "django.db.backends.postgresql", "NAME": "db", "USER": "tester",
            "HOST": "127.0.0.1", "PORT": "55432",
        }
        postgres = mock.Mock(vendor="postgresql", settings_dict=target)
        sqlite = mock.Mock(
            vendor="sqlite", settings_dict={"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}
        )
        connections = {"default": sqlite, "pg": postgres}
        declared = {DISPOSABLE_PG_TARGET_ENV: "127.0.0.1:55432"}
        for aliases, env, code in (
            ({"default"}, {}, None),
            (set(), {}, None),
            ({"default", "pg"}, declared, None),
            ({"default", "pg"}, {}, "DISPOSABLE_TARGET_NOT_DECLARED"),
            (None, {}, "DISPOSABLE_TARGET_NOT_DECLARED"),
        ):
            with (
                self.subTest(aliases=aliases, env=env),
                mock.patch.dict(os.environ, _clean_environment(**env), clear=True),
                mock.patch("fathaker.disposable_test_runner.connections", connections),
                mock.patch("quran_core.safety.connections", connections),
                mock.patch.object(DiscoverRunner, "setup_databases", return_value="created") as create,
            ):
                runner = DisposableDatabaseTestRunner(verbosity=0)
                if code is None:
                    self.assertEqual(runner.setup_databases(aliases=aliases), "created")
                    continue
                with self.assertRaises(UnsafeDatabaseTargetError) as caught:
                    runner.setup_databases(aliases=aliases)
                self.assertEqual(caught.exception.code, code)
                create.assert_not_called()


class ContinuousIntegrationTargetTests(SimpleTestCase):
    """The workflow file itself is the configuration under test."""

    def setUp(self):
        self.job = yaml.safe_load((REPO / ".github/workflows/django.yml").read_text("utf-8"))["jobs"]["test"]
        self.url = re.search(r"'(postgresql://[^']+)'", self.job["env"]["DATABASE_URL"]).group(1)

    def _gate(self, url, declared):
        env = _clean_environment(**{DISPOSABLE_PG_TARGET_ENV: declared})
        with mock.patch.dict(os.environ, env, clear=True):
            return assert_provisioned_disposable_pg_target(dj_database_url.parse(url))

    def test_guard_accepts_the_provisioned_server_and_every_step_uses_it(self):
        target = self._gate(self.url, self.job["env"][DISPOSABLE_PG_TARGET_ENV])
        service = self.job["services"]["postgres"]
        self.assertEqual(service["ports"], [f"{target['port']}:5432"])
        self.assertEqual(target["host"], "127.0.0.1")
        self.assertEqual(target["user"], service["env"]["POSTGRES_USER"])
        self.assertEqual(target["dbname"], service["env"]["POSTGRES_DB"])
        self.assertEqual(target["password"], service["env"]["POSTGRES_PASSWORD"])

        steps = {step["name"]: step for step in self.job["steps"] if "name" in step}
        rehearsal = steps["Rehearse SQLite to PostgreSQL fixtures"]
        self.assertEqual(rehearsal["env"], {"REHEARSAL_DATABASE_URL": "${{ env.DATABASE_URL }}"})
        for step in self.job["steps"]:
            if step is not rehearsal:
                self.assertNotIn("DATABASE_URL", json.dumps(step))

    def test_guard_still_refuses_the_port_the_workflow_used_before(self):
        with self.assertRaises(UnsafeDatabaseTargetError) as caught:
            self._gate(self.url.replace(":55432/", ":5432/"), "127.0.0.1:5432")
        self.assertEqual(caught.exception.code, "DEFAULT_OR_AMBIGUOUS_TARGET")


def _pinned_node() -> str | None:
    """The build-time verifier needs the pinned major version of Node and `npm ci` in frontend/."""
    node = shutil.which("node")
    if not node or not (FRONTEND / "node_modules" / "ajv").is_dir():
        return None
    version = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=30).stdout.strip()
    pinned = (FRONTEND / ".nvmrc").read_text("utf-8").strip()
    return node if version.lstrip("v").split(".")[0] == pinned.lstrip("v").split(".")[0] else None


class PublicationPolicyAgreementTests(TestCase):
    """Publish with the real publisher, then hold its output against the shared policy file."""

    # The synthetic corpus and ephemeral keys of the publisher tests, without inheriting their tests.
    setUp = test_phase5.Phase5SchemaV2PublisherTests.setUp
    _make_source = test_phase5.Phase5SchemaV2PublisherTests._make_source
    _build_fixture_corpus = test_phase5.Phase5SchemaV2PublisherTests._build_fixture_corpus

    def _publish(self, code, *, public, key):
        fixture = self._build_fixture_corpus(code, rights_cleared=public, approve_mutashabihat=public)
        release = compose_standard_content_release(
            fixture["corpus"], f"2026-12-23-{code}", require_public_rights=public, strict_corpus_counts=False
        )
        repo = self.tmp_path / code
        report = publish_content_release(
            release,
            repo,
            publication_mode="public_eligible" if public else "private_development",
            allow_private_development=not public,
            include_private_preview_mutashabihat=not public,
            signing_keys=[key],
            font_search_dirs=[self.font_dir],
            channel_name="agreement",
        )
        return repo, report, json.loads((repo / report["manifestPath"]).read_text("utf-8"))

    @staticmethod
    def _pack(repo, manifest, pack_id):
        pack = next(p for p in manifest["packs"] if p["id"] == pack_id)
        return json.loads((repo / pack["artifacts"][0]["path"]).read_text("utf-8"))

    def test_policy_file_equals_the_model_rules(self):
        self.assertEqual(set(POLICY["clearedRightsStatuses"]), SourceVersion.CLEARABLE_RIGHTS_STATES)
        for model in (MutashabihatPhrase, MutashabihatOccurrence):
            self.assertEqual(set(POLICY["approvedProvenanceSources"]), model.APPROVED_PROVENANCE_SOURCES)
            self.assertIn(POLICY["approvedReviewStatus"], dict(model._meta.get_field("review_status").choices))

        # A phrase becomes public at exactly the minimum number of occurrences.
        phrase = MutashabihatPhrase(
            review_status=POLICY["approvedReviewStatus"],
            approval_source=POLICY["approvedProvenanceSources"][0],
            source_range_valid=True,
            source_start_token_id=1,
            source_end_token_id=2,
        )
        phrase.approved_occurrence_count = POLICY["minimumPhraseOccurrences"]
        self.assertTrue(phrase.is_public_eligible)
        phrase.approved_occurrence_count -= 1
        self.assertFalse(phrase.is_public_eligible)

    def test_policy_file_describes_a_real_public_release(self):
        repo, _report, manifest = self._publish("agree-pub", public=True, key=self.prod_test_key)
        self.assertEqual({p["id"]: p["kind"] for p in manifest["packs"]}, POLICY["corePacks"])
        self.assertTrue(all(p["required"] and p["distributionEligible"] for p in manifest["packs"]))

        for resource in self._pack(repo, manifest, "source-attribution")["resources"]:
            if not resource["isFirstParty"]:
                self.assertIn(resource["rightsStatus"], POLICY["clearedRightsStatuses"], resource["id"])
        phrases = self._pack(repo, manifest, "mutashabihat")["phrases"]
        self.assertTrue(phrases)
        for phrase in phrases:
            self.assertEqual(phrase["status"], POLICY["approvedReviewStatus"])
            self.assertIn(phrase["approval"], POLICY["approvedProvenanceSources"])
            self.assertGreaterEqual(len(phrase["occs"]), POLICY["minimumPhraseOccurrences"])
            for occurrence in phrase["occs"]:
                self.assertEqual(occurrence[6], POLICY["approvedReviewStatus"])
                self.assertIn(occurrence[7], POLICY["approvedProvenanceSources"])

    def test_build_time_verifier_agrees_with_the_publisher(self):
        node = _pinned_node()
        if node is None:
            reason = "Needs the pinned Node version and npm ci in frontend/"
            if os.environ.get("CI"):
                self.fail(reason)  # the workflow provides both, so a skip there would hide a lost check
            self.skipTest(reason)

        def verify(repo, entry, mode):
            roots = [key.to_trust_root().to_dict() for key in (self.prod_test_key, self.dev_test_key)]
            result = subprocess.run(
                [node, str(FRONTEND / "scripts/verify-v2-bundle.mjs"), str(repo), entry, mode],
                env=_clean_environment(
                    FATHAKER_SYNTHETIC_PACKAGING_TEST="1",
                    FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON=json.dumps(roots),
                ),
                capture_output=True,
                text=True,
                timeout=100,
            )
            return result.returncode, result.stdout, result.stderr

        public, public_report, _manifest = self._publish("agree-pub", public=True, key=self.prod_test_key)
        private, private_report, _manifest = self._publish("agree-priv", public=False, key=self.dev_test_key)
        for repo, report, accepted, refused in (
            (public, public_report, "production", "private_development"),
            (private, private_report, "private_development", "production"),
        ):
            for entry in ("channels/agreement.json", report["manifestPath"]):
                with self.subTest(mode=accepted, entry=entry):
                    status, output, errors = verify(repo, entry, accepted)
                    self.assertEqual(status, 0, errors)
                    self.assertEqual(json.loads(output)["manifestSha256"], report["manifestSha256"])
                    status, output, errors = verify(repo, entry, refused)
                    self.assertEqual((status, output), (1, ""))
                    self.assertTrue(errors.startswith("TRUST_DOMAIN_MISMATCH: "), errors)
