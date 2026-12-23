"""Phase 6C security, Ed25519 signing, key management, anti-replay, and PostgreSQL immutability tests."""

from __future__ import annotations

import base64
import datetime
import hashlib
import json
import os
import stat
import threading
import time
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.test import TestCase, TransactionTestCase

from quran_core.exceptions import ContentPublishError, SignatureVerificationError
from quran_core.models import (
    AssetFile,
    AssetPack,
    Ayah,
    AyahSearchProfile,
    ContentRelease,
    ContentReleaseAssetPack,
    ContentReleaseCorrection,
    ContentReleaseMushafLayout,
    ContentReleaseMutashabihat,
    ContentReleaseRenderProfile,
    ContentReleaseScriptVariant,
    ContentReleaseSearchProfile,
    ContentReleaseSourceVersion,
    EditorialCorrection,
    MushafEdition,
    MushafLayoutVersion,
    MushafLine,
    MushafPage,
    MutashabihatOccurrence,
    MutashabihatPhrase,
    QuranCorpus,
    QuranDivision,
    QuranToken,
    RawSourceRecord,
    RenderProfile,
    ScriptFontCompatibility,
    ScriptVariant,
    SearchProfileVersion,
    SourceImportBatch,
    SourceResource,
    SourceVersion,
    Surah,
    TokenScriptText,
    canonical_json_bytes,
    canonical_json_sha256,
)
from quran_core.safety import assert_provisioned_disposable_pg_target
from quran_core.services.pg_preflight import (
    EXPECTED_GUARD_HELPER_FUNCTION_COUNT,
    EXPECTED_GUARD_TOTAL_FUNCTION_COUNT,
    EXPECTED_GUARD_TRIGGER_COUNT,
    EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT,
    run_pg_runtime_security_preflight,
)
from quran_core.services.publisher import (
    compose_standard_content_release,
    publish_authorized_channel_rollback,
    publish_content_release,
)
from quran_core.services.releases import (
    approve_release,
    pin_asset_pack,
    pin_mushaf_layout,
    pin_mutashabihat_snapshot,
    pin_render_profile,
    pin_script_variant,
    pin_search_profile,
    pin_source_version,
    publish_release,
    validate_release,
)
from quran_core.services.signing import (
    SIG_CONTRACT_VERSION,
    TrustRootKey,
    build_signing_bytes,
    canonical_json_bytes_strict,
    generate_ed25519_keypair_files,
    generate_ephemeral_signing_key,
    load_signing_key_file,
    sign_canonical_artifact,
    verify_detached_signature,
)
from quran_core.test_phase5 import Phase5SchemaV2PublisherTests


# Official RFC 8032 Section 7.1 Ed25519 test vectors (Vectors 1, 2, 3)
RFC8032_VECTORS = [
    {
        "name": "RFC8032-TEST1-EMPTY",
        "sk_hex": "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        "pk_hex": "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        "msg_hex": "",
        "sig_hex": (
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
            "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        ),
    },
    {
        "name": "RFC8032-TEST2-1BYTE",
        "sk_hex": "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
        "pk_hex": "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
        "msg_hex": "72",
        "sig_hex": (
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da"
            "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"
        ),
    },
    {
        "name": "RFC8032-TEST3-2BYTE",
        "sk_hex": "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
        "pk_hex": "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
        "msg_hex": "af82",
        "sig_hex": (
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac"
            "18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"
        ),
    },
]


class Phase6CEd25519SigningAndKeyPolicyTests(TestCase):
    """Independent cryptographic test vectors, detached signing, key rotation, revocation, and anti-replay."""

    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)

    def test_rfc8032_official_test_vectors(self):
        for vec in RFC8032_VECTORS:
            sk = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(vec["sk_hex"]))
            pk_raw = sk.public_key().public_bytes_raw()
            self.assertEqual(pk_raw.hex(), vec["pk_hex"], vec["name"])
            msg = bytes.fromhex(vec["msg_hex"])
            sig = sk.sign(msg)
            self.assertEqual(sig.hex(), vec["sig_hex"], vec["name"])
            Ed25519PublicKey.from_public_bytes(bytes.fromhex(vec["pk_hex"])).verify(sig, msg)

    def test_canonical_json_unicode_and_numeric_edge_cases(self):
        sample = {
            "z_key": 0,
            "a_key": -42,
            "arabic": "بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ",
            "\uff01_bmp_high": "bmp-high",
            "\U0001f4d6_astral": "smp-\u034f-\u0651\u0650",
            "escapes": 'quote"slash/backslash\\nl\ntab\tctrl\x01',
            "nested": {"b": True, "a": None, "c": [1, 2, 3]},
        }
        raw = canonical_json_bytes_strict(sample)
        decoded = raw.decode("utf-8")
        # Astral U+1F4D6 sorts AFTER both ASCII 'z' and BMP U+FF01 by Unicode code point
        self.assertLess(decoded.index('"a_key"'), decoded.index('"arabic"'))
        self.assertLess(decoded.index('"z_key"'), decoded.index('"\uff01_bmp_high"'))
        self.assertLess(decoded.index('"\uff01_bmp_high"'), decoded.index('"\U0001f4d6_astral"'))
        self.assertIn("بِسۡمِ", decoded)
        self.assertNotIn("\\u0628", decoded)
        # NaN and Infinity rejected
        with self.assertRaises(SignatureVerificationError):
            canonical_json_bytes_strict({"bad": float("nan")})
        with self.assertRaises(SignatureVerificationError):
            canonical_json_bytes_strict({"bad": float("inf")})

    def test_detached_signature_adversarial_rejections_and_rotation_and_revocation(self):
        k1 = generate_ephemeral_signing_key("fathaker-prod-2026-k1", "production", seed_bytes=bytes([0x01]) * 32)
        k2 = generate_ephemeral_signing_key("fathaker-prod-2026-k2", "production", seed_bytes=bytes([0x02]) * 32)
        k_dev = generate_ephemeral_signing_key("fathaker-dev-2026-k1", "private_development", seed_bytes=bytes([0x03]) * 32)
        k_unknown = generate_ephemeral_signing_key("fathaker-prod-unknown", "production", seed_bytes=bytes([0x04]) * 32)

        payload_obj = {
            "schema": 2,
            "releaseId": "2026-12-15-r1",
            "arabic": "قُلۡ هُوَ ٱللَّهُ أَحَدٌ",
            "count": 6236,
        }
        payload_bytes = canonical_json_bytes_strict(payload_obj)
        subject = "releases/2026-12-15-r1/manifest.json"

        # 1. Valid single-key signature
        env = sign_canonical_artifact(
            payload_bytes,
            trust_domain="production",
            artifact_type="manifest",
            subject=subject,
            signing_keys=[k1],
        )
        res = verify_detached_signature(
            payload_bytes,
            env,
            expected_trust_domain="production",
            expected_artifact_type="manifest",
            expected_subject=subject,
            trust_roots=[k1.to_trust_root()],
        )
        self.assertTrue(res["verified"])
        self.assertEqual(res["verifiedKeyIds"], ["fathaker-prod-2026-k1"])

        # 2. Tampered payload (single diacritic change) -> PAYLOAD_HASH_MISMATCH
        tampered_bytes = payload_bytes.replace("أَحَدٌ".encode("utf-8"), "أَحَدُ".encode("utf-8"))
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                tampered_bytes,
                env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "PAYLOAD_HASH_MISMATCH")

        # 3. Tampered payload WITH recomputed payloadSha256 (unsigned hash forge) -> INVALID_SIGNATURE
        forged_env = dict(env, payloadSha256=hashlib.sha256(tampered_bytes).hexdigest())
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                tampered_bytes,
                forged_env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "INVALID_SIGNATURE")

        # 4. Unknown/unsupported algorithm -> UNSUPPORTED_ALGORITHM
        bad_alg_env = json.loads(json.dumps(env))
        bad_alg_env["signatures"][0]["algorithm"] = "RS256"
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                bad_alg_env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "UNSUPPORTED_ALGORITHM")

        # 5. Unknown key -> UNKNOWN_KEY
        unknown_env = sign_canonical_artifact(
            payload_bytes,
            trust_domain="production",
            artifact_type="manifest",
            subject=subject,
            signing_keys=[k_unknown],
        )
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                unknown_env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "UNKNOWN_KEY")

        # 6. Malformed base64 / truncated signature -> MALFORMED_SIGNATURE
        bad_sig_env = json.loads(json.dumps(env))
        bad_sig_env["signatures"][0]["signatureBase64"] = base64.b64encode(b"short").decode("ascii")
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                bad_sig_env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "MALFORMED_SIGNATURE")

        # 7. Cross-domain rejection (dev key vs production verifier)
        dev_env = sign_canonical_artifact(
            payload_bytes,
            trust_domain="private_development",
            artifact_type="manifest",
            subject=subject,
            signing_keys=[k_dev],
        )
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                dev_env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root(), k_dev.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "TRUST_DOMAIN_MISMATCH")

        # 8. Cross-subject substitution (manifest moved to different releaseId path)
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                env,
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject="releases/2026-12-15-r2/manifest.json",
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "SUBJECT_MISMATCH")

        # 9. Cross-artifact-type substitution (manifest presented as channel)
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                env,
                expected_trust_domain="production",
                expected_artifact_type="channel",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "ARTIFACT_TYPE_MISMATCH")

        # 10. Non-canonical JSON whitespace injection rejected
        pretty_bytes = json.dumps(payload_obj, ensure_ascii=False, indent=2).encode("utf-8")
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                pretty_bytes,
                dict(env, payloadSha256=hashlib.sha256(pretty_bytes).hexdigest()),
                expected_trust_domain="production",
                expected_artifact_type="manifest",
                expected_subject=subject,
                trust_roots=[k1.to_trust_root()],
            )
        self.assertEqual(ctx.exception.code, "NON_CANONICAL_JSON")

        # 11. Dual-signed key rotation (k1 + k2): old client (only k1) and new client (only k2) BOTH pass!
        dual_env = sign_canonical_artifact(
            payload_bytes,
            trust_domain="production",
            artifact_type="channel",
            subject="channels/public.json",
            signing_keys=[k1, k2],
        )
        r_old = verify_detached_signature(
            payload_bytes,
            dual_env,
            expected_trust_domain="production",
            expected_artifact_type="channel",
            expected_subject="channels/public.json",
            trust_roots=[k1.to_trust_root()],
            channel_sequence=5,
        )
        r_new = verify_detached_signature(
            payload_bytes,
            dual_env,
            expected_trust_domain="production",
            expected_artifact_type="channel",
            expected_subject="channels/public.json",
            trust_roots=[k2.to_trust_root()],
            channel_sequence=5,
        )
        self.assertEqual(r_old["verifiedKeyIds"], ["fathaker-prod-2026-k1"])
        self.assertEqual(r_new["verifiedKeyIds"], ["fathaker-prod-2026-k2"])

        # 12. Key revocation -> REVOKED_KEY (even in a dual-signed envelope!)
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                dual_env,
                expected_trust_domain="production",
                expected_artifact_type="channel",
                expected_subject="channels/public.json",
                trust_roots=[k1.to_trust_root(status="revoked"), k2.to_trust_root()],
                channel_sequence=6,
            )
        self.assertEqual(ctx.exception.code, "REVOKED_KEY")

        # 13. Retired key replay above max_channel_sequence -> RETIRED_KEY
        ch_k1_only = sign_canonical_artifact(
            payload_bytes,
            trust_domain="production",
            artifact_type="channel",
            subject="channels/public.json",
            signing_keys=[k1],
        )
        with self.assertRaises(SignatureVerificationError) as ctx:
            verify_detached_signature(
                payload_bytes,
                ch_k1_only,
                expected_trust_domain="production",
                expected_artifact_type="channel",
                expected_subject="channels/public.json",
                trust_roots=[k1.to_trust_root(status="retiring", max_channel_sequence=4), k2.to_trust_root()],
                channel_sequence=5,
            )
        self.assertEqual(ctx.exception.code, "RETIRED_KEY")

    def test_key_generation_safety_and_permissions(self):
        # Refuses production key generation without explicit allow_production
        with self.assertRaises(ContentPublishError):
            generate_ed25519_keypair_files("prod-forbidden", "production", self.tmp_path / "keys")

        # Refuses Git repo path
        repo_path = Path(__file__).resolve().parents[2] / "forbidden_keys"
        with self.assertRaises(ContentPublishError):
            generate_ed25519_keypair_files("dev-git-bad", "private_development", repo_path)

        # Management command generates private_development key outside Git with 0600 permissions
        out_buf = StringIO()
        call_command(
            "generate_dev_signing_key",
            "--key-id",
            "fathaker-dev-test-k1",
            "--output-dir",
            str(self.tmp_path / "dev_keys"),
            stdout=out_buf,
        )
        meta = json.loads(out_buf.getvalue())
        priv_path = Path(meta["privateKeyPath"])
        self.assertTrue(priv_path.is_file())
        self.assertEqual(stat.S_IMODE(priv_path.stat().st_mode), 0o600)
        loaded = load_signing_key_file("fathaker-dev-test-k1", "private_development", priv_path)
        self.assertEqual(loaded.public_key_base64, meta["publicKeyBase64"])


