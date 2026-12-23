/**
 * Schema-V2 release manifest validation, trust-boundary checks, and Web Crypto SHA-256 verification.
 *
 * Security & integrity boundaries:
 * - Always hashes the exact DECODED (post-HTTP-decompression) payload bytes via Web Crypto SHA-256
 *   and compares strictly against `artifact.decodedSha256` and `artifact.decodedBytes`.
 * - Never compares decoded payload bytes against compressed transport hashes (`compression.gzip`/`brotli`).
 * - Distinguishes payload integrity (SHA-256) from manifest authenticity (same-origin delivery in dev;
 *   detached publisher signature required before production rollout).
 * - Enforces strict clientMode separation: a `production` client HARD-REJECTS `private_development`
 *   manifests and any manifest with `containsPrivatePreviewData: true` or `distributionEligible: false`,
 *   with ZERO query-parameter bypass.
 */

import type {
  ChannelPointerV2,
  ManifestV2,
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
  QuranScriptPackV2,
  QuranSearchPackV2,
  RadioCatalogPackV2,
  RenderProfilesPackV2,
  SourceAttributionPackV2,
} from "../contracts.v2.generated";
import { CORE_PACK_KINDS_V2 } from "../contracts.v2.generated.ts";
import {
  validChannelV2,
  validManifestV2,
  validMushafLayoutPackV2,
  validMutashabihatPackV2,
  validQuranCorePackV2,
  validQuranScriptPackV2,
  validQuranSearchPackV2,
  validRadioCatalogPackV2,
  validRenderProfilesPackV2,
  validSourceAttributionPackV2,
} from "../validate.v2.generated.js";

import {
  canonicalJsonStringStrict,
  SignatureVerificationError,
} from "./signing.ts";

export { SignatureVerificationError } from "./signing.ts";

export const APP_SCHEMA_VERSION = 2;
export const SUPPORTED_READER_CONTRACTS = new Set<string>(["fathaker-v2.0"]);
export const MAX_RELEASE_TOTAL_BYTES = 32 * 1024 * 1024; // 32 MiB reasonable ceiling for core library
export const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024; // 16 MiB per single artifact

export type ClientMode = "production" | "private_development";
export type ManifestPackV2 = ManifestV2["packs"][number];
export type ManifestArtifactV2 = ManifestPackV2["artifacts"][number];

export class ManifestValidationError extends Error {
  readonly code:
    | "INVALID_SCHEMA"
    | "INCOMPATIBLE_SCHEMA"
    | "PRIVATE_MANIFEST_REJECTED"
    | "UNSAFE_PATH"
    | "INVALID_DEPENDENCY"
    | "PACK_HASH_MISMATCH"
    | "PACK_KIND_MISMATCH"
    | "SIZE_LIMIT_EXCEEDED"
    | "EXCLUDED_ASSET"
    | "UNSIGNED_MANIFEST"
    | "TRUST_DOMAIN_MISMATCH"
    | "CHANNEL_MISMATCH"
    | "REPLAY_DETECTED"
    | "MANIFEST_SUBSTITUTION"
    | "UNAUTHORIZED_DOWNGRADE";

  constructor(code: ManifestValidationError["code"], message: string) {
    super(message);
    this.name = "ManifestValidationError";
    this.code = code;
  }
}

export class IntegrityVerificationError extends Error {
  readonly code: "LENGTH_MISMATCH" | "HASH_MISMATCH" | "PACK_SCHEMA_INVALID" | "DECODE_ERROR";

  constructor(code: IntegrityVerificationError["code"], message: string) {
    super(message);
    this.name = "IntegrityVerificationError";
    this.code = code;
  }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = new Uint8Array(data.byteLength);
  buf.set(data);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Compute canonical JSON matching Python's `canonical_json_bytes_strict`
 * (`json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)`).
 */
export function canonicalJsonString(value: unknown): string {
  return canonicalJsonStringStrict(value);
}

export async function computePackSha256(artifacts: ManifestArtifactV2[]): Promise<string> {
  const descriptors = artifacts.map((a) => ({
    decodedBytes: a.decodedBytes,
    decodedSha256: a.decodedSha256,
    id: a.id,
    mediaType: a.mediaType,
  }));
  const bytes = new TextEncoder().encode(canonicalJsonString(descriptors));
  return sha256Hex(bytes);
}

export function isSafeArtifactPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.includes("..") || relPath.includes("\\")) {
    return false;
  }
  if (relPath.includes("QCF_SurahHeader_COLOR") || relPath.includes("qpc_v2_glyph")) {
    return false;
  }
  return /^(packs|assets)\/[a-zA-Z0-9._-]+$/.test(relPath);
}

