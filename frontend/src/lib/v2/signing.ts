/**
 * Detached Ed25519 signature verification and canonical JSON serialization for Fathaker V2 (Phase 6C).
 *
 * Cross-language parity with `backend/quran_core/services/signing.py`:
 *
 *   signingBytes = UTF8(
 *     "fathaker-sig-v1\n" +
 *     "alg=Ed25519\n" +
 *     "domain=<trustDomain>\n" +
 *     "type=<artifactType>\n" +
 *     "subject=<subject>\n" +
 *     "keyId=<keyId>\n" +
 *     "payloadSha256=<lowercase-64-hex-sha256-of-canonical-payload-bytes>\n"
 *   ) || canonicalPayloadBytes
 *
 * Engine compatibility:
 * - Uses native Web Crypto (`crypto.subtle` Ed25519) when supported (Chromium >= 137, Firefox >= 129,
 *   Safari >= 17, Node 24).
 * - Transparently falls back to `@noble/ed25519` (audited, zero-dependency, strict RFC 8032 with
 *   `zip215: false`) on environments without native Web Crypto Ed25519 (such as Android API 31
 *   WebView 91) without weakening cryptographic verification.
 */

import * as nobleEd25519 from "@noble/ed25519";
import type { DetachedSignatureEnvelopeV2 } from "../contracts.v2.generated";
import { validDetachedSignatureV2 } from "../validate.v2.generated.js";

export const SIG_CONTRACT_VERSION = "fathaker-sig-v1" as const;
export const SUPPORTED_SIGNATURE_ALGORITHM = "Ed25519" as const;

export type TrustDomain = "production" | "private_development";
export type SignedArtifactType = "manifest" | "channel";
export type TrustRootStatus = "active" | "retiring" | "revoked";
export type Ed25519Engine = "auto" | "webcrypto" | "noble";

export interface TrustRootKey {
  readonly keyId: string;
  readonly algorithm: "Ed25519";
  readonly trustDomain: TrustDomain;
  readonly publicKeyBase64: string;
  readonly status: TrustRootStatus;
  readonly minChannelSequence?: number;
  readonly maxChannelSequence?: number;
  readonly revokedAtSequence?: number;
}

export type SignatureErrorCode =
  | "MISSING_SIGNATURE"
  | "MALFORMED_ENVELOPE"
  | "MALFORMED_SIGNATURE"
  | "UNSUPPORTED_CONTRACT"
  | "UNSUPPORTED_ALGORITHM"
  | "TRUST_DOMAIN_MISMATCH"
  | "ARTIFACT_TYPE_MISMATCH"
  | "SUBJECT_MISMATCH"
  | "NON_CANONICAL_JSON"
  | "PAYLOAD_HASH_MISMATCH"
  | "DUPLICATE_KEY_ID"
  | "UNKNOWN_KEY"
  | "REVOKED_KEY"
  | "RETIRED_KEY"
  | "KEY_NOT_YET_VALID"
  | "CHANNEL_SEQUENCE_REQUIRED"
  | "INVALID_SIGNATURE";

export class SignatureVerificationError extends Error {
  readonly code: SignatureErrorCode;

  constructor(code: SignatureErrorCode, message: string) {
    super(message);
    this.name = "SignatureVerificationError";
    this.code = code;
  }
}

export interface VerifiedSignatureResult {
  verified: true;
  sigContractVersion: typeof SIG_CONTRACT_VERSION;
  algorithm: typeof SUPPORTED_SIGNATURE_ALGORITHM;
  trustDomain: TrustDomain;
  artifactType: SignedArtifactType;
  subject: string;
  payloadSha256: string;
  verifiedKeyIds: string[];
  engineUsed: "webcrypto" | "noble";
}

const KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SUBJECT_RE = /^(releases\/[a-zA-Z0-9._-]+\/manifest\.json|channels\/[a-zA-Z0-9._-]+\.json)$/;
const B64_STRICT_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Compare two strings strictly by Unicode code-point order (matching Python `sorted()` / `sort_keys=True`),
 * including supplementary-plane (astral > U+FFFF) code points where UTF-16 code-unit sorting differs.
 */