class Phase6CSignedPublishingAndAuthorizedRollbackTests(Phase5SchemaV2PublisherTests):
    """End-to-end signed publishing, unsigned rejection, monotonic channelSequence, and emergency rollback."""

    def test_unsigned_production_and_cross_domain_signing_rejected_and_authorized_rollback(self):
        fx = self._build_fixture_corpus("hafs-p6c-pub", rights_cleared=True, approve_mutashabihat=True)
        rel1 = compose_standard_content_release(
            fx["corpus"], "2026-12-15-pub-r1", require_public_rights=True, strict_corpus_counts=False
        )
        rel2 = compose_standard_content_release(
            fx["corpus"],
            "2026-12-15-pub-r2",
            require_public_rights=True,
            strict_corpus_counts=False,
            predecessor=rel1,
        )
        out_dir = self.tmp_path / "signed_repo"

        # 1. Unsigned publish fails closed (zero unsigned production fallback!)
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel1, out_dir, publication_mode="public_eligible", signing_keys=None, font_search_dirs=[self.font_dir]
            )

        # 2. Private dev key cannot sign public_eligible release!
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel1,
                out_dir,
                publication_mode="public_eligible",
                signing_keys=[self.dev_test_key],
                font_search_dirs=[self.font_dir],
            )

        # 3. Publish R1 (channelSequence=1) and R2 (channelSequence=2)
        rep1 = publish_content_release(
            rel1,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            release_sequence=1,
            channel_name="public",
            font_search_dirs=[self.font_dir],
        )
        self.assertEqual(rep1["channelSequence"], 1)
        self.assertEqual(rep1["trustDomain"], "production")
        self.assertTrue((out_dir / rep1["manifestSignaturePath"]).is_file())
        self.assertTrue((out_dir / rep1["channelSignaturePath"]).is_file())

        rep2 = publish_content_release(
            rel2,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            release_sequence=2,
            channel_name="public",
            radio_catalog_revision="radio-v2",
            font_search_dirs=[self.font_dir],
        )
        self.assertEqual(rep2["channelSequence"], 2)

        # 4. Non-monotonic channelSequence rejected
        rel3 = compose_standard_content_release(
            fx["corpus"],
            "2026-12-15-pub-r3",
            require_public_rights=True,
            strict_corpus_counts=False,
            predecessor=rel2,
        )
        with self.assertRaises(ContentPublishError):
            publish_content_release(
                rel3,
                out_dir,
                publication_mode="public_eligible",
                signing_keys=[self.prod_test_key],
                release_sequence=3,
                channel_sequence=2,
                channel_name="public",
                font_search_dirs=[self.font_dir],
            )

        # 5. Publisher-authorized emergency rollback R2 -> R1 increments channelSequence strictly to 3
        rb = publish_authorized_channel_rollback(
            out_dir,
            channel_name="public",
            target_release_id="2026-12-15-pub-r1",
            signing_keys=[self.prod_test_key],
            reason="Emergency rollback rehearsal for R2 radio metadata regression",
            incident_id="INC-2026-001",
            trust_domain="production",
        )
        self.assertEqual(rb["channelSequence"], 3)
        ch_data = json.loads((out_dir / "channels/public.json").read_text("utf-8"))
        self.assertEqual(ch_data["activeReleaseId"], "2026-12-15-pub-r1")
        self.assertEqual(ch_data["previousReleaseId"], "2026-12-15-pub-r2")
        self.assertEqual(ch_data["channelSequence"], 3)
        self.assertEqual(ch_data["rollbackAuthorization"]["authorized"], True)
        self.assertEqual(ch_data["rollbackAuthorization"]["incidentId"], "INC-2026-001")
        verify_detached_signature(
            (out_dir / "channels/public.json").read_bytes(),
            json.loads((out_dir / "channels/public.sig.json").read_text("utf-8")),
            expected_trust_domain="production",
            expected_artifact_type="channel",
            expected_subject="channels/public.json",
            trust_roots=[self.prod_test_key.to_trust_root()],
            channel_sequence=3,
        )
        self.assertEqual(rb["targetVerifiedKeyIds"], [self.prod_test_key.key_id])

    def test_authorized_rollback_rejects_unauthenticated_malformed_or_revoked_targets(self):
        fx = self._build_fixture_corpus("hafs-p6c-rbauth", rights_cleared=True, approve_mutashabihat=True)
        rel1 = compose_standard_content_release(
            fx["corpus"], "2026-12-15-rb-r1", require_public_rights=True, strict_corpus_counts=False
        )
        rel2 = compose_standard_content_release(
            fx["corpus"],
            "2026-12-15-rb-r2",
            require_public_rights=True,
            strict_corpus_counts=False,
            predecessor=rel1,
        )
        prod_k2 = generate_ephemeral_signing_key("fathaker-prod-test-k2", "production", seed_bytes=bytes([0x22]) * 32)
        rogue_key = generate_ephemeral_signing_key("fathaker-prod-rogue", "production", seed_bytes=bytes([0x99]) * 32)
        out_dir = self.tmp_path / "rb_auth_repo"

        publish_content_release(
            rel1,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            release_sequence=1,
            channel_name="public",
            font_search_dirs=[self.font_dir],
        )
        publish_content_release(
            rel2,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key, prod_k2],
            release_sequence=2,
            channel_name="public",
            radio_catalog_revision="radio-v2",
            font_search_dirs=[self.font_dir],
        )

        ch_path = out_dir / "channels/public.json"
        ch_sig_path = out_dir / "channels/public.sig.json"
        orig_ch_bytes = ch_path.read_bytes()
        orig_ch_sig_bytes = ch_sig_path.read_bytes()

        r1_manifest_path = out_dir / "releases/2026-12-15-rb-r1/manifest.json"
        r1_sig_path = out_dir / "releases/2026-12-15-rb-r1/manifest.sig.json"
        orig_r1_manifest = r1_manifest_path.read_bytes()
        orig_r1_sig = r1_sig_path.read_bytes()

        def _assert_rejected(expected_exc, expected_code=None, **kwargs):
            call_kwargs = {
                "channel_name": "public",
                "target_release_id": "2026-12-15-rb-r1",
                "signing_keys": [self.prod_test_key],
                "reason": "Rollback auth test",
                "incident_id": "INC-AUTH-1",
                "trust_domain": "production",
            }
            call_kwargs.update(kwargs)
            with self.assertRaises(expected_exc) as ctx:
                publish_authorized_channel_rollback(out_dir, **call_kwargs)
            if expected_code is not None:
                self.assertEqual(ctx.exception.code, expected_code)
            # Channel pointer and signature on disk must remain completely untouched
            self.assertEqual(ch_path.read_bytes(), orig_ch_bytes)
            self.assertEqual(ch_sig_path.read_bytes(), orig_ch_sig_bytes)

        try:
            # 1. Missing target signature file -> MISSING_SIGNATURE
            r1_sig_path.unlink()
            _assert_rejected(SignatureVerificationError, "MISSING_SIGNATURE")

            # 2. Empty / non-JSON malformed target signature file -> MALFORMED_ENVELOPE
            r1_sig_path.write_text("{not-valid-json", encoding="utf-8")
            _assert_rejected(SignatureVerificationError, "MALFORMED_ENVELOPE")

            # 3. Malformed signature base64 / wrong length -> MALFORMED_SIGNATURE
            bad_env = json.loads(orig_r1_sig.decode("utf-8"))
            bad_env["signatures"][0]["signatureBase64"] = base64.b64encode(b"too-short").decode("ascii")
            r1_sig_path.write_bytes(canonical_json_bytes(bad_env))
            _assert_rejected(SignatureVerificationError, "MALFORMED_SIGNATURE")

            # 4. Corrupted 64-byte signature (bit flip) -> INVALID_SIGNATURE
            flipped_env = json.loads(orig_r1_sig.decode("utf-8"))
            raw_sig = bytearray(base64.b64decode(flipped_env["signatures"][0]["signatureBase64"]))
            raw_sig[0] ^= 0xFF
            flipped_env["signatures"][0]["signatureBase64"] = base64.b64encode(bytes(raw_sig)).decode("ascii")
            r1_sig_path.write_bytes(canonical_json_bytes(flipped_env))
            _assert_rejected(SignatureVerificationError, "INVALID_SIGNATURE")

            # 5. Tampered target manifest bytes with original signature -> PAYLOAD_HASH_MISMATCH
            r1_sig_path.write_bytes(orig_r1_sig)
            tampered_obj = json.loads(orig_r1_manifest.decode("utf-8"))
            tampered_obj["editionCode"] = "forged-edition"
            tampered_bytes = canonical_json_bytes_strict(tampered_obj)
            r1_manifest_path.write_bytes(tampered_bytes)
            _assert_rejected(SignatureVerificationError, "PAYLOAD_HASH_MISMATCH")

            # 6. Tampered target manifest with recomputed payloadSha256 (unsigned hash forge) -> INVALID_SIGNATURE
            forged_hash_env = json.loads(orig_r1_sig.decode("utf-8"))
            forged_hash_env["payloadSha256"] = hashlib.sha256(tampered_bytes).hexdigest()
            r1_sig_path.write_bytes(canonical_json_bytes(forged_hash_env))
            _assert_rejected(SignatureVerificationError, "INVALID_SIGNATURE")

            # 7. Target manifest signed by untrusted / rogue key -> UNKNOWN_KEY
            r1_manifest_path.write_bytes(orig_r1_manifest)
            rogue_env = sign_canonical_artifact(
                orig_r1_manifest,
                trust_domain="production",
                artifact_type="manifest",
                subject="releases/2026-12-15-rb-r1/manifest.json",
                signing_keys=[rogue_key],
            )
            r1_sig_path.write_bytes(canonical_json_bytes(rogue_env))
            _assert_rejected(SignatureVerificationError, "UNKNOWN_KEY")

            # 8. Cross-environment / private_development signature placed on production target -> TRUST_DOMAIN_MISMATCH
            dev_env = sign_canonical_artifact(
                orig_r1_manifest,
                trust_domain="private_development",
                artifact_type="manifest",
                subject="releases/2026-12-15-rb-r1/manifest.json",
                signing_keys=[self.dev_test_key],
            )
            r1_sig_path.write_bytes(canonical_json_bytes(dev_env))
            _assert_rejected(
                SignatureVerificationError,
                "TRUST_DOMAIN_MISMATCH",
                trust_roots=[self.prod_test_key.to_trust_root(), self.dev_test_key.to_trust_root()],
            )

            # 9. Wrong subject (valid R2 manifest + R2 sig copied into R1 directory!) -> SUBJECT_MISMATCH
            r2_manifest = (out_dir / "releases/2026-12-15-rb-r2/manifest.json").read_bytes()
            r2_sig = (out_dir / "releases/2026-12-15-rb-r2/manifest.sig.json").read_bytes()
            r1_manifest_path.write_bytes(r2_manifest)
            r1_sig_path.write_bytes(r2_sig)
            _assert_rejected(SignatureVerificationError, "SUBJECT_MISMATCH")

            # 10. Wrong artifactType (valid channel signature placed as manifest signature) -> ARTIFACT_TYPE_MISMATCH
            r1_manifest_path.write_bytes(orig_r1_manifest)
            ch_as_manifest_env = sign_canonical_artifact(
                orig_r1_manifest,
                trust_domain="production",
                artifact_type="channel",
                subject="releases/2026-12-15-rb-r1/manifest.json",
                signing_keys=[self.prod_test_key],
            )
            r1_sig_path.write_bytes(canonical_json_bytes(ch_as_manifest_env))
            _assert_rejected(SignatureVerificationError, "ARTIFACT_TYPE_MISMATCH")

            # 11. Valid R1 signature, but signing key is REVOKED in trust_roots policy -> REVOKED_KEY
            r1_sig_path.write_bytes(orig_r1_sig)
            _assert_rejected(
                SignatureVerificationError,
                "REVOKED_KEY",
                signing_keys=[prod_k2],
                trust_roots=[
                    self.prod_test_key.to_trust_root(status="revoked"),
                    prod_k2.to_trust_root(status="active"),
                ],
            )

            # 12. Valid R1 signature, but signing key is RETIRED before next_seq=3 -> RETIRED_KEY
            _assert_rejected(
                SignatureVerificationError,
                "RETIRED_KEY",
                signing_keys=[prod_k2],
                trust_roots=[
                    self.prod_test_key.to_trust_root(status="retiring", max_channel_sequence=2),
                    prod_k2.to_trust_root(status="active"),
                ],
            )

            # 13. Valid R1 signature signed by prod_test_key while rolling back with prod_k2 ONLY without trust_roots -> UNKNOWN_KEY
            _assert_rejected(
                SignatureVerificationError,
                "UNKNOWN_KEY",
                signing_keys=[prod_k2],
            )

            # 14. Empty trust_roots list fails closed -> UNKNOWN_KEY
            _assert_rejected(
                SignatureVerificationError,
                "UNKNOWN_KEY",
                trust_roots=[],
            )

            # 15. Path traversal target_release_id rejected -> ContentPublishError
            _assert_rejected(
                ContentPublishError,
                target_release_id="../channels",
            )

            # 16. Valid key-rotation rollback: R1 signed by k1 (still active), new channel signed by k2,
            #     with explicit trust_roots containing both k1 and k2 -> PASS!
            rb = publish_authorized_channel_rollback(
                out_dir,
                channel_name="public",
                target_release_id="2026-12-15-rb-r1",
                signing_keys=[prod_k2],
                trust_roots=[
                    self.prod_test_key.to_trust_root(status="active"),
                    prod_k2.to_trust_root(status="active"),
                ],
                reason="Key-rotation authorized rollback R2 -> R1",
                incident_id="INC-AUTH-ROTATE",
                trust_domain="production",
            )
            self.assertEqual(rb["channelSequence"], 3)
            self.assertEqual(
                sorted(rb["priorChannelVerifiedKeyIds"]),
                sorted([self.prod_test_key.key_id, prod_k2.key_id]),
            )
            self.assertEqual(rb["targetVerifiedKeyIds"], [self.prod_test_key.key_id])
            self.assertEqual(rb["signingKeyIds"], [prod_k2.key_id])
        finally:
            r1_manifest_path.write_bytes(orig_r1_manifest)
            r1_sig_path.write_bytes(orig_r1_sig)

    def test_authorized_rollback_authenticates_existing_channel_before_authorizing_new_state(self):
        fx = self._build_fixture_corpus("hafs-p6c-chauth", rights_cleared=True, approve_mutashabihat=True)
        rel1 = compose_standard_content_release(
            fx["corpus"], "2026-12-15-ch-r1", require_public_rights=True, strict_corpus_counts=False
        )
        rel2 = compose_standard_content_release(
            fx["corpus"],
            "2026-12-15-ch-r2",
            require_public_rights=True,
            strict_corpus_counts=False,
            predecessor=rel1,
        )
        prod_k2 = generate_ephemeral_signing_key("fathaker-prod-ch-k2", "production", seed_bytes=bytes([0x44]) * 32)
        rogue_key = generate_ephemeral_signing_key("fathaker-prod-ch-rogue", "production", seed_bytes=bytes([0x88]) * 32)
        out_dir = self.tmp_path / "ch_auth_repo"

        # Publish R1 signed by prod_test_key, then R2 signed by prod_k2 so existing channel uses prod_k2
        publish_content_release(
            rel1,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[self.prod_test_key],
            release_sequence=1,
            channel_name="public",
            font_search_dirs=[self.font_dir],
        )
        publish_content_release(
            rel2,
            out_dir,
            publication_mode="public_eligible",
            signing_keys=[prod_k2],
            release_sequence=2,
            channel_name="public",
            font_search_dirs=[self.font_dir],
        )

        ch_path = out_dir / "channels/public.json"
        ch_sig_path = out_dir / "channels/public.sig.json"
        orig_ch_bytes = ch_path.read_bytes()
        orig_ch_sig_bytes = ch_sig_path.read_bytes()
        active_roots = [self.prod_test_key.to_trust_root(status="active"), prod_k2.to_trust_root(status="active")]

        def _assert_rejected(expected_exc, expected_code=None, **kwargs):
            snap_ch = ch_path.read_bytes() if ch_path.exists() else None
            snap_sig = ch_sig_path.read_bytes() if ch_sig_path.exists() else None
            call_kwargs = {
                "channel_name": "public",
                "target_release_id": "2026-12-15-ch-r1",
                "signing_keys": [prod_k2],
                "trust_roots": active_roots,
                "reason": "Existing channel auth verification test",
                "incident_id": "INC-CH-AUTH-001",
                "trust_domain": "production",
            }
            call_kwargs.update(kwargs)
            with self.assertRaises(expected_exc) as ctx:
                publish_authorized_channel_rollback(out_dir, **call_kwargs)
            if expected_code is not None:
                self.assertEqual(ctx.exception.code, expected_code)
            self.assertEqual(ch_path.read_bytes() if ch_path.exists() else None, snap_ch)
            self.assertEqual(ch_sig_path.read_bytes() if ch_sig_path.exists() else None, snap_sig)

        try:
            # 1. Missing existing channel signature -> MISSING_SIGNATURE
            ch_sig_path.unlink()
            _assert_rejected(SignatureVerificationError, "MISSING_SIGNATURE")

            # 2. Malformed / non-JSON existing channel signature -> MALFORMED_ENVELOPE
            ch_sig_path.write_text("{broken-json", encoding="utf-8")
            _assert_rejected(SignatureVerificationError, "MALFORMED_ENVELOPE")

            # 3. Tampered existing channel JSON (forged channelSequence) with original sig -> PAYLOAD_HASH_MISMATCH
            ch_sig_path.write_bytes(orig_ch_sig_bytes)
            tampered_ch = json.loads(orig_ch_bytes.decode("utf-8"))
            tampered_ch["channelSequence"] = 99
            tampered_ch_bytes = canonical_json_bytes(tampered_ch)
            ch_path.write_bytes(tampered_ch_bytes)
            _assert_rejected(SignatureVerificationError, "PAYLOAD_HASH_MISMATCH")

            # 4. Tampered existing channel JSON with recomputed payloadSha256 -> INVALID_SIGNATURE
            forged_sig = json.loads(orig_ch_sig_bytes.decode("utf-8"))
            forged_sig["payloadSha256"] = hashlib.sha256(tampered_ch_bytes).hexdigest()
            ch_sig_path.write_bytes(canonical_json_bytes(forged_sig))
            _assert_rejected(SignatureVerificationError, "INVALID_SIGNATURE")

            # 5. Existing channel signed by untrusted/rogue key -> UNKNOWN_KEY
            ch_path.write_bytes(orig_ch_bytes)
            rogue_ch_sig = sign_canonical_artifact(
                orig_ch_bytes,
                trust_domain="production",
                artifact_type="channel",
                subject="channels/public.json",
                signing_keys=[rogue_key],
            )
            ch_sig_path.write_bytes(canonical_json_bytes(rogue_ch_sig))
            _assert_rejected(SignatureVerificationError, "UNKNOWN_KEY")

            # 6. Existing channel signed in wrong trust domain -> TRUST_DOMAIN_MISMATCH
            dev_ch_sig = sign_canonical_artifact(
                orig_ch_bytes,
                trust_domain="private_development",
                artifact_type="channel",
                subject="channels/public.json",
                signing_keys=[self.dev_test_key],
            )
            ch_sig_path.write_bytes(canonical_json_bytes(dev_ch_sig))
            _assert_rejected(
                SignatureVerificationError,
                "TRUST_DOMAIN_MISMATCH",
                trust_roots=active_roots + [self.dev_test_key.to_trust_root()],
            )

            # 7. Wrong artifactType on existing channel signature -> ARTIFACT_TYPE_MISMATCH
            wrong_type_sig = sign_canonical_artifact(
                orig_ch_bytes,
                trust_domain="production",
                artifact_type="manifest",
                subject="channels/public.json",
                signing_keys=[prod_k2],
            )
            ch_sig_path.write_bytes(canonical_json_bytes(wrong_type_sig))
            _assert_rejected(SignatureVerificationError, "ARTIFACT_TYPE_MISMATCH")

            # 8. Wrong subject on existing channel signature -> SUBJECT_MISMATCH
            wrong_subj_sig = sign_canonical_artifact(
                orig_ch_bytes,
                trust_domain="production",
                artifact_type="channel",
                subject="channels/other.json",
                signing_keys=[prod_k2],
            )
            ch_sig_path.write_bytes(canonical_json_bytes(wrong_subj_sig))
            _assert_rejected(SignatureVerificationError, "SUBJECT_MISMATCH")

            # 9. Valid existing channel signature, but its signing key (prod_k2) is REVOKED -> REVOKED_KEY
            ch_sig_path.write_bytes(orig_ch_sig_bytes)
            _assert_rejected(
                SignatureVerificationError,
                "REVOKED_KEY",
                signing_keys=[self.prod_test_key],
                trust_roots=[
                    self.prod_test_key.to_trust_root(status="active"),
                    prod_k2.to_trust_root(status="revoked"),
                ],
            )

            # 10. Existing channel validly signed by active prod_k2, while target R1 key is REVOKED -> REVOKED_KEY
            _assert_rejected(
                SignatureVerificationError,
                "REVOKED_KEY",
                signing_keys=[prod_k2],
                trust_roots=[
                    self.prod_test_key.to_trust_root(status="revoked"),
                    prod_k2.to_trust_root(status="active"),
                ],
            )

            # 11. Both existing channel (prod_k2) and target R1 (prod_test_key) authenticated -> PASS
            rb = publish_authorized_channel_rollback(
                out_dir,
                channel_name="public",
                target_release_id="2026-12-15-ch-r1",
                signing_keys=[prod_k2],
                trust_roots=active_roots,
                reason="Authenticated existing channel + target rollback",
                incident_id="INC-CH-AUTH-OK",
                trust_domain="production",
            )
            self.assertEqual(rb["channelSequence"], 3)
            self.assertEqual(rb["priorChannelVerifiedKeyIds"], [prod_k2.key_id])
            self.assertEqual(rb["targetVerifiedKeyIds"], [self.prod_test_key.key_id])
        finally:
            ch_path.write_bytes(orig_ch_bytes)
            ch_sig_path.write_bytes(orig_ch_sig_bytes)

    def test_pg_runtime_security_preflight_fails_closed_on_non_postgresql(self):
        fake_sqlite_conn = SimpleNamespace(vendor="sqlite")
        report = run_pg_runtime_security_preflight(db_connection=fake_sqlite_conn)
        self.assertFalse(report.passed)
        self.assertIn("NON_POSTGRESQL_BACKEND", [f.code for f in report.findings])
        if connection.vendor != "postgresql":
            with self.assertRaises(CommandError):
                call_command("check_pg_runtime_security", stdout=StringIO(), stderr=StringIO())