export function isSafeMetadataPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.includes("..") || relPath.includes("\\") || relPath.includes("?") || relPath.includes("#") || relPath.includes("%")) {
    return false;
  }
  return (
    /^releases\/[a-zA-Z0-9._-]+\/manifest(?:\.sig)?\.json$/.test(relPath) ||
    /^channels\/[a-zA-Z0-9._-]+(?:\.sig)?\.json$/.test(relPath)
  );
}

export function deriveDetachedSignaturePath(relPath: string): string {
  if (!isSafeMetadataPath(relPath) || relPath.endsWith(".sig.json") || !relPath.endsWith(".json")) {
    throw new ManifestValidationError("UNSAFE_PATH", `Cannot derive detached signature path for: ${relPath}`);
  }
  return relPath.slice(0, -".json".length) + ".sig.json";
}

export function resolveSafeContentUrl(baseUrl: string, relPath: string, allowedOrigin?: string): string {
  if (!isSafeArtifactPath(relPath) && !isSafeMetadataPath(relPath)) {
    throw new ManifestValidationError("UNSAFE_PATH", `Rejected unsafe artifact path: ${relPath}`);
  }
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  const originRef = allowedOrigin ?? (typeof location !== "undefined" ? location.origin : "http://127.0.0.1");
  const resolved = new URL(relPath, new URL(normalizedBase, originRef));
  if (resolved.origin !== new URL(originRef).origin) {
    throw new ManifestValidationError(
      "UNSAFE_PATH",
      `Rejected cross-origin artifact URL: ${resolved.origin} !== ${new URL(originRef).origin}`,
    );
  }
  if (resolved.search || resolved.hash) {
    throw new ManifestValidationError("UNSAFE_PATH", `Rejected query/fragment in content URL: ${relPath}`);
  }
  return resolved.pathname;
}

export function validateChannelPointer(
  raw: unknown,
  options: { clientMode: ClientMode; expectedChannel?: string },
): ChannelPointerV2 {
  if (!validChannelV2(raw)) {
    throw new ManifestValidationError("INVALID_SCHEMA", "Invalid schema-v2 channel pointer.");
  }
  const channel = raw as ChannelPointerV2;
  const expectedPubMode = options.clientMode === "production" ? "public_eligible" : "private_development";
  if (options.clientMode === "production" && channel.publicationMode !== "public_eligible") {
    throw new ManifestValidationError(
      "PRIVATE_MANIFEST_REJECTED",
      "Production client rejected non-public channel pointer.",
    );
  }
  if (channel.trustDomain !== options.clientMode || channel.publicationMode !== expectedPubMode) {
    throw new ManifestValidationError(
      "TRUST_DOMAIN_MISMATCH",
      `Channel '${channel.channel}' trustDomain='${channel.trustDomain}' / publicationMode='${channel.publicationMode}' does not match clientMode='${options.clientMode}'.`,
    );
  }
  if (options.expectedChannel && channel.channel !== options.expectedChannel) {
    throw new ManifestValidationError(
      "CHANNEL_MISMATCH",
      `Channel payload declares channel='${channel.channel}' != expected '${options.expectedChannel}'.`,
    );
  }
  const expectedManifestPath = `releases/${channel.activeReleaseId}/manifest.json`;
  const expectedSigPath = `releases/${channel.activeReleaseId}/manifest.sig.json`;
  if (channel.manifestPath !== expectedManifestPath || channel.manifestSignaturePath !== expectedSigPath) {
    throw new ManifestValidationError(
      "MANIFEST_SUBSTITUTION",
      `Channel '${channel.channel}' manifest paths do not strictly bind to activeReleaseId '${channel.activeReleaseId}'.`,
    );
  }
  if (channel.rollbackAuthorization) {
    if (
      channel.rollbackAuthorization.authorized !== true ||
      channel.rollbackAuthorization.toReleaseId !== channel.activeReleaseId ||
      channel.rollbackAuthorization.fromReleaseId === channel.activeReleaseId
    ) {
      throw new ManifestValidationError(
        "INVALID_SCHEMA",
        `Channel '${channel.channel}' carries inconsistent rollbackAuthorization metadata.`,
      );
    }
  }
  return channel;
}

