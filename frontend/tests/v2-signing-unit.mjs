/**
 * Phase 6C Cryptographic Signing, Cross-Language Python/TypeScript Parity,
 * Dual-Engine (Web Crypto + @noble/ed25519) Verification, and Key Policy Unit Tests.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";

import {
  buildSigningBytes,
  canonicalJsonBytesStrict,
  canonicalJsonStringStrict,
  encodeBase64,
  SignatureVerificationError,
  supportsNativeWebCryptoEd25519,
  verifyDetachedSignature,
  verifyEd25519Raw,
} from "../src/lib/v2/signing.ts";
import {
  getPinnedTrustRoots,
  PRIVATE_DEV_TRUST_ROOTS,
  PRODUCTION_TRUST_ROOTS,
} from "../src/lib/v2/trustRoots.ts";
import {
  ManifestValidationError,
  resolveSafeContentUrl,
  validateChannelPointer,
} from "../src/lib/v2/integrity.ts";

// Official RFC 8032 Section 7.1 Ed25519 test vectors
const RFC8032_VECTORS = [
  {
    name: "RFC8032-TEST1-EMPTY",
    pkHex: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    msgHex: "",
    sigHex:
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
      "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
  },
  {
    name: "RFC8032-TEST2-1BYTE",
    pkHex: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    msgHex: "72",
    sigHex:
      "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da" +
      "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
  },
  {
    name: "RFC8032-TEST3-2BYTE",
    pkHex: "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
    msgHex: "af82",
    sigHex:
      "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac" +
      "18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
  },
];

function fromHex(hex) {
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

test("RFC 8032 test vectors pass identically on BOTH native Web Crypto and @noble/ed25519 fallback", async () => {
  const nativeSupported = await supportsNativeWebCryptoEd25519();
  assert.equal(nativeSupported, true, "Node 24 runtime must support native Web Crypto Ed25519");

  for (const vec of RFC8032_VECTORS) {
    const pk = fromHex(vec.pkHex);
    const msg = fromHex(vec.msgHex);
    const sig = fromHex(vec.sigHex);

    const resNative = await verifyEd25519Raw(pk, msg, sig, { engine: "webcrypto" });
    const resNoble = await verifyEd25519Raw(pk, msg, sig, { engine: "noble" });
    assert.equal(resNative.valid, true, `${vec.name} webcrypto`);
    assert.equal(resNative.engineUsed, "webcrypto");
    assert.equal(resNoble.valid, true, `${vec.name} noble`);
    assert.equal(resNoble.engineUsed, "noble");

    // Single-bit flip in signature must fail on BOTH engines
    const badSig = new Uint8Array(sig);
    badSig[63] ^= 0x01;
    assert.equal((await verifyEd25519Raw(pk, msg, badSig, { engine: "webcrypto" })).valid, false);
    assert.equal((await verifyEd25519Raw(pk, msg, badSig, { engine: "noble" })).valid, false);
  }
});

test("Cross-language Python <-> TypeScript canonical JSON, signing bytes, and Ed25519 parity", async () => {
  const pythonBin =
    process.env.FATHAKER_PYTHON ||
    path.join(process.env.HOME || "", "fathaker-foundation-local.AKUHlBBH/venv/bin/python");
  const backendDir = path.resolve(import.meta.dirname, "../../backend");

  // Ask Python cryptography to sign a tricky Unicode + astral + numeric + Arabic diacritic fixture
  const pyCode = `
import json, base64, hashlib
from quran_core.services.signing import (
    canonical_json_bytes_strict,
    build_signing_bytes,
    generate_ephemeral_signing_key,
    sign_canonical_artifact,
)
k1 = generate_ephemeral_signing_key("parity-prod-k1", "production", seed_bytes=bytes([0x41]) * 32)
k2 = generate_ephemeral_signing_key("parity-prod-k2", "production", seed_bytes=bytes([0x42]) * 32)
payload = {
    "z_num": 0,
    "a_neg": -9007199254740991,
    "b_pos": 9007199254740991,
    "arabic_uthmani": "بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ",
    "dk_nfd_cgj": "إِيَّاكَ\\u034f نَعۡبُدُ ا\\u0654",
    "\\uff01_bmp_high": "bmp",
    "\\U0001f4d6_astral": "smp",
    "escapes": 'q"s/b\\\\n\\nt\\tc\\x01',
    "nested": {"b": True, "a": None, "arr": [1, False, ""]},
}
raw = canonical_json_bytes_strict(payload)
subject = "releases/2026-12-15-parity/manifest.json"
signing_bytes = build_signing_bytes(
    trust_domain="production",
    artifact_type="manifest",
    subject=subject,
    key_id="parity-prod-k1",
    canonical_payload_bytes=raw,
)
env_single = sign_canonical_artifact(
    raw, trust_domain="production", artifact_type="manifest", subject=subject, signing_keys=[k1]
)
env_dual = sign_canonical_artifact(
    raw, trust_domain="production", artifact_type="manifest", subject=subject, signing_keys=[k1, k2]
)
print(json.dumps({
    "payload": payload,
    "canonicalHex": raw.hex(),
    "signingBytesHex": signing_bytes.hex(),
    "k1Pub": k1.public_key_base64,
    "k2Pub": k2.public_key_base64,
    "subject": subject,
    "envSingle": env_single,
    "envDual": env_dual,
}, ensure_ascii=False))
`;
  const out = execFileSync(pythonBin, ["-c", pyCode], {
    cwd: backendDir,
    env: {
      ...process.env,
      PYTHONPATH: backendDir,
      DJANGO_SETTINGS_MODULE: "fathaker.settings",
      DEBLOYED: "0",
      DATABASE_URL: "",
      SQLITE_PATH: ":memory:",
    },
    encoding: "utf8",
  });
  const fx = JSON.parse(out);

  // 1. Exact byte-for-byte canonical JSON parity (including astral U+1F4D6 vs BMP U+FF01!)
  const tsCanonicalBytes = canonicalJsonBytesStrict(fx.payload);
  assert.equal(Buffer.from(tsCanonicalBytes).toString("hex"), fx.canonicalHex);

  // 2. Exact byte-for-byte signing-byte contract parity
  const tsSigningBytes = await buildSigningBytes({
    trustDomain: "production",
    artifactType: "manifest",
    subject: fx.subject,
    keyId: "parity-prod-k1",
    canonicalPayloadBytes: tsCanonicalBytes,
  });
  assert.equal(Buffer.from(tsSigningBytes).toString("hex"), fx.signingBytesHex);

  const root1 = {
    keyId: "parity-prod-k1",
    algorithm: "Ed25519",
    trustDomain: "production",
    publicKeyBase64: fx.k1Pub,
    status: "active",
  };
  const root2 = {
    keyId: "parity-prod-k2",
    algorithm: "Ed25519",
    trustDomain: "production",
    publicKeyBase64: fx.k2Pub,
    status: "active",
  };

  // 3. Verify Python signature on BOTH Web Crypto AND @noble/ed25519
  for (const engine of ["webcrypto", "noble"]) {
    const ok = await verifyDetachedSignature(tsCanonicalBytes, fx.envSingle, {
      expectedTrustDomain: "production",
      expectedArtifactType: "manifest",
      expectedSubject: fx.subject,
      trustRoots: [root1],
      engine,
    });
    assert.equal(ok.verified, true);
    assert.equal(ok.engineUsed, engine);
    assert.deepEqual(ok.verifiedKeyIds, ["parity-prod-k1"]);
  }

  // 4. Dual-signed key rotation: old client [root1] and new client [root2] both verify!
  const rotOld = await verifyDetachedSignature(tsCanonicalBytes, fx.envDual, {
    expectedTrustDomain: "production",
    expectedArtifactType: "manifest",
    expectedSubject: fx.subject,
    trustRoots: [root1],
    engine: "noble",
  });
  assert.deepEqual(rotOld.verifiedKeyIds, ["parity-prod-k1"]);

  const rotNew = await verifyDetachedSignature(tsCanonicalBytes, fx.envDual, {
    expectedTrustDomain: "production",
    expectedArtifactType: "manifest",
    expectedSubject: fx.subject,
    trustRoots: [root2],
    engine: "webcrypto",
  });
  assert.deepEqual(rotNew.verifiedKeyIds, ["parity-prod-k2"]);

  // 5. Revoked key rejected even inside dual-signed envelope
  await assert.rejects(
    () =>
      verifyDetachedSignature(tsCanonicalBytes, fx.envDual, {
        expectedTrustDomain: "production",
        expectedArtifactType: "manifest",
        expectedSubject: fx.subject,
        trustRoots: [{ ...root1, status: "revoked" }, root2],
      }),
    (err) => err instanceof SignatureVerificationError && err.code === "REVOKED_KEY",
  );

  // 6. Retired key rejected above maxChannelSequence
  await assert.rejects(
    () =>
      verifyDetachedSignature(tsCanonicalBytes, fx.envSingle, {
        expectedTrustDomain: "production",
        expectedArtifactType: "manifest",
        expectedSubject: fx.subject,
        trustRoots: [{ ...root1, status: "retiring", maxChannelSequence: 3 }, root2],
        channelSequence: 4,
      }),
    (err) => err instanceof SignatureVerificationError && err.code === "RETIRED_KEY",
  );

  // 7. Unsupported algorithm, malformed signature, unknown key, tampered hash-recomputed payload rejected
  const badAlg = structuredClone(fx.envSingle);
  badAlg.signatures[0].algorithm = "ECDSA-P256";
  await assert.rejects(
    () =>
      verifyDetachedSignature(tsCanonicalBytes, badAlg, {
        expectedTrustDomain: "production",
        expectedArtifactType: "manifest",
        expectedSubject: fx.subject,
        trustRoots: [root1],
      }),
    (err) => err instanceof SignatureVerificationError && err.code === "UNSUPPORTED_ALGORITHM",
  );

  const badLen = structuredClone(fx.envSingle);
  badLen.signatures[0].signatureBase64 = encodeBase64(new Uint8Array(12));
  await assert.rejects(
    () =>
      verifyDetachedSignature(tsCanonicalBytes, badLen, {
        expectedTrustDomain: "production",
        expectedArtifactType: "manifest",
        expectedSubject: fx.subject,
        trustRoots: [root1],
      }),
    (err) => err instanceof SignatureVerificationError && err.code === "MALFORMED_SIGNATURE",
  );

  // Non-canonical JSON numeric edge cases
  assert.equal(canonicalJsonStringStrict(-0), "0");
  assert.throws(() => canonicalJsonStringStrict(NaN), SignatureVerificationError);
  assert.throws(() => canonicalJsonStringStrict(Infinity), SignatureVerificationError);

  // Altered Arabic diacritic with recomputed unsigned payloadSha256 rejected
  const alteredBytes = Buffer.from(
    Buffer.from(tsCanonicalBytes).toString("utf8").replace("بِسۡمِ", "بَسۡمِ"),
    "utf8",
  );
  const forgedEnv = {
    ...fx.envSingle,
    payloadSha256: createHash("sha256").update(alteredBytes).digest("hex"),
  };
  await assert.rejects(
    () =>
      verifyDetachedSignature(alteredBytes, forgedEnv, {
        expectedTrustDomain: "production",
        expectedArtifactType: "manifest",
        expectedSubject: fx.subject,
        trustRoots: [root1],
      }),
    (err) => err instanceof SignatureVerificationError && err.code === "INVALID_SIGNATURE",
  );
});

test("Pinned trust roots strictly isolate production (unprovisioned fail-closed) from private_development", () => {
  assert.equal(PRODUCTION_TRUST_ROOTS.length, 0, "Production trust roots must remain unprovisioned until owner authorization");
  assert.ok(PRIVATE_DEV_TRUST_ROOTS.length >= 2);
  assert.equal(getPinnedTrustRoots("production").length, 0);
  for (const r of getPinnedTrustRoots("private_development")) {
    assert.equal(r.trustDomain, "private_development");
    assert.equal(r.algorithm, "Ed25519");
  }

  // Channel validation rejects cross-domain, cross-channel, and path-traversal attempts
  assert.throws(
    () => resolveSafeContentUrl("/content-v2", "../etc/passwd"),
    (err) => err instanceof ManifestValidationError && err.code === "UNSAFE_PATH",
  );
  assert.throws(
    () => resolveSafeContentUrl("/content-v2", "releases/r1/manifest.json?preview=1"),
    (err) => err instanceof ManifestValidationError && err.code === "UNSAFE_PATH",
  );
  assert.throws(
    () =>
      validateChannelPointer(
        {
          schema: 2,
          channel: "private-dev",
          trustDomain: "private_development",
          channelSequence: 1,
          activeReleaseId: "r1",
          manifestPath: "releases/r1/manifest.json",
          manifestSha256: "a".repeat(64),
          manifestSignaturePath: "releases/r1/manifest.sig.json",
          publicationMode: "private_development",
        },
        { clientMode: "production", expectedChannel: "public" },
      ),
    (err) => err instanceof ManifestValidationError && err.code === "PRIVATE_MANIFEST_REJECTED",
  );
});