def _create_full_locked_fixture_graph(suffix: str = "pg1", *, create_release: bool = True):
    """Build a complete QuranCore graph including a locked ContentRelease for DB immutability tests."""
    def mk_sv(code, kind):
        res, _ = SourceResource.objects.get_or_create(
            code=f"{code}-{suffix}",
            defaults={
                "provider": "PG Test",
                "display_name": code,
                "official_url": f"https://example.invalid/{code}",
                "resource_kind": kind,
                "default_authors": "PG QA",
            },
        )
        return SourceVersion.objects.create(
            resource=res,
            version_label="v1",
            upstream_updated_on=datetime.date(2026, 12, 15),
            archive_filename=f"{code}.zip",
            archive_sha256=canonical_json_sha256([code, suffix, "arch"]),
            extracted_filename=f"{code}.json",
            extracted_sha256=canonical_json_sha256([code, suffix, "ext"]),
            required_attribution="PG QA Attribution",
            license_name="Synthetic Test License",
            license_evidence="Synthetic PG QA test clearance",
            rights_status="cleared_with_attribution",
            rights_cleared=True,
        )

    sv_meta = mk_sv("pg-meta", "quran_metadata")
    sv_hafs = mk_sv("pg-hafs", "quran_script")
    sv_layout = mk_sv("pg-layout", "mushaf_layout")
    sv_layout_equiv = mk_sv("pg-layout-equiv", "mushaf_layout")
    sv_font = mk_sv("pg-font", "font_binary")
    sv_mut = mk_sv("pg-mut", "mutashabihat")

    batch = SourceImportBatch.objects.create(
        slug=f"pg-batch-{suffix}",
        run_id=f"run-{suffix}",
        source_version=sv_mut,
        importer_name="pg_test",
        status="succeeded",
    )
    raw_rec = RawSourceRecord.objects.create(
        import_batch=batch,
        record_kind="mutashabihat_phrase",
        external_key="p1",
        payload_json={"id": 1},
        raw_payload_sha256=canonical_json_sha256({"id": 1}),
    )

    corpus = QuranCorpus.objects.create(
        code=f"pg-corpus-{suffix}",
        name_arabic="مصحف اختباري",
        name_english="PG Corpus",
        riwayah="hafs_an_asim",
        counting_tradition="kufi",
        expected_surah_count=1,
        expected_ayah_count=2,
        expected_token_count=4,
        expected_semantic_word_count=2,
    )
    surah = Surah.objects.create(
        corpus=corpus,
        surah_number=1,
        name_arabic="الفاتحة",
        name_arabic_tashkeel="سُورَةُ الْفَاتِحَةِ",
        name_without_tashkeel="الفاتحة",
        name_simple="Al-Fatihah",
        name_transliterated="Al-Fatihah",
        revelation_place="makkah",
        revelation_order=5,
        verses_count=2,
        bismillah_pre=False,
        source_version=sv_meta,
    )
    a1 = Ayah.objects.create(
        corpus=corpus, surah=surah, number_in_surah=1, number_in_corpus=1, verse_key="1:1",
        semantic_words_count=1, juz_number=1, hizb_number=1, rub_number=1, manzil_number=1, ruku_number=1,
        source_version=sv_meta,
    )
    a2 = Ayah.objects.create(
        corpus=corpus, surah=surah, number_in_surah=2, number_in_corpus=2, verse_key="1:2",
        semantic_words_count=1, juz_number=1, hizb_number=1, rub_number=1, manzil_number=1, ruku_number=1,
        source_version=sv_meta,
    )
    t1 = QuranToken.objects.create(
        corpus=corpus, ayah=a1, global_token_index=1, position_in_ayah=1, location="1:1:1", token_kind="word", source_version=sv_hafs
    )
    t2 = QuranToken.objects.create(
        corpus=corpus, ayah=a1, global_token_index=2, position_in_ayah=2, location="1:1:2", token_kind="end_marker", source_version=sv_hafs
    )
    t3 = QuranToken.objects.create(
        corpus=corpus, ayah=a2, global_token_index=3, position_in_ayah=1, location="1:2:1", token_kind="word", source_version=sv_hafs
    )
    t4 = QuranToken.objects.create(
        corpus=corpus, ayah=a2, global_token_index=4, position_in_ayah=2, location="1:2:2", token_kind="end_marker", source_version=sv_hafs
    )
    div = QuranDivision.objects.create(
        corpus=corpus, division_type="juz", number=1, first_ayah=a1, last_ayah=a2, verses_count=2, source_version=sv_meta
    )

    sv_var = ScriptVariant.objects.create(
        corpus=corpus, code="qpc_hafs", version="v1", display_name="Hafs",
        encoding_kind="unicode", unicode_policy="preserve_raw", token_join_separator=" ",
        is_canonical_copy_text=True, is_searchable_text=True,
        source_version=sv_hafs, token_count=4, content_sha256=canonical_json_sha256(["a", "b", "c", "d"]),
        validation_status="staged", distribution_eligible=True, is_active=True,
    )
    tst1 = TokenScriptText.objects.create(script_variant=sv_var, token=t1, text_raw="بِسۡمِ")
    TokenScriptText.objects.create(script_variant=sv_var, token=t2, text_raw="١")
    TokenScriptText.objects.create(script_variant=sv_var, token=t3, text_raw="ٱلۡحَمۡدُ")
    TokenScriptText.objects.create(script_variant=sv_var, token=t4, text_raw="٢")
    sv_var.validation_status = "validated"
    sv_var.save()

    spv = SearchProfileVersion.objects.create(
        corpus=corpus, code="default-search", version="v1", algorithm_version="norm-v1",
        source_script_variant=sv_var, ayah_count=2, profile_sha256=canonical_json_sha256("sp"),
        validation_status="staged", is_active=True,
    )
    asp1 = AyahSearchProfile.objects.create(
        profile_version=spv, ayah=a1, legacy_display_text="بِسْمِ", legacy_plain_text="بسم",
        uthmani_words_text="بِسۡمِ", uthmani_no_tashkeel="بسم", uthmani_folded="بسم",
        derived_sha256=canonical_json_sha256("asp1"),
    )
    AyahSearchProfile.objects.create(
        profile_version=spv, ayah=a2, legacy_display_text="الْحَمْدُ", legacy_plain_text="الحمد",
        uthmani_words_text="ٱلۡحَمۡدُ", uthmani_no_tashkeel="ٱلحمد", uthmani_folded="الحمد",
        derived_sha256=canonical_json_sha256("asp2"),
    )
    spv.validation_status = "validated"
    spv.save()

    ed = MushafEdition.objects.create(
        corpus=corpus, code=f"madani-{suffix}", name_arabic="المدينة", name_english="Madani",
        expected_page_count=1, nominal_lines_per_page=15,
    )
    layout = MushafLayoutVersion.objects.create(
        edition=ed, version="v1", source_version=sv_layout,
        layout_source_sha256=canonical_json_sha256("lsrc"), content_sha256=canonical_json_sha256("lcnt"),
        page_count=1, line_count=1, ayah_line_count=1, covered_token_count=4,
        validation_status="staged", distribution_eligible=True, is_active=True,
    )
    page = MushafPage.objects.create(
        layout_version=layout, page_number=1, line_count=1, first_token=t1, last_token=t4,
        first_global_token_index=1, last_global_token_index=4, first_ayah=a1, last_ayah=a2,
    )
    line = MushafLine.objects.create(
        layout_version=layout, page=page, line_number=1, line_type="ayah",
        first_token=t1, last_token=t4, first_global_token_index=1, last_global_token_index=4,
    )
    layout.equivalent_source_versions.add(sv_layout_equiv)
    layout.validation_status = "validated"
    layout.save()

    pack = AssetPack.objects.create(
        code=f"font-pack-{suffix}", version="v1", display_name="Font Pack",
        pack_tier="tier1_essential", asset_kind="font_binary", file_count=1,
        total_raw_bytes=16, total_transfer_bytes=16, manifest_sha256=canonical_json_sha256("fp"),
        source_version=sv_font, distribution_approved=True,
    )
    afile = AssetFile.objects.create(
        pack=pack, relative_path="fonts/test.woff2", media_type="font/woff2", byte_length=16, sha256="a" * 64
    )
    sfc = ScriptFontCompatibility.objects.create(
        script_variant=sv_var, font_pack=pack, compatibility_status="compatible",
        cmap_coverage_passed=True, unique_codepoints_checked=5, missing_codepoints_count=0,
        distribution_eligible=True,
    )
    rp = RenderProfile.objects.create(
        corpus=corpus, code=f"rp-{suffix}", version="v1", display_name="RP",
        reading_mode="printed_fixed_page", script_variant=sv_var, layout_version=layout,
        font_pack=pack, rendering_engine="digital_khatt_native_ot", algorithm_version="v1",
        profile_sha256=canonical_json_sha256("rp"), validation_status="validated",
        distribution_eligible=True, is_active=True,
    )

    corr = EditorialCorrection.objects.create(
        source_resource=sv_mut.resource, source_version=sv_mut, target_entity="mutashabihat_phrase",
        target_key="1", revision_number=1, original_value_json={"w": 1}, action="replace",
        replacement_value_json={"w": 1}, reason="Audit test", review_status="approved", reviewer_id="qa",
    )

    phrase = MutashabihatPhrase.objects.create(
        corpus=corpus, source_version=sv_mut, import_batch=batch, raw_source_record=raw_rec,
        external_phrase_id=1, source_ayah=a1, original_source_word_from=1, original_source_word_to=1,
        source_word_from=1, source_word_to=1, source_start_token=t1, source_end_token=t1,
        source_range_valid=True, review_status="approved", approval_source="local_editorial",
        reviewed_by="scholar", applied_correction=corr,
    )
    occ1 = MutashabihatOccurrence.objects.create(
        corpus=corpus, source_version=sv_mut, phrase=phrase, ayah=a1, raw_source_record=raw_rec,
        raw_sequence_index=0, original_word_from=1, original_word_to=1, word_from=1, word_to=1,
        start_token=t1, end_token=t1, start_global_token_index=1, end_global_token_index=1,
        range_valid=True, is_source_ayah=True, review_status="approved", approval_source="local_editorial",
        reviewed_by="scholar", applied_correction=corr,
    )
    occ2 = MutashabihatOccurrence.objects.create(
        corpus=corpus, source_version=sv_mut, phrase=phrase, ayah=a2, raw_source_record=raw_rec,
        raw_sequence_index=1, original_word_from=1, original_word_to=1, word_from=1, word_to=1,
        start_token=t3, end_token=t3, start_global_token_index=3, end_global_token_index=3,
        range_valid=True, is_source_ayah=False, review_status="approved", approval_source="local_editorial",
        reviewed_by="scholar", applied_correction=corr,
    )

    rel = None
    if create_release:
        rel = ContentRelease.objects.create(release_id=f"pg-rel-{suffix}", schema_version=2, corpus=corpus, status="draft")
        pin_source_version(rel, sv_meta)
        pin_source_version(rel, sv_hafs)
        pin_source_version(rel, sv_layout)
        pin_source_version(rel, sv_font)
        pin_source_version(rel, sv_mut)
        pin_script_variant(rel, sv_var)
        pin_search_profile(rel, spv)
        pin_mushaf_layout(rel, layout)
        pin_asset_pack(rel, pack)
        pin_render_profile(rel, rp)
        pin_mutashabihat_snapshot(rel, sv_mut, allow_empty=False)

    return {
        "corpus": corpus, "surah": surah, "a1": a1, "a2": a2, "t1": t1, "t4": t4, "div": div,
        "sv_meta": sv_meta, "sv_hafs": sv_hafs, "sv_layout": sv_layout, "sv_layout_equiv": sv_layout_equiv,
        "sv_font": sv_font, "sv_mut": sv_mut, "raw_rec": raw_rec, "sv_var": sv_var, "tst1": tst1,
        "spv": spv, "asp1": asp1, "ed": ed, "layout": layout, "page": page, "line": line,
        "pack": pack, "afile": afile, "sfc": sfc, "rp": rp, "corr": corr,
        "phrase": phrase, "occ1": occ1, "occ2": occ2, "rel": rel,
    }