export async function validateManifestForClient(
  raw: unknown,
  options: {
    clientMode: ClientMode;
    expectedReleaseId?: string;
    expectedSchemaVersion?: number;
    supportedReaderContracts?: ReadonlySet<string>;
  },
): Promise<ManifestV2> {
  if (!validManifestV2(raw)) {
    const schemaNum = (raw as Record<string, unknown> | null)?.schema;
    if (typeof schemaNum === "number" && schemaNum !== (options.expectedSchemaVersion ?? APP_SCHEMA_VERSION)) {
      throw new ManifestValidationError(
        "INCOMPATIBLE_SCHEMA",
        `Unsupported dataset schema version: ${schemaNum} (supported: ${APP_SCHEMA_VERSION}).`,
      );
    }
    throw new ManifestValidationError("INVALID_SCHEMA", "Release manifest failed schema-v2 validation.");
  }
  const manifest = raw as ManifestV2;
  const appVer = options.expectedSchemaVersion ?? APP_SCHEMA_VERSION;
  const readerContracts = options.supportedReaderContracts ?? SUPPORTED_READER_CONTRACTS;

  // Explicit application/dataset compatibility gate
  if (
    appVer < manifest.compatibility.minAppSchemaVersion ||
    appVer > manifest.compatibility.maxAppSchemaVersion
  ) {
    throw new ManifestValidationError(
      "INCOMPATIBLE_SCHEMA",
      `Release '${manifest.releaseId}' requires app schema ${manifest.compatibility.minAppSchemaVersion}..${manifest.compatibility.maxAppSchemaVersion} (client is ${appVer}).`,
    );
  }
  if (!readerContracts.has(manifest.compatibility.readerContractVersion)) {
    throw new ManifestValidationError(
      "INCOMPATIBLE_SCHEMA",
      `Release '${manifest.releaseId}' requires unsupported reader contract '${manifest.compatibility.readerContractVersion}'.`,
    );
  }

  // Strict production vs private_development boundary (ZERO query-parameter bypass!)
  if (options.clientMode === "production") {
    if (
      manifest.publicationMode !== "public_eligible" ||
      manifest.trustDomain !== "production" ||
      !manifest.distributionEligible ||
      !manifest.deploymentEligible ||
      manifest.containsPrivatePreviewData ||
      manifest.mutashabihatStatus === "private_preview_unapproved"
    ) {
      throw new ManifestValidationError(
        "PRIVATE_MANIFEST_REJECTED",
        `Production client refused private or non-public-eligible release '${manifest.releaseId}'.`,
      );
    }
  } else if (manifest.trustDomain !== "private_development" || manifest.publicationMode !== "private_development") {
    throw new ManifestValidationError(
      "TRUST_DOMAIN_MISMATCH",
      `Private development client refused cross-domain manifest '${manifest.releaseId}' (trustDomain='${manifest.trustDomain}').`,
    );
  }

  // Mandatory detached Ed25519 authenticity policy (no unsigned fallback!)
  if (manifest.trustModel.authenticityStatus !== "ed25519_detached_signed_v1") {
    throw new ManifestValidationError(
      "UNSIGNED_MANIFEST",
      `Manifest '${manifest.releaseId}' does not declare signed authenticityStatus ('${manifest.trustModel.authenticityStatus}').`,
    );
  }
  if (
    manifest.trustModel.sigContractVersion !== undefined &&
    manifest.trustModel.sigContractVersion !== "fathaker-sig-v1"
  ) {
    throw new ManifestValidationError(
      "INVALID_SCHEMA",
      `Manifest '${manifest.releaseId}' declares unsupported sigContractVersion '${manifest.trustModel.sigContractVersion}'.`,
    );
  }
  if (
    manifest.trustModel.signatureAlgorithm !== undefined &&
    manifest.trustModel.signatureAlgorithm !== "Ed25519"
  ) {
    throw new ManifestValidationError(
      "INVALID_SCHEMA",
      `Manifest '${manifest.releaseId}' declares unsupported signatureAlgorithm '${manifest.trustModel.signatureAlgorithm}'.`,
    );
  }
  if (options.expectedReleaseId && manifest.releaseId !== options.expectedReleaseId) {
    throw new ManifestValidationError(
      "MANIFEST_SUBSTITUTION",
      `Manifest declares releaseId='${manifest.releaseId}' != expected '${options.expectedReleaseId}'.`,
    );
  }

  // Verify unique pack IDs, safe artifact paths, size bounds, packSha256, and acyclic dependency DAG
  const packMap = new Map<string, ManifestPackV2>();
  const fontAssetIds = new Set<string>();
  let totalBytes = 0;

  for (const pack of manifest.packs) {
    if (packMap.has(pack.id)) {
      throw new ManifestValidationError("INVALID_DEPENDENCY", `Duplicate pack ID '${pack.id}' in manifest.`);
    }
    if (pack.id.includes("qpc-v2") || pack.id.includes("qcf")) {
      throw new ManifestValidationError("EXCLUDED_ASSET", `Excluded pack '${pack.id}' is prohibited in core library.`);
    }
    if (options.clientMode === "production" && !pack.distributionEligible) {
      throw new ManifestValidationError(
        "PRIVATE_MANIFEST_REJECTED",
        `Production client refused ineligible pack '${pack.id}' (distributionEligible=false).`,
      );
    }
    // `kind` decides whether a pack is decoded and checked as JSON, so a signed manifest must not
    // be able to relabel a core pack, make it optional, or hide JSON among cached binary assets.
    const coreKind = CORE_PACK_KINDS_V2[pack.id];
    if (coreKind !== undefined && (pack.kind !== coreKind || !pack.required)) {
      throw new ManifestValidationError(
        "PACK_KIND_MISMATCH",
        `Core pack '${pack.id}' must be a required '${coreKind}' pack, got kind='${pack.kind}' required=${pack.required}.`,
      );
    }
    const jsonArtifacts = pack.artifacts.filter((art) => /^application\/json\b/i.test(art.mediaType)).length;
    if (pack.kind === "indexeddb-json" ? pack.artifacts.length !== 1 || jsonArtifacts !== 1 : jsonArtifacts > 0) {
      throw new ManifestValidationError(
        "PACK_KIND_MISMATCH",
        `Pack '${pack.id}' artifacts do not match its kind '${pack.kind}'.`,
      );
    }
    packMap.set(pack.id, pack);

    let packSum = 0;
    for (const art of pack.artifacts) {
      if (!isSafeArtifactPath(art.path)) {
        throw new ManifestValidationError("UNSAFE_PATH", `Unsafe artifact path '${art.path}' in pack '${pack.id}'.`);
      }
      if (options.clientMode === "production") {
        if (!art.distributionEligible) {
          throw new ManifestValidationError(
            "PRIVATE_MANIFEST_REJECTED",
            `Production client refused ineligible artifact '${art.path}' in pack '${pack.id}' (distributionEligible=false).`,
          );
        }
        if (!Array.isArray(art.attributionRefs) || art.attributionRefs.length === 0) {
          throw new ManifestValidationError(
            "PRIVATE_MANIFEST_REJECTED",
            `Production client refused artifact '${art.path}' in pack '${pack.id}' with empty attributionRefs.`,
          );
        }
      }
      if (art.decodedBytes <= 0 || art.decodedBytes > MAX_ARTIFACT_BYTES) {
        throw new ManifestValidationError("SIZE_LIMIT_EXCEEDED", `Artifact '${art.path}' exceeds size limit.`);
      }
      packSum += art.decodedBytes;
      if (pack.id === "font-assets") {
        fontAssetIds.add(art.id);
      }
    }
    if (packSum !== pack.totalDecodedBytes) {
      throw new ManifestValidationError(
        "SIZE_LIMIT_EXCEEDED",
        `Pack '${pack.id}' totalDecodedBytes (${pack.totalDecodedBytes}) != sum of artifacts (${packSum}).`,
      );
    }
    totalBytes += packSum;
    if (totalBytes > MAX_RELEASE_TOTAL_BYTES) {
      throw new ManifestValidationError(
        "SIZE_LIMIT_EXCEEDED",
        `Release '${manifest.releaseId}' total size (${totalBytes} B) exceeds safety limit (${MAX_RELEASE_TOTAL_BYTES} B).`,
      );
    }
    const expectedPackSha = await computePackSha256(pack.artifacts);
    if (expectedPackSha !== pack.packSha256) {
      throw new ManifestValidationError(
        "PACK_HASH_MISMATCH",
        `Pack '${pack.id}' packSha256 mismatch: expected ${expectedPackSha}, manifest had ${pack.packSha256}.`,
      );
    }
  }

  // Required core packs check
  for (const reqPack of [
    "quran-core",
    "quran-script-qpc-hafs",
    "quran-script-digital-khatt-v2",
    "mushaf-layout-1421h",
    "quran-search",
    "mutashabihat",
    "render-profiles",
    "font-assets",
    "source-attribution",
  ]) {
    if (!packMap.has(reqPack)) {
      throw new ManifestValidationError("INVALID_DEPENDENCY", `Manifest missing required core pack '${reqPack}'.`);
    }
  }

  // Dependency DAG check (no missing targets, no cycles)
  const visitState = new Map<string, 1 | 2>();
  const dfs = (id: string) => {
    visitState.set(id, 1);
    const p = packMap.get(id)!;
    for (const dep of p.dependsOn) {
      if (!packMap.has(dep)) {
        throw new ManifestValidationError("INVALID_DEPENDENCY", `Pack '${id}' depends on missing pack '${dep}'.`);
      }
      const st = visitState.get(dep);
      if (st === 1) {
        throw new ManifestValidationError("INVALID_DEPENDENCY", `Cyclic dependency detected involving '${dep}'.`);
      }
      if (!st) dfs(dep);
    }
    visitState.set(id, 2);
  };
  for (const id of packMap.keys()) {
    if (!visitState.has(id)) dfs(id);
  }

  // Render profile dependency check
  for (const dep of manifest.renderProfileDependencies) {
    for (const pid of dep.requiredPackIds) {
      if (!packMap.has(pid)) {
        throw new ManifestValidationError(
          "INVALID_DEPENDENCY",
          `RenderProfile '${dep.profileCode}' requires missing pack '${pid}'.`,
        );
      }
    }
    for (const fid of dep.requiredFontAssetIds) {
      if (!fontAssetIds.has(fid)) {
        throw new ManifestValidationError(
          "INVALID_DEPENDENCY",
          `RenderProfile '${dep.profileCode}' requires missing font asset '${fid}'.`,
        );
      }
    }
  }

  return manifest;
}