export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const cpA = a.codePointAt(i)!;
    const cpB = b.codePointAt(j)!;
    if (cpA !== cpB) return cpA - cpB;
    i += cpA > 0xffff ? 2 : 1;
    j += cpB > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

/**
 * Strict canonical JSON serialization matching Python `canonical_json_bytes_strict`:
 * - Unicode code-point sorted object keys.
 * - Compact separators (`,`, `:`), unescaped UTF-8.
 * - Rejects NaN, Infinity, -Infinity, undefined, bigint, symbols, functions.
 * - Normalizes -0 to 0.
 */
export function canonicalJsonStringStrict(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean" || t === "string") {
    return JSON.stringify(value);
  }
  if (t === "number") {
    if (!Number.isFinite(value as number)) {
      throw new SignatureVerificationError(
        "NON_CANONICAL_JSON",
        `Non-finite numeric value cannot be canonically serialized: ${String(value)}`,
      );
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJsonStringStrict(item)).join(",") + "]";
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort(compareCodePoints);
    const parts: string[] = [];
    for (const k of keys) {
      const v = obj[k];
      if (v === undefined) {
        throw new SignatureVerificationError(
          "NON_CANONICAL_JSON",
          `Undefined value for key '${k}' cannot be canonically serialized.`,
        );
      }
      parts.push(JSON.stringify(k) + ":" + canonicalJsonStringStrict(v));
    }
    return "{" + parts.join(",") + "}";
  }
  throw new SignatureVerificationError(
    "NON_CANONICAL_JSON",
    `Unsupported type '${t}' in canonical JSON serialization.`,
  );
}

export function canonicalJsonBytesStrict(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalJsonStringStrict(value));
}