class Phase6CPostgreSQLImmutabilityTests(TestCase):
    """Adversarial raw SQL, bulk, through-table, cascade, and workflow tests against real PostgreSQL."""

    def _assert_sql_blocked(self, sql: str, params: list | None = None, label: str = ""):
        with self.assertRaises(IntegrityError, msg=f"Expected DB_IMMUTABLE block for {label}: {sql}") as ctx:
            with transaction.atomic():
                with connection.cursor() as cur:
                    cur.execute(sql, params or [])
        self.assertIn("DB_IMMUTABLE", str(ctx.exception), label)

    def test_postgres_raw_sql_bulk_through_table_cascade_and_editorial_workflows(self):
        if connection.vendor != "postgresql":
            self.skipTest("PostgreSQL DB-level trigger test runs on PostgreSQL backend.")

        fx = _create_full_locked_fixture_graph("raw1")
        rel = fx["rel"]

        # While still DRAFT: valid pin updates & draft mutations succeed
        extra_sv = SourceVersion.objects.create(
            resource=fx["sv_meta"].resource, version_label="v2-draft",
            upstream_updated_on=datetime.date(2026, 12, 15),
            archive_filename="a2.zip", archive_sha256="b" * 64,
            extracted_filename="e2.json", extracted_sha256="c" * 64,
            required_attribution="Draft", license_name="Synthetic", license_evidence="Synthetic QA",
            rights_status="cleared_with_attribution", rights_cleared=True,
        )
        validate_release(rel, require_public_rights=True, validate_corpus=False)
        approve_release(rel)
        publish_release(rel, require_public_rights=True, validate_corpus=False)

        # 1. Locked ContentRelease metadata mutation, un-publish, and DELETE -> BLOCKED
        self._assert_sql_blocked(
            "UPDATE quran_core_contentrelease SET manifest_sha256 = %s WHERE id = %s",
            ["f" * 64, rel.id],
            "ContentRelease.manifest_sha256",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_contentrelease SET status = 'draft' WHERE id = %s",
            [rel.id],
            "ContentRelease un-publish",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentrelease WHERE id = %s",
            [rel.id],
            "ContentRelease delete",
        )

        # 2. All 8 ContentRelease* pin / through tables (INSERT / UPDATE / DELETE) -> BLOCKED
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleasesourceversion WHERE release_id = %s",
            [rel.id],
            "ContentReleaseSourceVersion delete",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_contentreleasemutashabihat SET pinned_approved_phrase_count = 999 WHERE release_id = %s",
            [rel.id],
            "ContentReleaseMutashabihat update",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleasemutashabihat WHERE release_id = %s",
            [rel.id],
            "ContentReleaseMutashabihat delete",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_contentreleasescriptvariant SET pinned_content_sha256 = %s WHERE release_id = %s",
            ["0" * 64, rel.id],
            "ContentReleaseScriptVariant update",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleasesearchprofile WHERE release_id = %s",
            [rel.id],
            "ContentReleaseSearchProfile delete",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleasemushaflayout WHERE release_id = %s",
            [rel.id],
            "ContentReleaseMushafLayout delete",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleaserenderprofile WHERE release_id = %s",
            [rel.id],
            "ContentReleaseRenderProfile delete",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleaseassetpack WHERE release_id = %s",
            [rel.id],
            "ContentReleaseAssetPack delete",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_contentreleasecorrection WHERE release_id = %s",
            [rel.id],
            "ContentReleaseCorrection delete",
        )
        self._assert_sql_blocked(
            """INSERT INTO quran_core_contentreleasesourceversion
               (release_id, source_version_id, source_resource_id, pinned_archive_sha256,
                pinned_extracted_sha256, pinned_rights_status, pinned_rights_cleared, pinned_at)
               VALUES (%s, %s, %s, %s, %s, 'cleared_with_attribution', true, NOW())""",
            [rel.id, extra_sv.id, extra_sv.resource_id, "b" * 64, "c" * 64],
            "ContentReleaseSourceVersion insert on locked release",
        )

        # 3. Canonical Quran corpus & identities -> BLOCKED
        self._assert_sql_blocked(
            "UPDATE quran_core_qurancorpus SET code = 'tampered' WHERE id = %s",
            [fx["corpus"].id],
            "QuranCorpus update",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_surah SET name_arabic = 'محرف' WHERE id = %s",
            [fx["surah"].id],
            "Surah update",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_ayah SET verse_key = '99:99' WHERE id = %s",
            [fx["a1"].id],
            "Ayah update",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_qurantoken SET location = '99:99:1' WHERE id = %s",
            [fx["t1"].id],
            "QuranToken update",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_qurandivision WHERE id = %s",
            [fx["div"].id],
            "QuranDivision delete",
        )

        # 4. RawSourceRecord append-only -> BLOCKED
        self._assert_sql_blocked(
            "UPDATE quran_core_rawsourcerecord SET external_key = 'p999' WHERE id = %s",
            [fx["raw_rec"].id],
            "RawSourceRecord update",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_rawsourcerecord WHERE id = %s",
            [fx["raw_rec"].id],
            "RawSourceRecord delete",
        )

        # 5. TokenScriptText, AyahSearchProfile, MushafPage, MushafLine, M2M through-table -> BLOCKED
        self._assert_sql_blocked(
            "UPDATE quran_core_tokenscripttext SET text_raw = 'بَسۡمِ' WHERE id = %s",
            [fx["tst1"].id],
            "TokenScriptText raw SQL diacritic tamper",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_ayahsearchprofile SET uthmani_folded = 'محرف' WHERE id = %s",
            [fx["asp1"].id],
            "AyahSearchProfile raw SQL tamper",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_mushafpage SET line_count = 99 WHERE id = %s",
            [fx["page"].id],
            "MushafPage raw SQL tamper",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_mushafline SET line_number = 99 WHERE id = %s",
            [fx["line"].id],
            "MushafLine raw SQL tamper",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_mushaflayoutversion_equivalent_source_versions WHERE mushaflayoutversion_id = %s",
            [fx["layout"].id],
            "M2M equivalent_source_versions delete",
        )
        self._assert_sql_blocked(
            "INSERT INTO quran_core_mushaflayoutversion_equivalent_source_versions (mushaflayoutversion_id, sourceversion_id) VALUES (%s, %s)",
            [fx["layout"].id, extra_sv.id],
            "M2M equivalent_source_versions insert",
        )

        # 6. AssetPack / AssetFile (including CASCADE delete!), RenderProfile, SourceVersion, EditorialCorrection -> BLOCKED
        self._assert_sql_blocked(
            "DELETE FROM quran_core_assetfile WHERE id = %s",
            [fx["afile"].id],
            "AssetFile delete",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_assetfile SET sha256 = %s WHERE id = %s",
            ["9" * 64, fx["afile"].id],
            "AssetFile sha256 tamper",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_assetpack WHERE id = %s",
            [fx["pack"].id],
            "AssetPack cascade delete",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_renderprofile SET rendering_engine = 'tampered' WHERE id = %s",
            [fx["rp"].id],
            "RenderProfile update",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_sourceversion SET archive_sha256 = %s WHERE id = %s",
            ["e" * 64, fx["sv_hafs"].id],
            "SourceVersion immutable archive_sha256",
        )
        self._assert_sql_blocked(
            "UPDATE quran_core_editorialcorrection SET reason = 'ok', action = 'delete' WHERE id = %s",
            [fx["corr"].id],
            "EditorialCorrection immutable action",
        )

        # 7. Mutashabihat provenance blocked, while valid live editorial review workflow STILL SUCCEEDS!
        self._assert_sql_blocked(
            "UPDATE quran_core_mutashabihatphrase SET original_source_word_from = 99 WHERE id = %s",
            [fx["phrase"].id],
            "MutashabihatPhrase provenance",
        )
        self._assert_sql_blocked(
            "DELETE FROM quran_core_mutashabihatoccurrence WHERE id = %s",
            [fx["occ1"].id],
            "MutashabihatOccurrence delete on pinned source",
        )
        # Valid live editorial updates succeed cleanly without touching the frozen release snapshot!
        with connection.cursor() as cur:
            cur.execute(
                "UPDATE quran_core_mutashabihatphrase SET review_status = 'needs_review', approval_source = 'unverified' WHERE id = %s",
                [fx["phrase"].id],
            )
            cur.execute(
                "UPDATE quran_core_sourceversion SET rights_cleared = false WHERE id = %s",
                [fx["sv_meta"].id],
            )
            # Valid status transition published -> superseded succeeds
            cur.execute(
                "UPDATE quran_core_contentrelease SET status = 'superseded' WHERE id = %s",
                [rel.id],
            )
        # Superseded -> published (re-publishing) is blocked
        self._assert_sql_blocked(
            "UPDATE quran_core_contentrelease SET status = 'published' WHERE id = %s",
            [rel.id],
            "ContentRelease superseded -> published",
        )
        # Direct INSERT into locked status is blocked
        self._assert_sql_blocked(
            """INSERT INTO quran_core_contentrelease
               (release_id, schema_version, corpus_id, status, input_manifest_json, manifest_sha256,
                validation_report_json, created_at, published_at)
               VALUES ('forged-direct-pub', 2, %s, 'published', '{}'::jsonb, %s, '{}'::jsonb, NOW(), NOW())""",
            [fx["corpus"].id, "a" * 64],
            "ContentRelease direct INSERT published",
        )
        # Mutating created_at on locked ContentRelease is blocked
        self._assert_sql_blocked(
            "UPDATE quran_core_contentrelease SET created_at = NOW() - INTERVAL '10 days' WHERE id = %s",
            [rel.id],
            "ContentRelease locked created_at",
        )