export async function verifyDecodedArtifactBytes(
  bytes: Uint8Array,
  artifact: ManifestArtifactV2,
): Promise<void> {
  if (bytes.byteLength !== artifact.decodedBytes) {
    throw new IntegrityVerificationError(
      "LENGTH_MISMATCH",
      `Artifact '${artifact.path}' byte length mismatch: expected ${artifact.decodedBytes}, got ${bytes.byteLength}.`,
    );
  }
  const actualSha = await sha256Hex(bytes);
  if (actualSha !== artifact.decodedSha256) {
    throw new IntegrityVerificationError(
      "HASH_MISMATCH",
      `Artifact '${artifact.path}' SHA-256 mismatch: expected ${artifact.decodedSha256}, got ${actualSha}.`,
    );
  }
}

export type AnyJsonPackV2 =
  | QuranCorePackV2
  | QuranScriptPackV2
  | MushafLayoutPackV2
  | QuranSearchPackV2
  | MutashabihatPackV2
  | RenderProfilesPackV2
  | RadioCatalogPackV2
  | SourceAttributionPackV2;

export function validatePackObject(packId: string, parsed: unknown): boolean {
  if (packId === "quran-core") return Boolean(validQuranCorePackV2(parsed));
  if (packId.startsWith("quran-script-")) return Boolean(validQuranScriptPackV2(parsed));
  if (packId === "mushaf-layout-1421h") return Boolean(validMushafLayoutPackV2(parsed));
  if (packId === "quran-search") return Boolean(validQuranSearchPackV2(parsed));
  if (packId === "mutashabihat") return Boolean(validMutashabihatPackV2(parsed));
  if (packId === "render-profiles") return Boolean(validRenderProfilesPackV2(parsed));
  if (packId === "radio-catalog") return Boolean(validRadioCatalogPackV2(parsed));
  if (packId === "source-attribution") return Boolean(validSourceAttributionPackV2(parsed));
  return false;
}

export function decodeAndValidateJsonPack(packId: string, bytes: Uint8Array): AnyJsonPackV2 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (err) {
    throw new IntegrityVerificationError(
      "DECODE_ERROR",
      `Failed to decode UTF-8 JSON for pack '${packId}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const knownPack =
    packId === "quran-core" ||
    packId.startsWith("quran-script-") ||
    packId === "mushaf-layout-1421h" ||
    packId === "quran-search" ||
    packId === "mutashabihat" ||
    packId === "render-profiles" ||
    packId === "radio-catalog" ||
    packId === "source-attribution";
  if (!knownPack) {
    throw new IntegrityVerificationError("PACK_SCHEMA_INVALID", `Unknown JSON packId '${packId}'.`);
  }
  if (!validatePackObject(packId, parsed)) {
    throw new IntegrityVerificationError("PACK_SCHEMA_INVALID", `Pack '${packId}' failed schema-v2 validation.`);
  }
  return parsed as AnyJsonPackV2;
}