async function sha256HexBytes(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function decodeBase64Exact(value: unknown, expectedLength: number, label: string): Uint8Array {
  if (
    typeof value !== "string" ||
    !value ||
    value.length % 4 !== 0 ||
    !B64_STRICT_RE.test(value)
  ) {
    throw new SignatureVerificationError("MALFORMED_SIGNATURE", `Malformed base64 encoding for ${label}.`);
  }
  let raw: Uint8Array;
  try {
    if (typeof Buffer !== "undefined") {
      raw = new Uint8Array(Buffer.from(value, "base64"));
    } else {
      const bin = atob(value);
      raw = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
    }
  } catch (err) {
    throw new SignatureVerificationError(
      "MALFORMED_SIGNATURE",
      `Failed to decode base64 for ${label}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (raw.byteLength !== expectedLength) {
    throw new SignatureVerificationError(
      "MALFORMED_SIGNATURE",
      `Invalid decoded byte length for ${label}: expected ${expectedLength}, got ${raw.byteLength}.`,
    );
  }
  // Reject non-canonical base64 padding bits
  if (encodeBase64(raw) !== value) {
    throw new SignatureVerificationError(
      "MALFORMED_SIGNATURE",
      `Non-canonical base64 padding detected for ${label}.`,
    );
  }
  return raw;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function buildSigningBytes(params: {
  trustDomain: TrustDomain;
  artifactType: SignedArtifactType;
  subject: string;
  keyId: string;
  canonicalPayloadBytes: Uint8Array;
  algorithm?: string;
  sigContractVersion?: string;
}): Promise<Uint8Array> {
  const sigVer = params.sigContractVersion ?? SIG_CONTRACT_VERSION;
  const alg = params.algorithm ?? SUPPORTED_SIGNATURE_ALGORITHM;
  if (sigVer !== SIG_CONTRACT_VERSION) {
    throw new SignatureVerificationError(
      "UNSUPPORTED_CONTRACT",
      `Unsupported sigContractVersion: ${String(sigVer)}`,
    );
  }
  if (alg !== SUPPORTED_SIGNATURE_ALGORITHM) {
    throw new SignatureVerificationError(
      "UNSUPPORTED_ALGORITHM",
      `Unsupported signature algorithm: ${String(alg)}`,
    );
  }
  if (params.trustDomain !== "production" && params.trustDomain !== "private_development") {
    throw new SignatureVerificationError(
      "TRUST_DOMAIN_MISMATCH",
      `Invalid trustDomain: ${String(params.trustDomain)}`,
    );
  }
  if (params.artifactType !== "manifest" && params.artifactType !== "channel") {
    throw new SignatureVerificationError(
      "ARTIFACT_TYPE_MISMATCH",
      `Invalid artifactType: ${String(params.artifactType)}`,
    );
  }
  if (!KEY_ID_RE.test(params.keyId)) {
    throw new SignatureVerificationError("MALFORMED_ENVELOPE", `Invalid keyId: ${params.keyId}`);
  }
  if (!SUBJECT_RE.test(params.subject)) {
    throw new SignatureVerificationError("SUBJECT_MISMATCH", `Invalid subject path: ${params.subject}`);
  }
  const payloadSha256 = await sha256HexBytes(params.canonicalPayloadBytes);
  const headerStr =
    `${sigVer}\n` +
    `alg=${alg}\n` +
    `domain=${params.trustDomain}\n` +
    `type=${params.artifactType}\n` +
    `subject=${params.subject}\n` +
    `keyId=${params.keyId}\n` +
    `payloadSha256=${payloadSha256}\n`;
  const headerBytes = new TextEncoder().encode(headerStr);
  const combined = new Uint8Array(headerBytes.byteLength + params.canonicalPayloadBytes.byteLength);
  combined.set(headerBytes, 0);
  combined.set(params.canonicalPayloadBytes, headerBytes.byteLength);
  return combined;
}

let cachedNativeEd25519Support: boolean | null = null;

/**
 * Probe whether the current runtime's Web Crypto API natively supports Ed25519 verification.
 * Chromium 91 (Android API 31 WebView) returns `false` and transparently uses `@noble/ed25519`.
 */
export async function supportsNativeWebCryptoEd25519(): Promise<boolean> {
  if (cachedNativeEd25519Support !== null) return cachedNativeEd25519Support;
  if (typeof crypto === "undefined" || !crypto.subtle) {
    cachedNativeEd25519Support = false;
    return false;
  }
  try {
    // RFC 8032 Vector 1 public key
    const pk = Uint8Array.from([
      0xd7, 0x5a, 0x98, 0x01, 0x82, 0xb1, 0x0a, 0xb7, 0xd5, 0x4b, 0xfe, 0xd3, 0xc9, 0x64, 0x07, 0x3a,
      0x0e, 0xe1, 0x72, 0xf3, 0xda, 0xa6, 0x23, 0x25, 0xaf, 0x02, 0x1a, 0x68, 0xf7, 0x07, 0x51, 0x1a,
    ]);
    const sig = Uint8Array.from([
      0xe5, 0x56, 0x43, 0x00, 0xc3, 0x60, 0xac, 0x72, 0x90, 0x86, 0xe2, 0xcc, 0x80, 0x6e, 0x82, 0x8a,
      0x84, 0x87, 0x7f, 0x1e, 0xb8, 0xe5, 0xd9, 0x74, 0xd8, 0x73, 0xe0, 0x65, 0x22, 0x49, 0x01, 0x55,
      0x5f, 0xb8, 0x82, 0x15, 0x90, 0xa3, 0x3b, 0xac, 0xc6, 0x1e, 0x39, 0x70, 0x1c, 0xf9, 0xb4, 0x6b,
      0xd2, 0x5b, 0xf5, 0xf0, 0x59, 0x5b, 0xbe, 0x24, 0x65, 0x51, 0x41, 0x43, 0x8e, 0x7a, 0x10, 0x0b,
    ]);
    const key = await crypto.subtle.importKey("raw", pk, { name: "Ed25519" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("Ed25519", key, sig, new Uint8Array(0));
    cachedNativeEd25519Support = ok === true;
  } catch {
    cachedNativeEd25519Support = false;
  }
  return cachedNativeEd25519Support;
}

/**
 * Verify a raw 64-byte Ed25519 signature using native Web Crypto when available, or
 * strict RFC 8032 `@noble/ed25519` (`zip215: false`) fallback on older WebViews.
 */
export async function verifyEd25519Raw(
  publicKeyBytes: Uint8Array,
  messageBytes: Uint8Array,
  signatureBytes: Uint8Array,
  options: { engine?: Ed25519Engine } = {},
): Promise<{ valid: boolean; engineUsed: "webcrypto" | "noble" }> {
  if (publicKeyBytes.byteLength !== 32 || signatureBytes.byteLength !== 64) {
    return { valid: false, engineUsed: "noble" };
  }
  const requested = options.engine ?? "auto";
  const useNative =
    requested === "webcrypto"
      ? true
      : requested === "noble"
        ? false
        : await supportsNativeWebCryptoEd25519();

  if (useNative) {
    try {
      const pkCopy = new Uint8Array(publicKeyBytes.byteLength);
      pkCopy.set(publicKeyBytes);
      const sigCopy = new Uint8Array(signatureBytes.byteLength);
      sigCopy.set(signatureBytes);
      const msgCopy = new Uint8Array(messageBytes.byteLength);
      msgCopy.set(messageBytes);
      const key = await crypto.subtle.importKey("raw", pkCopy, { name: "Ed25519" }, false, ["verify"]);
      const valid = await crypto.subtle.verify("Ed25519", key, sigCopy, msgCopy);
      return { valid: Boolean(valid), engineUsed: "webcrypto" };
    } catch (err) {
      if (requested === "auto" && err instanceof DOMException && err.name === "NotSupportedError") {
        cachedNativeEd25519Support = false;
      } else {
        throw err;
      }
    }
  }

  // Strict RFC 8032 verification (rejects non-canonical / malleable signatures, matches OpenSSL Ed25519)
  const valid = await nobleEd25519.verifyAsync(signatureBytes, messageBytes, publicKeyBytes, {
    zip215: false,
  });
  return { valid: Boolean(valid), engineUsed: "noble" };
}

/**
 * Fail-closed verification of a detached Ed25519 signature envelope against pinned trust roots.
 */
export async function verifyDetachedSignature(
  rawPayloadBytes: Uint8Array,
  envelope: unknown,
  options: {
    expectedTrustDomain: TrustDomain;
    expectedArtifactType: SignedArtifactType;
    expectedSubject: string;
    trustRoots: readonly TrustRootKey[];
    channelSequence?: number;
    /**
     * Set when first accepting a manifest that no channel pointer vouches for. A key limited to a
     * channelSequence window cannot be evaluated without a sequence, so it must not authenticate
     * the manifest. Re-checks of an already accepted release leave this unset.
     */
    requireSequenceForKeyWindow?: boolean;
    engine?: Ed25519Engine;
  },
): Promise<VerifiedSignatureResult> {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new SignatureVerificationError("MALFORMED_ENVELOPE", "Signature envelope must be a JSON object.");
  }
  const envObj = envelope as Record<string, unknown>;

  // Explicit contract, algorithm, and signature syntax checks BEFORE generic schema rejection
  if (envObj.sigContractVersion !== SIG_CONTRACT_VERSION) {
    throw new SignatureVerificationError(
      "UNSUPPORTED_CONTRACT",
      `Unsupported sigContractVersion: ${String(envObj.sigContractVersion)} (expected ${SIG_CONTRACT_VERSION}).`,
    );
  }
  const rawSigs = envObj.signatures;
  if (!Array.isArray(rawSigs) || rawSigs.length === 0 || rawSigs.length > 4) {
    throw new SignatureVerificationError(
      "MALFORMED_SIGNATURE",
      "Signature envelope must contain 1..4 signature entries.",
    );
  }
  for (const item of rawSigs) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new SignatureVerificationError("MALFORMED_SIGNATURE", "Signature entry must be an object.");
    }
    const entry = item as Record<string, unknown>;
    if (entry.algorithm !== SUPPORTED_SIGNATURE_ALGORITHM) {
      throw new SignatureVerificationError(
        "UNSUPPORTED_ALGORITHM",
        `Rejected unsupported signature algorithm: ${String(entry.algorithm)}.`,
      );
    }
    decodeBase64Exact(entry.signatureBase64, 64, "signatures[].signatureBase64");
  }

  if (!validDetachedSignatureV2(envelope)) {
    throw new SignatureVerificationError(
      "MALFORMED_ENVELOPE",
      "Detached signature envelope failed schema-v2 validation.",
    );
  }
  const typedEnv = envelope as DetachedSignatureEnvelopeV2;

  if (typedEnv.trustDomain !== options.expectedTrustDomain) {
    throw new SignatureVerificationError(
      "TRUST_DOMAIN_MISMATCH",
      `Signature trustDomain '${typedEnv.trustDomain}' != expected '${options.expectedTrustDomain}'.`,
    );
  }
  if (typedEnv.artifactType !== options.expectedArtifactType) {
    throw new SignatureVerificationError(
      "ARTIFACT_TYPE_MISMATCH",
      `Signature artifactType '${typedEnv.artifactType}' != expected '${options.expectedArtifactType}'.`,
    );
  }
  if (typedEnv.subject !== options.expectedSubject) {
    throw new SignatureVerificationError(
      "SUBJECT_MISMATCH",
      `Signature subject '${typedEnv.subject}' != expected '${options.expectedSubject}'.`,
    );
  }

  // Verify exact canonical UTF-8 JSON representation & payloadSha256 binding
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawPayloadBytes));
  } catch (err) {
    throw new SignatureVerificationError(
      "NON_CANONICAL_JSON",
      `Signed artifact is not valid UTF-8 JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const canonicalBytes = canonicalJsonBytesStrict(parsed);
  if (!bytesEqual(canonicalBytes, rawPayloadBytes)) {
    throw new SignatureVerificationError(
      "NON_CANONICAL_JSON",
      "Signed artifact bytes do not match canonical JSON serialization.",
    );
  }
  const actualSha = await sha256HexBytes(rawPayloadBytes);
  if (actualSha !== typedEnv.payloadSha256) {
    throw new SignatureVerificationError(
      "PAYLOAD_HASH_MISMATCH",
      `Signed payloadSha256 mismatch: envelope=${typedEnv.payloadSha256}, actual=${actualSha}.`,
    );
  }

  // Strictly scope pinned trust roots to expectedTrustDomain
  const domainRoots = new Map<string, TrustRootKey>();
  const otherDomainKeyIds = new Set<string>();
  for (const root of options.trustRoots) {
    if (root.algorithm !== SUPPORTED_SIGNATURE_ALGORITHM) continue;
    if (root.trustDomain === options.expectedTrustDomain) {
      domainRoots.set(root.keyId, root);
    } else {
      otherDomainKeyIds.add(root.keyId);
    }
  }

  const seenKeyIds = new Set<string>();
  const verifiedKeyIds: string[] = [];
  let sawWrongDomainKey = false;
  let sawRetiredKey = false;
  let sawUnevaluableKey = false;
  let engineUsed: "webcrypto" | "noble" = "noble";

  for (const entry of typedEnv.signatures) {
    if (seenKeyIds.has(entry.keyId)) {
      throw new SignatureVerificationError(
        "DUPLICATE_KEY_ID",
        `Duplicate keyId '${entry.keyId}' in signature envelope.`,
      );
    }
    seenKeyIds.add(entry.keyId);

    const sigBytes = decodeBase64Exact(entry.signatureBase64, 64, `signatures[${entry.keyId}].signatureBase64`);
    const root = domainRoots.get(entry.keyId);
    if (!root) {
      if (otherDomainKeyIds.has(entry.keyId)) {
        sawWrongDomainKey = true;
      }
      continue;
    }

    if (root.status === "revoked") {
      throw new SignatureVerificationError(
        "REVOKED_KEY",
        `Signing key '${entry.keyId}' has been revoked and is rejected.`,
      );
    }
    if (
      root.revokedAtSequence !== undefined &&
      (options.channelSequence === undefined || options.channelSequence >= root.revokedAtSequence)
    ) {
      throw new SignatureVerificationError(
        "REVOKED_KEY",
        `Signing key '${entry.keyId}' was revoked at sequence ${root.revokedAtSequence}.`,
      );
    }
    if (
      options.requireSequenceForKeyWindow &&
      options.channelSequence === undefined &&
      (root.minChannelSequence !== undefined || root.maxChannelSequence !== undefined)
    ) {
      sawUnevaluableKey = true;
      continue;
    }
    if (
      options.channelSequence !== undefined &&
      root.maxChannelSequence !== undefined &&
      options.channelSequence > root.maxChannelSequence
    ) {
      sawRetiredKey = true;
      continue;
    }
    if (
      options.channelSequence !== undefined &&
      root.minChannelSequence !== undefined &&
      options.channelSequence < root.minChannelSequence
    ) {
      throw new SignatureVerificationError(
        "KEY_NOT_YET_VALID",
        `Signing key '${entry.keyId}' is not valid before channelSequence ${root.minChannelSequence}.`,
      );
    }

    const pkBytes = decodeBase64Exact(root.publicKeyBase64, 32, `trustRoots[${root.keyId}].publicKeyBase64`);
    const signingInput = await buildSigningBytes({
      trustDomain: options.expectedTrustDomain,
      artifactType: options.expectedArtifactType,
      subject: options.expectedSubject,
      keyId: entry.keyId,
      canonicalPayloadBytes: rawPayloadBytes,
    });
    const res = await verifyEd25519Raw(pkBytes, signingInput, sigBytes, { engine: options.engine });
    if (!res.valid) {
      throw new SignatureVerificationError(
        "INVALID_SIGNATURE",
        `Ed25519 signature verification failed for pinned key '${entry.keyId}' on '${options.expectedSubject}'.`,
      );
    }
    engineUsed = res.engineUsed;
    verifiedKeyIds.push(entry.keyId);
  }

  if (verifiedKeyIds.length === 0) {
    if (sawRetiredKey) {
      throw new SignatureVerificationError(
        "RETIRED_KEY",
        `No active non-retired key verified '${options.expectedSubject}' at sequence ${options.channelSequence}.`,
      );
    }
    if (sawUnevaluableKey) {
      throw new SignatureVerificationError(
        "CHANNEL_SEQUENCE_REQUIRED",
        `'${options.expectedSubject}' is signed only by keys limited to a channelSequence window. Install it through a signed channel pointer.`,
      );
    }
    if (sawWrongDomainKey) {
      throw new SignatureVerificationError(
        "TRUST_DOMAIN_MISMATCH",
        `Signature key belongs to a different trust domain than '${options.expectedTrustDomain}'.`,
      );
    }
    throw new SignatureVerificationError(
      "UNKNOWN_KEY",
      `No trusted pinned key for domain '${options.expectedTrustDomain}' matched '${options.expectedSubject}'.`,
    );
  }

  return {
    verified: true,
    sigContractVersion: SIG_CONTRACT_VERSION,
    algorithm: SUPPORTED_SIGNATURE_ALGORITHM,
    trustDomain: options.expectedTrustDomain,
    artifactType: options.expectedArtifactType,
    subject: options.expectedSubject,
    payloadSha256: actualSha,
    verifiedKeyIds,
    engineUsed,
  };
}