class Phase6CPostgreSQLConcurrencyAndRoleTests(TransactionTestCase):
    """Real multi-connection concurrent publication+mutation and least-privilege DB role tests."""

    def test_concurrent_publication_blocks_racing_pin_mutation_on_postgresql(self):
        if connection.vendor != "postgresql":
            self.skipTest("PostgreSQL concurrency test runs on PostgreSQL backend.")

        fx = _create_full_locked_fixture_graph("conc1")
        rel = fx["rel"]
        validate_release(rel, require_public_rights=True, validate_corpus=False)
        approve_release(rel)

        # Create an extra source version that Thread B will race to pin while Thread A publishes
        race_res = SourceResource.objects.create(
            code="pg-race-res", provider="QA", display_name="Race", official_url="https://example.invalid/race",
            resource_kind="quran_metadata",
        )
        race_sv = SourceVersion.objects.create(
            resource=race_res, version_label="v1", upstream_updated_on=datetime.date(2026, 12, 15),
            archive_filename="r.zip", archive_sha256="d" * 64,
            extracted_filename="r.json", extracted_sha256="e" * 64,
            required_attribution="Race", license_name="Synthetic", license_evidence="Synthetic QA",
            rights_status="cleared_with_attribution", rights_cleared=True,
        )

        pub_locked = threading.Event()
        mutator_started = threading.Event()
        mutator_result: dict = {}

        def publisher_thread():
            close_old_connections()
            try:
                with transaction.atomic():
                    # Acquire canonical step-1 lock (QuranCorpus FOR NO KEY UPDATE), matching publish_release()
                    QuranCorpus.objects.select_for_update(no_key=True).get(pk=rel.corpus_id)
                    locked = ContentRelease.objects.select_for_update().get(pk=rel.pk)
                    pub_locked.set()
                    mutator_started.wait(timeout=5)
                    # Hold lock briefly so mutator definitely hits FOR SHARE wait inside trigger
                    time.sleep(0.25)
                    publish_release(locked, require_public_rights=True, validate_corpus=False)
            finally:
                close_old_connections()

        def mutator_thread():
            close_old_connections()
            try:
                pub_locked.wait(timeout=5)
                mutator_started.set()
                with transaction.atomic():
                    with connection.cursor() as cur:
                        cur.execute(
                            """INSERT INTO quran_core_contentreleasesourceversion
                               (release_id, source_version_id, source_resource_id, pinned_archive_sha256,
                                pinned_extracted_sha256, pinned_rights_status, pinned_rights_cleared, pinned_at)
                               VALUES (%s, %s, %s, %s, %s, 'cleared_with_attribution', true, NOW())""",
                            [rel.id, race_sv.id, race_res.id, "d" * 64, "e" * 64],
                        )
                mutator_result["outcome"] = "UNEXPECTED_SUCCESS"
            except IntegrityError as exc:
                mutator_result["outcome"] = "BLOCKED"
                mutator_result["error"] = str(exc)
            finally:
                close_old_connections()

        t_pub = threading.Thread(target=publisher_thread)
        t_mut = threading.Thread(target=mutator_thread)
        t_pub.start()
        t_mut.start()
        t_pub.join(timeout=15)
        t_mut.join(timeout=15)

        self.assertEqual(mutator_result.get("outcome"), "BLOCKED", mutator_result)
        self.assertIn("DB_IMMUTABLE", mutator_result.get("error", ""))
        rel.refresh_from_db()
        self.assertEqual(rel.status, "published")
        self.assertFalse(
            ContentReleaseSourceVersion.objects.filter(release=rel, source_version=race_sv).exists()
        )

    def test_single_transaction_create_and_publish_serializes_concurrent_token_mutation(self):
        if connection.vendor != "postgresql":
            self.skipTest("PostgreSQL concurrency test runs on PostgreSQL backend.")

        # Build a corpus with NO ContentRelease rows yet; Thread A will create + pin + publish
        # the first ContentRelease in a single transaction while Thread B races to mutate QuranToken.
        fx = _create_full_locked_fixture_graph("conc2", create_release=False)
        corpus = fx["corpus"]

        pub_locked = threading.Event()
        mutator_started = threading.Event()
        mutator_result: dict = {}

        def publisher_thread():
            close_old_connections()
            try:
                with transaction.atomic():
                    QuranCorpus.objects.select_for_update(no_key=True).get(pk=corpus.pk)
                    pub_locked.set()
                    mutator_started.wait(timeout=5)
                    time.sleep(0.25)
                    new_rel = ContentRelease.objects.create(
                        release_id="pg-rel-conc2-single-tx",
                        schema_version=2,
                        corpus=corpus,
                        status="draft",
                    )
                    pin_source_version(new_rel, fx["sv_meta"])
                    pin_source_version(new_rel, fx["sv_hafs"])
                    pin_source_version(new_rel, fx["sv_layout"])
                    pin_source_version(new_rel, fx["sv_font"])
                    pin_source_version(new_rel, fx["sv_mut"])
                    pin_script_variant(new_rel, fx["sv_var"])
                    pin_search_profile(new_rel, fx["spv"])
                    pin_mushaf_layout(new_rel, fx["layout"])
                    pin_asset_pack(new_rel, fx["pack"])
                    pin_render_profile(new_rel, fx["rp"])
                    pin_mutashabihat_snapshot(new_rel, fx["sv_mut"], allow_empty=False)
                    validate_release(new_rel, require_public_rights=True, validate_corpus=False)
                    approve_release(new_rel)
                    publish_release(new_rel, require_public_rights=True, validate_corpus=False)
            finally:
                close_old_connections()

        def mutator_thread():
            close_old_connections()
            try:
                pub_locked.wait(timeout=5)
                mutator_started.set()
                with transaction.atomic():
                    with connection.cursor() as cur:
                        cur.execute(
                            "UPDATE quran_core_qurantoken SET location = '99:99:1' WHERE id = %s",
                            [fx["t1"].id],
                        )
                mutator_result["outcome"] = "UNEXPECTED_SUCCESS"
            except IntegrityError as exc:
                mutator_result["outcome"] = "BLOCKED"
                mutator_result["error"] = str(exc)
            finally:
                close_old_connections()

        t_pub = threading.Thread(target=publisher_thread)
        t_mut = threading.Thread(target=mutator_thread)
        t_pub.start()
        t_mut.start()
        t_pub.join(timeout=15)
        t_mut.join(timeout=15)

        self.assertEqual(mutator_result.get("outcome"), "BLOCKED", mutator_result)
        self.assertIn("DB_IMMUTABLE", mutator_result.get("error", ""))
        fx["t1"].refresh_from_db()
        self.assertEqual(fx["t1"].location, "1:1:1")

    def test_ordinary_least_privilege_postgres_role_cannot_bypass_or_disable_triggers(self):
        if connection.vendor != "postgresql":
            self.skipTest("PostgreSQL role test runs on PostgreSQL backend.")

        import psycopg

        fx = _create_full_locked_fixture_graph("role1")
        rel = fx["rel"]
        validate_release(rel, require_public_rights=True, validate_corpus=False)
        approve_release(rel)
        publish_release(rel, require_public_rights=True, validate_corpus=False)

        role_name = "fathaker_app_roletest"
        role_pw = "fathaker_app_roletest_pw_123"
        rogue_schema = "fathaker_rogue_schema_test"
        db_settings = connection.settings_dict
        db_name = db_settings["NAME"]

        assert_provisioned_disposable_pg_target(db_settings)
        with connection.cursor() as cur:
            cur.execute(
                f"""
                DO $$
                BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{role_name}') THEN
                        CREATE ROLE {role_name} LOGIN PASSWORD '{role_pw}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
                    END IF;
                END$$;
                GRANT CONNECT ON DATABASE "{db_name}" TO {role_name};
                GRANT USAGE ON SCHEMA public TO {role_name};
                GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {role_name};
                GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {role_name};
                REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM PUBLIC, {role_name};
                """
            )
            # 0a. Deployment preflight MUST FAIL clearly for the migration/superuser role itself
            owner_report = run_pg_runtime_security_preflight(db_connection=connection)
            self.assertFalse(owner_report.passed)
            owner_codes = {f.code for f in owner_report.findings}
            self.assertTrue(
                owner_codes & {"RUNTIME_ROLE_EXCESSIVE_ATTRIBUTES", "RUNTIME_ROLE_OWNS_DATABASE", "RUNTIME_ROLE_OWNS_QURAN_TABLES"},
                f"Expected owner/elevated preflight failure, got {owner_codes}",
            )

            # 0b. Before DBA database-wide TEMP provisioning, preflight MUST FAIL on TEMP inherited from PUBLIC
            pre_prov_report = run_pg_runtime_security_preflight(db_connection=connection, runtime_role=role_name)
            self.assertFalse(pre_prov_report.passed)
            self.assertIn("RUNTIME_ROLE_HAS_DB_TEMP", {f.code for f in pre_prov_report.findings})

            # 0c. Apply the documented DBA least-privilege provisioning (separate from migration 0008)
            cur.execute(
                f"""
                REVOKE CREATE ON DATABASE "{db_name}" FROM PUBLIC, {role_name};
                REVOKE TEMP ON DATABASE "{db_name}" FROM PUBLIC, {role_name};
                REVOKE CREATE ON SCHEMA public FROM PUBLIC, {role_name};
                """
            )

            # Verify least-privilege isolation and exact PostgreSQL catalog counts via preflight
            prov_report = run_pg_runtime_security_preflight(db_connection=connection, runtime_role=role_name)
            self.assertTrue(prov_report.passed, f"Expected provisioned runtime role to pass preflight: {prov_report.to_dict()}")
            self.assertEqual(prov_report.catalog_counts["guardTriggersTotal"], EXPECTED_GUARD_TRIGGER_COUNT)
            self.assertEqual(prov_report.catalog_counts["guardTriggersEnabled"], EXPECTED_GUARD_TRIGGER_COUNT)
            self.assertEqual(prov_report.catalog_counts["guardTriggerFunctions"], EXPECTED_GUARD_TRIGGER_FUNCTION_COUNT)
            self.assertEqual(prov_report.catalog_counts["guardHelperFunctions"], EXPECTED_GUARD_HELPER_FUNCTION_COUNT)
            self.assertEqual(prov_report.catalog_counts["guardFunctionsTotal"], EXPECTED_GUARD_TOTAL_FUNCTION_COUNT)
            self.assertEqual(prov_report.catalog_counts["legacyPublicFunctions"], 0)

            # Verify CLI management command succeeds with --role and --json
            out_buf = StringIO()
            call_command("check_pg_runtime_security", role=role_name, as_json=True, stdout=out_buf)
            cli_payload = json.loads(out_buf.getvalue())
            self.assertEqual(cli_payload["status"], "PASS")
            self.assertEqual(cli_payload["catalogCounts"]["guardTriggersTotal"], 32)
            self.assertEqual(cli_payload["catalogCounts"]["guardTriggerFunctions"], 21)
            self.assertEqual(cli_payload["catalogCounts"]["guardHelperFunctions"], 9)

            # Verify preflight catches forbidden table privilege (TRUNCATE) and guard-schema access
            cur.execute(f"GRANT TRUNCATE ON TABLE public.quran_core_qurantoken TO {role_name}")
            cur.execute(f"GRANT USAGE ON SCHEMA quran_core_guard TO {role_name}")
            bad_priv_report = run_pg_runtime_security_preflight(db_connection=connection, runtime_role=role_name)
            self.assertFalse(bad_priv_report.passed)
            bad_codes = {f.code for f in bad_priv_report.findings}
            self.assertIn("RUNTIME_ROLE_FORBIDDEN_TABLE_PRIVILEGES", bad_codes)
            self.assertIn("RUNTIME_ROLE_HAS_GUARD_SCHEMA_ACCESS", bad_codes)
            cur.execute(f"REVOKE TRUNCATE ON TABLE public.quran_core_qurantoken FROM {role_name}")
            cur.execute(f"REVOKE ALL ON SCHEMA quran_core_guard FROM {role_name}")

            # Verify least-privilege isolation privileges directly
            cur.execute(
                """
                SELECT
                    has_database_privilege(%s, current_database(), 'TEMP'),
                    has_schema_privilege(%s, 'public', 'CREATE'),
                    has_schema_privilege(%s, 'quran_core_guard', 'USAGE'),
                    has_schema_privilege(%s, 'quran_core_guard', 'CREATE'),
                    EXISTS (
                        SELECT 1 FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public' AND p.proname LIKE 'quran_core_%%'
                    )
                """,
                [role_name, role_name, role_name, role_name],
            )
            has_temp, has_pub_create, has_guard_usage, has_guard_create, has_legacy_public_fn = cur.fetchone()
            self.assertFalse(has_temp, "Provisioned runtime role must not hold TEMP privilege")
            self.assertFalse(has_pub_create, "Ordinary role must not have CREATE on public schema")
            self.assertFalse(has_guard_usage, "Ordinary role must not have USAGE on quran_core_guard schema")
            self.assertFalse(has_guard_create, "Ordinary role must not have CREATE on quran_core_guard schema")
            self.assertFalse(has_legacy_public_fn, "Legacy unqualified public.quran_core_* functions must be removed")

        try:
            from .safety import open_verified_secondary_pg_connection

            with open_verified_secondary_pg_connection(
                primary_connection=connection,
                user=role_name,
                password=role_pw,
                autocommit=False,
            ) as app_conn:
                with app_conn.cursor() as cur:
                    # 1. Ordinary role CAN read locked Quran data
                    cur.execute("SELECT text_raw FROM quran_core_tokenscripttext WHERE id = %s", [fx["tst1"].id])
                    self.assertEqual(cur.fetchone()[0], "بِسۡمِ")

                    # 2. Ordinary role CAN perform valid live editorial update on MutashabihatPhrase.review_status
                    cur.execute(
                        "UPDATE quran_core_mutashabihatphrase SET review_status = 'needs_review', approval_source = 'unverified' WHERE id = %s",
                        [fx["phrase"].id],
                    )
                    app_conn.commit()

                    # 3. Ordinary role CAN still perform legitimate draft ContentRelease editorial workflow
                    cur.execute(
                        """INSERT INTO quran_core_contentrelease
                           (release_id, schema_version, corpus_id, status, input_manifest_json, manifest_sha256,
                            validation_report_json, created_at)
                           VALUES ('role-draft-rel', 2, %s, 'draft', '{}'::jsonb, '', '{}'::jsonb, NOW())
                           RETURNING id""",
                        [fx["corpus"].id],
                    )
                    draft_rel_id = cur.fetchone()[0]
                    cur.execute(
                        """INSERT INTO quran_core_contentreleasesourceversion
                           (release_id, source_version_id, source_resource_id, pinned_archive_sha256,
                            pinned_extracted_sha256, pinned_rights_status, pinned_rights_cleared, pinned_at)
                           VALUES (%s, %s, %s, %s, %s, 'cleared_with_attribution', true, NOW())""",
                        [draft_rel_id, fx["sv_meta"].id, fx["sv_meta"].resource_id, "a" * 64, "b" * 64],
                    )
                    cur.execute("DELETE FROM quran_core_contentreleasesourceversion WHERE release_id = %s", [draft_rel_id])
                    cur.execute("DELETE FROM quran_core_contentrelease WHERE id = %s", [draft_rel_id])
                    app_conn.commit()

                    # 4. Ordinary role CANNOT create temp tables by default (TEMP revoked from PUBLIC)
                    with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                        cur.execute("CREATE TEMP TABLE quran_core_contentrelease (id BIGINT, status TEXT)")
                    app_conn.rollback()

                    # 5. Ordinary role CANNOT call or replace isolated quran_core_guard functions
                    with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                        cur.execute("SELECT quran_core_guard.is_locked_status('published')")
                    app_conn.rollback()

                    with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                        cur.execute(
                            "CREATE OR REPLACE FUNCTION quran_core_guard.is_locked_status(TEXT) "
                            "RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                        )
                    app_conn.rollback()

                    # 6. Ordinary role CANNOT set session_replication_role = replica
                    with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                        cur.execute("SET session_replication_role = 'replica'")
                    app_conn.rollback()

                    # 7. Ordinary role CANNOT tamper locked TokenScriptText, QuranToken, or published release pins
                    with self.assertRaises(psycopg.errors.CheckViolation):
                        cur.execute(
                            "UPDATE quran_core_tokenscripttext SET text_raw = 'بَسۡمِ' WHERE id = %s",
                            [fx["tst1"].id],
                        )
                    app_conn.rollback()

                    with self.assertRaises(psycopg.errors.CheckViolation):
                        cur.execute(
                            "UPDATE quran_core_qurantoken SET location = '99:99:1' WHERE id = %s",
                            [fx["t1"].id],
                        )
                    app_conn.rollback()

                    with self.assertRaises(psycopg.errors.CheckViolation):
                        cur.execute(
                            "DELETE FROM quran_core_contentreleasescriptvariant WHERE release_id = %s",
                            [rel.id],
                        )
                    app_conn.rollback()

                    # 8. Ordinary role CANNOT disable triggers or TRUNCATE locked tables
                    with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                        cur.execute("ALTER TABLE quran_core_tokenscripttext DISABLE TRIGGER ALL")
                    app_conn.rollback()

                    with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                        cur.execute("TRUNCATE TABLE quran_core_tokenscripttext")
                    app_conn.rollback()

            # 9. Defense-in-depth regression: EVEN IF an operator explicitly grants TEMP on DB and
            #    CREATE on an attacker-controlled schema, pg_temp table/function shadowing and
            #    search_path hijacking MUST STILL FAIL to modify frozen Quran tokens or published pins!
            with connection.cursor() as cur:
                cur.execute(
                    f"""
                    GRANT TEMP ON DATABASE "{db_name}" TO {role_name};
                    CREATE SCHEMA IF NOT EXISTS {rogue_schema} AUTHORIZATION {role_name};
                    """
                )

            with open_verified_secondary_pg_connection(
                primary_connection=connection,
                user=role_name,
                password=role_pw,
                autocommit=False,
            ) as hijack_conn:
                with hijack_conn.cursor() as cur:
                    # Plant shadowing temp tables AND temp functions in pg_temp
                    cur.execute("CREATE TEMP TABLE quran_core_contentrelease (id BIGINT, status TEXT, corpus_id BIGINT)")
                    cur.execute("CREATE TEMP TABLE quran_core_scriptvariant (id BIGINT, validation_status TEXT, corpus_id BIGINT)")
                    cur.execute("CREATE TEMP TABLE quran_core_qurancorpus (id BIGINT, code TEXT)")
                    cur.execute("CREATE TEMP TABLE quran_core_contentreleasescriptvariant (release_id BIGINT, script_variant_id BIGINT)")
                    cur.execute(
                        "CREATE FUNCTION pg_temp.is_locked_status(TEXT) RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                    )
                    cur.execute(
                        "CREATE FUNCTION pg_temp.release_is_locked(BIGINT) RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                    )
                    cur.execute(
                        "CREATE FUNCTION pg_temp.script_variant_is_frozen(BIGINT) RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                    )
                    cur.execute(
                        "CREATE FUNCTION pg_temp.corpus_has_locked_release(BIGINT) RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                    )
                    cur.execute(
                        "CREATE FUNCTION pg_temp.quran_core_is_locked_status(TEXT) RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                    )
                    # Also plant shadowing tables & functions in custom schema and hijack search_path
                    cur.execute(
                        f"CREATE TABLE {rogue_schema}.quran_core_contentrelease (id BIGINT, status TEXT, corpus_id BIGINT)"
                    )
                    cur.execute(
                        f"CREATE TABLE {rogue_schema}.quran_core_scriptvariant (id BIGINT, validation_status TEXT, corpus_id BIGINT)"
                    )
                    cur.execute(
                        f"CREATE FUNCTION {rogue_schema}.is_locked_status(TEXT) RETURNS BOOLEAN LANGUAGE SQL AS $$ SELECT FALSE $$"
                    )
                    cur.execute(f"SET search_path = pg_temp, {rogue_schema}, public")
                    hijack_conn.commit()

                    # Every attempted modification of frozen Quran tokens or published release membership MUST FAIL!
                    with self.assertRaises(psycopg.errors.CheckViolation) as ctx_tst:
                        cur.execute(
                            "UPDATE public.quran_core_tokenscripttext SET text_raw = 'مُحَرَّف' WHERE id = %s",
                            [fx["tst1"].id],
                        )
                    self.assertIn("DB_IMMUTABLE", str(ctx_tst.exception))
                    hijack_conn.rollback()

                    with self.assertRaises(psycopg.errors.CheckViolation) as ctx_tok:
                        cur.execute(
                            "UPDATE public.quran_core_qurantoken SET location = '88:88:1' WHERE id = %s",
                            [fx["t1"].id],
                        )
                    self.assertIn("DB_IMMUTABLE", str(ctx_tok.exception))
                    hijack_conn.rollback()

                    with self.assertRaises(psycopg.errors.CheckViolation) as ctx_pin:
                        cur.execute(
                            "DELETE FROM public.quran_core_contentreleasescriptvariant WHERE release_id = %s",
                            [rel.id],
                        )
                    self.assertIn("DB_IMMUTABLE", str(ctx_pin.exception))
                    hijack_conn.rollback()

                    with self.assertRaises(psycopg.errors.CheckViolation) as ctx_svpin:
                        cur.execute(
                            "DELETE FROM public.quran_core_contentreleasesourceversion WHERE release_id = %s",
                            [rel.id],
                        )
                    self.assertIn("DB_IMMUTABLE", str(ctx_svpin.exception))
                    hijack_conn.rollback()

                    with self.assertRaises(psycopg.errors.CheckViolation) as ctx_rel:
                        cur.execute(
                            "UPDATE public.quran_core_contentrelease SET status = 'draft' WHERE id = %s",
                            [rel.id],
                        )
                    self.assertIn("DB_IMMUTABLE", str(ctx_rel.exception))
                    hijack_conn.rollback()

            # Verify frozen token text, canonical location, and published release membership remain intact
            fx["tst1"].refresh_from_db()
            fx["t1"].refresh_from_db()
            rel.refresh_from_db()
            self.assertEqual(fx["tst1"].text_raw, "بِسۡمِ")
            self.assertEqual(fx["t1"].location, "1:1:1")
            self.assertEqual(rel.status, "published")
            self.assertEqual(ContentReleaseScriptVariant.objects.filter(release=rel).count(), 1)
            self.assertEqual(ContentReleaseSourceVersion.objects.filter(release=rel).count(), 5)
        finally:
            with connection.cursor() as cur:
                cur.execute(
                    f"""
                    DROP SCHEMA IF EXISTS {rogue_schema} CASCADE;
                    REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM {role_name};
                    REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM {role_name};
                    REVOKE USAGE ON SCHEMA public FROM {role_name};
                    REVOKE ALL PRIVILEGES ON DATABASE "{db_name}" FROM {role_name};
                    DROP ROLE IF EXISTS {role_name};
                    """
                )
