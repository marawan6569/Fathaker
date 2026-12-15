"""Detached Ed25519 signing, verification, and key-management helpers for Fathaker V2 (Phase 6C).

Deterministic versioned signing-byte contract (`fathaker-sig-v1`):

    signing_bytes = UTF8(
        "fathaker-sig-v1\\n"
        "alg=Ed25519\\n"
        "domain=<trustDomain>\\n"
        "type=<artifactType>\\n"
        "subject=<subject>\\n"
        "keyId=<keyId>\\n"
        "payloadSha256=<lowercase-64-hex-sha256-of-canonical-payload-bytes>\\n"
    ) || canonical_payload_bytes

Security guarantees:
- Uses OpenSSL Ed25519 via Python `cryptography` (never a custom cryptographic primitive).
- Explicit domain separation across contract version, algorithm, trust domain (`production` vs
  `private_development`), artifact type (`manifest` vs `channel`), canonical repo subject path,
  key identifier, and exact payload SHA-256.
- Rejects non-canonical JSON payloads to eliminate parser-differential attacks.
- Rejects unknown algorithms, unknown keys, malformed base64/length, cross-domain keys,
  revoked keys, and retired keys beyond their `max_channel_sequence`.
- Supports dual-signed key rotation (`1..4` signature entries per envelope) while failing closed
  if any matching pinned key fails verification or if any signature uses a revoked key or
  unsupported algorithm.
- Refuses to read or write private key material inside any Git repository.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from jsonschema import Draft202012Validator

from ..exceptions import ContentPublishError, SignatureVerificationError

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTRACTS_V2_DIR = REPO_ROOT / "shared" / "contracts" / "v2"

SCHEMA_VERSION = 2
SIG_CONTRACT_VERSION = "fathaker-sig-v1"
SUPPORTED_ALGORITHM = "Ed25519"
VALID_TRUST_DOMAINS = frozenset({"production", "private_development"})
VALID_ARTIFACT_TYPES = frozenset({"manifest", "channel"})
VALID_KEY_STATUSES = frozenset({"active", "retiring", "revoked"})

KEY_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
SUBJECT_RE = re.compile(
    r"^(releases/[a-zA-Z0-9._-]+/manifest\.json|channels/[a-zA-Z0-9._-]+\.json)$"
)
HEX64_RE = re.compile(r"^[a-f0-9]{64}$")
B64_STRICT_RE = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")

_SIGNATURE_SCHEMA_CACHE: dict | None = None


def _load_signature_schema() -> dict:
    global _SIGNATURE_SCHEMA_CACHE
    if _SIGNATURE_SCHEMA_CACHE is None:
        path = CONTRACTS_V2_DIR / "signature.schema.json"
        _SIGNATURE_SCHEMA_CACHE = json.loads(path.read_text(encoding="utf-8"))
    return _SIGNATURE_SCHEMA_CACHE


def canonical_json_bytes_strict(payload: Any) -> bytes:
    """Serialize JSON canonically with strict Python/TypeScript parity.

    - Keys sorted by Unicode code point (matching `sort_keys=True` and TS `compareCodePoints`).
    - Compact separators `(",", ":")`, UTF-8 unescaped (`ensure_ascii=False`).
    - Rejects `NaN`, `Infinity`, `-Infinity` (`allow_nan=False`).
    """
    try:
        text = json.dumps(
            payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        )
    except (TypeError, ValueError) as exc:
        raise SignatureVerificationError(
            "NON_CANONICAL_JSON", f"Payload cannot be canonically serialized as JSON: {exc}"
        ) from exc
    return text.encode("utf-8")


def assert_path_outside_git(target: Path, label: str = "private key path") -> Path:
    resolved = Path(target).expanduser().resolve()
    if resolved.is_relative_to(REPO_ROOT) or any(
        (p / ".git").exists() for p in (resolved, *resolved.parents)
    ):
        raise ContentPublishError(
            f"Refusing to access {label} inside a Git repository: {resolved}"
        )
    return resolved


def publication_mode_to_trust_domain(publication_mode: str) -> str:
    if publication_mode == "public_eligible":
        return "production"
    if publication_mode == "private_development":
        return "private_development"
    raise SignatureVerificationError(
        "INVALID_TRUST_DOMAIN", f"Unsupported publicationMode: {publication_mode!r}"
    )


@dataclass(frozen=True)
class SigningKeySpec:
    """In-memory Ed25519 private signing key bound explicitly to one keyId and trustDomain."""

    key_id: str
    trust_domain: str
    private_key: Ed25519PrivateKey

    def __post_init__(self) -> None:
        if not KEY_ID_RE.match(self.key_id):
            raise SignatureVerificationError("INVALID_KEY_ID", f"Invalid keyId: {self.key_id!r}")
        if self.trust_domain not in VALID_TRUST_DOMAINS:
            raise SignatureVerificationError(
                "INVALID_TRUST_DOMAIN", f"Invalid trustDomain: {self.trust_domain!r}"
            )
        if not isinstance(self.private_key, Ed25519PrivateKey):
            raise SignatureVerificationError(
                "UNSUPPORTED_ALGORITHM", "Signing key must be an Ed25519PrivateKey."
            )

    @property
    def public_key_raw(self) -> bytes:
        return self.private_key.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )

    @property
    def public_key_base64(self) -> str:
        return base64.b64encode(self.public_key_raw).decode("ascii")

    @property
    def public_key_sha256(self) -> str:
        return hashlib.sha256(self.public_key_raw).hexdigest()

    def to_trust_root(
        self,
        *,
        status: str = "active",
        min_channel_sequence: int | None = None,
        max_channel_sequence: int | None = None,
        revoked_at_sequence: int | None = None,
    ) -> TrustRootKey:
        return TrustRootKey(
            key_id=self.key_id,
            trust_domain=self.trust_domain,
            public_key_base64=self.public_key_base64,
            status=status,
            min_channel_sequence=min_channel_sequence,
            max_channel_sequence=max_channel_sequence,
            revoked_at_sequence=revoked_at_sequence,
        )


@dataclass(frozen=True)
class TrustRootKey:
    """Pinned Ed25519 public trust root entry."""

    key_id: str
    trust_domain: str
    public_key_base64: str
    status: str = "active"
    min_channel_sequence: int | None = None
    max_channel_sequence: int | None = None
    revoked_at_sequence: int | None = None
    algorithm: str = SUPPORTED_ALGORITHM

    def __post_init__(self) -> None:
        if self.algorithm != SUPPORTED_ALGORITHM:
            raise SignatureVerificationError(
                "UNSUPPORTED_ALGORITHM", f"Unsupported trust root algorithm: {self.algorithm!r}"
            )
        if not KEY_ID_RE.match(self.key_id):
            raise SignatureVerificationError("INVALID_KEY_ID", f"Invalid keyId: {self.key_id!r}")
        if self.trust_domain not in VALID_TRUST_DOMAINS:
            raise SignatureVerificationError(
                "INVALID_TRUST_DOMAIN", f"Invalid trustDomain: {self.trust_domain!r}"
            )
        if self.status not in VALID_KEY_STATUSES:
            raise SignatureVerificationError(
                "INVALID_KEY_STATUS", f"Invalid trust root status: {self.status!r}"
            )
        raw = decode_base64_exact(self.public_key_base64, expected_length=32, label="publicKeyBase64")
        Ed25519PublicKey.from_public_bytes(raw)

    def public_key(self) -> Ed25519PublicKey:
        raw = decode_base64_exact(self.public_key_base64, expected_length=32, label="publicKeyBase64")
        return Ed25519PublicKey.from_public_bytes(raw)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "keyId": self.key_id,
            "algorithm": self.algorithm,
            "trustDomain": self.trust_domain,
            "publicKeyBase64": self.public_key_base64,
            "status": self.status,
        }
        if self.min_channel_sequence is not None:
            out["minChannelSequence"] = self.min_channel_sequence
        if self.max_channel_sequence is not None:
            out["maxChannelSequence"] = self.max_channel_sequence
        if self.revoked_at_sequence is not None:
            out["revokedAtSequence"] = self.revoked_at_sequence
        return out


def decode_base64_exact(value: str, *, expected_length: int, label: str) -> bytes:
    if not isinstance(value, str) or not value or len(value) % 4 != 0 or not B64_STRICT_RE.match(value):
        raise SignatureVerificationError("MALFORMED_SIGNATURE", f"Malformed base64 encoding for {label}.")
    try:
        raw = base64.b64decode(value.encode("ascii"), validate=True)
    except Exception as exc:
        raise SignatureVerificationError("MALFORMED_SIGNATURE", f"Invalid base64 for {label}: {exc}") from exc
    if len(raw) != expected_length:
        raise SignatureVerificationError(
            "MALFORMED_SIGNATURE",
            f"Invalid decoded byte length for {label}: expected {expected_length}, got {len(raw)}.",
        )
    # Enforce canonical base64 re-encoding (reject non-zero trailing pad bits)
    if base64.b64encode(raw).decode("ascii") != value:
        raise SignatureVerificationError(
            "MALFORMED_SIGNATURE", f"Non-canonical base64 padding detected for {label}."
        )
    return raw


def generate_ephemeral_signing_key(
    key_id: str,
    trust_domain: str = "private_development",
    *,
    seed_bytes: bytes | None = None,
) -> SigningKeySpec:
    """Generate an in-memory Ed25519 keypair (optionally deterministic from a 32-byte test seed)."""
    if seed_bytes is not None:
        if len(seed_bytes) != 32:
            raise ValueError("Ed25519 seed must be exactly 32 bytes.")
        priv = Ed25519PrivateKey.from_private_bytes(seed_bytes)
    else:
        priv = Ed25519PrivateKey.generate()
    return SigningKeySpec(key_id=key_id, trust_domain=trust_domain, private_key=priv)


def generate_ed25519_keypair_files(
    key_id: str,
    trust_domain: str,
    output_dir: Path,
    *,
    allow_production: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Generate an Ed25519 keypair outside Git with restrictive 0600 permissions on the private key."""
    if not KEY_ID_RE.match(key_id):
        raise SignatureVerificationError("INVALID_KEY_ID", f"Invalid keyId: {key_id!r}")
    if trust_domain not in VALID_TRUST_DOMAINS:
        raise SignatureVerificationError("INVALID_TRUST_DOMAIN", f"Invalid trustDomain: {trust_domain!r}")
    if trust_domain == "production" and not allow_production:
        raise ContentPublishError(
            "Refusing to generate production private signing keys without explicit owner authorization."
        )
    out_root = assert_path_outside_git(output_dir, label="signing key output directory")
    out_root.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(out_root, 0o700)

    priv_path = out_root / f"{key_id}.private.pem"
    pub_path = out_root / f"{key_id}.public.json"
    if not overwrite and (priv_path.exists() or pub_path.exists()):
        raise ContentPublishError(
            f"Refusing to overwrite existing key files for '{key_id}' in {out_root}."
        )

    spec = generate_ephemeral_signing_key(key_id, trust_domain)
    pem_bytes = spec.private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    fd = os.open(priv_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, pem_bytes)
    finally:
        os.close(fd)
    os.chmod(priv_path, 0o600)

    pub_meta = {
        "keyId": spec.key_id,
        "algorithm": SUPPORTED_ALGORITHM,
        "trustDomain": spec.trust_domain,
        "publicKeyBase64": spec.public_key_base64,
        "publicKeySha256": spec.public_key_sha256,
        "status": "active",
    }
    pub_path.write_text(json.dumps(pub_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.chmod(pub_path, 0o644)
    return {
        "keyId": spec.key_id,
        "trustDomain": spec.trust_domain,
        "algorithm": SUPPORTED_ALGORITHM,
        "publicKeyBase64": spec.public_key_base64,
        "publicKeySha256": spec.public_key_sha256,
        "privateKeyPath": str(priv_path),
        "publicMetadataPath": str(pub_path),
    }


def load_signing_key_file(
    key_id: str,
    trust_domain: str,
    private_key_path: Path,
    *,
    passphrase: bytes | None = None,
) -> SigningKeySpec:
    """Load a PKCS8 PEM Ed25519 private key from a path strictly outside Git."""
    resolved = assert_path_outside_git(private_key_path, label="private signing key file")
    if not resolved.is_file():
        raise ContentPublishError(f"Signing key file not found: {resolved}")
    pem_bytes = resolved.read_bytes()
    try:
        loaded = serialization.load_pem_private_key(pem_bytes, password=passphrase)
    except Exception as exc:
        raise SignatureVerificationError(
            "KEY_LOAD_ERROR", f"Failed to load Ed25519 private key from {resolved}: {exc}"
        ) from exc
    if not isinstance(loaded, Ed25519PrivateKey):
        raise SignatureVerificationError(
            "UNSUPPORTED_ALGORITHM", f"Key in {resolved} is not an Ed25519 private key."
        )
    return SigningKeySpec(key_id=key_id, trust_domain=trust_domain, private_key=loaded)


def build_signing_bytes(
    *,
    trust_domain: str,
    artifact_type: str,
    subject: str,
    key_id: str,
    canonical_payload_bytes: bytes,
    algorithm: str = SUPPORTED_ALGORITHM,
    sig_contract_version: str = SIG_CONTRACT_VERSION,
) -> bytes:
    """Construct the exact deterministic domain-separated signing input bytes (`fathaker-sig-v1`)."""
    if sig_contract_version != SIG_CONTRACT_VERSION:
        raise SignatureVerificationError(
            "UNSUPPORTED_CONTRACT", f"Unsupported sigContractVersion: {sig_contract_version!r}"
        )
    if algorithm != SUPPORTED_ALGORITHM:
        raise SignatureVerificationError(
            "UNSUPPORTED_ALGORITHM", f"Unsupported signature algorithm: {algorithm!r}"
        )
    if trust_domain not in VALID_TRUST_DOMAINS:
        raise SignatureVerificationError(
            "INVALID_TRUST_DOMAIN", f"Invalid trustDomain: {trust_domain!r}"
        )
    if artifact_type not in VALID_ARTIFACT_TYPES:
        raise SignatureVerificationError(
            "INVALID_ARTIFACT_TYPE", f"Invalid artifactType: {artifact_type!r}"
        )
    if not KEY_ID_RE.match(key_id):
        raise SignatureVerificationError("INVALID_KEY_ID", f"Invalid keyId: {key_id!r}")
    if not SUBJECT_RE.match(subject):
        raise SignatureVerificationError("INVALID_SUBJECT", f"Invalid subject path: {subject!r}")

    payload_sha256 = hashlib.sha256(canonical_payload_bytes).hexdigest()
    header = (
        f"{sig_contract_version}\n"
        f"alg={algorithm}\n"
        f"domain={trust_domain}\n"
        f"type={artifact_type}\n"
        f"subject={subject}\n"
        f"keyId={key_id}\n"
        f"payloadSha256={payload_sha256}\n"
    ).encode("utf-8")
    return header + canonical_payload_bytes


def sign_canonical_artifact(
    canonical_payload_bytes: bytes,
    *,
    trust_domain: str,
    artifact_type: str,
    subject: str,
    signing_keys: Sequence[SigningKeySpec],
) -> dict[str, Any]:
    """Produce a schema-validated detached Ed25519 signature envelope for a canonical JSON artifact."""
    if not signing_keys:
        raise SignatureVerificationError(
            "MISSING_SIGNING_KEY", "At least one Ed25519 signing key is required."
        )
    if len(signing_keys) > 4:
        raise SignatureVerificationError(
            "TOO_MANY_SIGNATURES", "At most 4 signing keys are supported per detached envelope."
        )

    # Confirm payload bytes are genuinely canonical UTF-8 JSON
    try:
        parsed = json.loads(canonical_payload_bytes.decode("utf-8"))
    except Exception as exc:
        raise SignatureVerificationError(
            "NON_CANONICAL_JSON", f"Signing payload is not valid UTF-8 JSON: {exc}"
        ) from exc
    if canonical_json_bytes_strict(parsed) != canonical_payload_bytes:
        raise SignatureVerificationError(
            "NON_CANONICAL_JSON", "Signing payload bytes are not canonical JSON."
        )

    payload_sha256 = hashlib.sha256(canonical_payload_bytes).hexdigest()
    seen_key_ids: set[str] = set()
    sig_entries: list[dict[str, str]] = []

    for spec in signing_keys:
        if spec.trust_domain != trust_domain:
            raise SignatureVerificationError(
                "TRUST_DOMAIN_MISMATCH",
                f"Signing key '{spec.key_id}' belongs to trustDomain='{spec.trust_domain}', "
                f"cannot sign trustDomain='{trust_domain}'.",
            )
        if spec.key_id in seen_key_ids:
            raise SignatureVerificationError(
                "DUPLICATE_KEY_ID", f"Duplicate signing keyId '{spec.key_id}' in signature request."
            )
        seen_key_ids.add(spec.key_id)
        signing_input = build_signing_bytes(
            trust_domain=trust_domain,
            artifact_type=artifact_type,
            subject=subject,
            key_id=spec.key_id,
            canonical_payload_bytes=canonical_payload_bytes,
        )
        raw_sig = spec.private_key.sign(signing_input)
        sig_entries.append(
            {
                "algorithm": SUPPORTED_ALGORITHM,
                "keyId": spec.key_id,
                "signatureBase64": base64.b64encode(raw_sig).decode("ascii"),
            }
        )

    # Sort signature entries deterministically by keyId so multi-key envelopes are reproducible
    sig_entries.sort(key=lambda e: e["keyId"])
    envelope: dict[str, Any] = {
        "schema": SCHEMA_VERSION,
        "sigContractVersion": SIG_CONTRACT_VERSION,
        "trustDomain": trust_domain,
        "artifactType": artifact_type,
        "subject": subject,
        "payloadSha256": payload_sha256,
        "signatures": sig_entries,
    }
    validator = Draft202012Validator(_load_signature_schema())
    errors = sorted(validator.iter_errors(envelope), key=lambda e: list(e.path))
    if errors:
        raise SignatureVerificationError(
            "INVALID_ENVELOPE",
            f"Generated signature envelope failed schema validation: {errors[0].message}",
        )
    return envelope


def verify_detached_signature(
    raw_payload_bytes: bytes,
    envelope: Any,
    *,
    expected_trust_domain: str,
    expected_artifact_type: str,
    expected_subject: str,
    trust_roots: Sequence[TrustRootKey],
    channel_sequence: int | None = None,
) -> dict[str, Any]:
    """Fail-closed verification of a detached Ed25519 signature envelope against pinned trust roots."""
    if not isinstance(envelope, dict):
        raise SignatureVerificationError("MALFORMED_ENVELOPE", "Signature envelope must be a JSON object.")

    # Explicit algorithm & contract checks BEFORE generic schema validation for clear audit error codes
    contract_ver = envelope.get("sigContractVersion")
    if contract_ver != SIG_CONTRACT_VERSION:
        raise SignatureVerificationError(
            "UNSUPPORTED_CONTRACT",
            f"Unsupported sigContractVersion: {contract_ver!r} (expected {SIG_CONTRACT_VERSION!r}).",
        )
    raw_sigs = envelope.get("signatures")
    if not isinstance(raw_sigs, list) or not raw_sigs or len(raw_sigs) > 4:
        raise SignatureVerificationError(
            "MALFORMED_SIGNATURE", "Signature envelope must contain 1..4 signature entries."
        )
    for entry in raw_sigs:
        if not isinstance(entry, dict):
            raise SignatureVerificationError("MALFORMED_SIGNATURE", "Signature entry must be an object.")
        alg = entry.get("algorithm")
        if alg != SUPPORTED_ALGORITHM:
            raise SignatureVerificationError(
                "UNSUPPORTED_ALGORITHM", f"Rejected unsupported signature algorithm: {alg!r}."
            )
        decode_base64_exact(
            entry.get("signatureBase64"), expected_length=64, label="signatures[].signatureBase64"
        )

    validator = Draft202012Validator(_load_signature_schema())
    errors = sorted(validator.iter_errors(envelope), key=lambda e: list(e.path))
    if errors:
        raise SignatureVerificationError(
            "MALFORMED_ENVELOPE",
            f"Signature envelope failed schema-v2 validation: {errors[0].message}",
        )

    if envelope["trustDomain"] != expected_trust_domain:
        raise SignatureVerificationError(
            "TRUST_DOMAIN_MISMATCH",
            f"Signature trustDomain '{envelope['trustDomain']}' != expected '{expected_trust_domain}'.",
        )
    if envelope["artifactType"] != expected_artifact_type:
        raise SignatureVerificationError(
            "ARTIFACT_TYPE_MISMATCH",
            f"Signature artifactType '{envelope['artifactType']}' != expected '{expected_artifact_type}'.",
        )
    if envelope["subject"] != expected_subject:
        raise SignatureVerificationError(
            "SUBJECT_MISMATCH",
            f"Signature subject '{envelope['subject']}' != expected '{expected_subject}'.",
        )

    # Verify exact canonical JSON bytes + payloadSha256 binding
    try:
        parsed = json.loads(raw_payload_bytes.decode("utf-8"))
    except Exception as exc:
        raise SignatureVerificationError(
            "NON_CANONICAL_JSON", f"Signed artifact is not valid UTF-8 JSON: {exc}"
        ) from exc
    if canonical_json_bytes_strict(parsed) != raw_payload_bytes:
        raise SignatureVerificationError(
            "NON_CANONICAL_JSON", "Signed artifact bytes do not match canonical JSON serialization."
        )
    actual_sha = hashlib.sha256(raw_payload_bytes).hexdigest()
    if actual_sha != envelope["payloadSha256"]:
        raise SignatureVerificationError(
            "PAYLOAD_HASH_MISMATCH",
            f"Signed payloadSha256 mismatch: envelope={envelope['payloadSha256']}, actual={actual_sha}.",
        )

    # Index pinned trust roots strictly matching expected_trust_domain
    domain_roots: dict[str, TrustRootKey] = {}
    other_domain_key_ids: set[str] = set()
    for root in trust_roots:
        if root.trust_domain == expected_trust_domain:
            domain_roots[root.key_id] = root
        else:
            other_domain_key_ids.add(root.key_id)

    seen_key_ids: set[str] = set()
    verified_key_ids: list[str] = []
    saw_wrong_domain_key = False
    saw_retired_key = False

    for entry in raw_sigs:
        kid = entry["keyId"]
        if kid in seen_key_ids:
            raise SignatureVerificationError(
                "DUPLICATE_KEY_ID", f"Duplicate keyId '{kid}' in signature envelope."
            )
        seen_key_ids.add(kid)

        # Always validate signature base64 & 64-byte length even before root lookup
        sig_bytes = decode_base64_exact(
            entry["signatureBase64"], expected_length=64, label=f"signatures[{kid}].signatureBase64"
        )

        root = domain_roots.get(kid)
        if root is None:
            if kid in other_domain_key_ids:
                saw_wrong_domain_key = True
            continue

        if root.status == "revoked":
            raise SignatureVerificationError(
                "REVOKED_KEY", f"Signing key '{kid}' has been revoked and is rejected."
            )
        if (
            root.revoked_at_sequence is not None
            and (channel_sequence is None or channel_sequence >= root.revoked_at_sequence)
        ):
            raise SignatureVerificationError(
                "REVOKED_KEY",
                f"Signing key '{kid}' was revoked at sequence {root.revoked_at_sequence}.",
            )
        if (
            channel_sequence is not None
            and root.max_channel_sequence is not None
            and channel_sequence > root.max_channel_sequence
        ):
            saw_retired_key = True
            continue
        if (
            channel_sequence is not None
            and root.min_channel_sequence is not None
            and channel_sequence < root.min_channel_sequence
        ):
            raise SignatureVerificationError(
                "KEY_NOT_YET_VALID",
                f"Signing key '{kid}' is not valid before channelSequence {root.min_channel_sequence}.",
            )

        signing_input = build_signing_bytes(
            trust_domain=expected_trust_domain,
            artifact_type=expected_artifact_type,
            subject=expected_subject,
            key_id=kid,
            canonical_payload_bytes=raw_payload_bytes,
        )
        try:
            root.public_key().verify(sig_bytes, signing_input)
        except InvalidSignature as exc:
            raise SignatureVerificationError(
                "INVALID_SIGNATURE",
                f"Ed25519 signature verification failed for pinned key '{kid}' on '{expected_subject}'.",
            ) from exc
        verified_key_ids.append(kid)

    if not verified_key_ids:
        if saw_retired_key:
            raise SignatureVerificationError(
                "RETIRED_KEY",
                f"No active non-retired key verified '{expected_subject}' at sequence {channel_sequence}.",
            )
        if saw_wrong_domain_key:
            raise SignatureVerificationError(
                "TRUST_DOMAIN_MISMATCH",
                f"Signature key belongs to a different trust domain than '{expected_trust_domain}'.",
            )
        raise SignatureVerificationError(
            "UNKNOWN_KEY",
            f"No trusted pinned key for domain '{expected_trust_domain}' matched '{expected_subject}'.",
        )

    return {
        "verified": True,
        "sigContractVersion": SIG_CONTRACT_VERSION,
        "algorithm": SUPPORTED_ALGORITHM,
        "trustDomain": expected_trust_domain,
        "artifactType": expected_artifact_type,
        "subject": expected_subject,
        "payloadSha256": actual_sha,
        "verifiedKeyIds": verified_key_ids,
    }
