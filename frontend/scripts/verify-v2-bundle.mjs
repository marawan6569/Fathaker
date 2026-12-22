#!/usr/bin/env node
/**
 * Build-time cryptographic & eligibility verifier for Fathaker schema-v2 content bundles (Phase 6E.0B / H6).
 *
 * Reuses the exact shared TypeScript verification modules from `frontend/src/lib/v2/`
 * (`integrity.ts`, `signing.ts`, `trustRoots.ts`) so publisher, build packaging, and
 * runtime clients share a single Ed25519 + canonical-JSON + schema-v2 implementation.
 *
 * Security invariants:
 * - Preserves `PRODUCTION_TRUST_ROOTS = []` (strictly fail-closed on real production builds).
 * - Authenticates detached Ed25519 signatures for BOTH channel pointers (`channels/*.json`)
 *   and direct manifests (`releases/<id>/manifest.json`).
 * - Verifies trust domain, publication mode, schema/reader contracts, channel↔manifest bindings,
 *   signing-key validity/revocation/sequence policy, `signingKeyIds` declaration, required AND
 *   optional pack/artifact `distributionEligible` flags, SHA-256 & byte lengths (including any
 *   present `.gz`/`.br` sidecars), AJV schema + semantic cross-checks, and `source-attribution`
 *   rights evidence closure.
 * - Rejects unexpected/unlisted files when verifying a staged `content-v2/` directory.
 * - Morphology-free (strictly scoped to active schema-v2 core release contracts).
 *
 * CLI Usage:
 *   node scripts/verify-v2-bundle.mjs <contentRepoDir> <entryRelPath|--staged-dir> [production|private_development]
 */

import fs from "node:fs";
import path from "node:path";
import {
  decodeAndValidateJsonPack,
  deriveDetachedSignaturePath,
  isSafeArtifactPath,
  isSafeMetadataPath,
  sha256Hex,
  validateChannelPointer,
  validateManifestForClient,
  verifyDecodedArtifactBytes,
} from "../src/lib/v2/integrity.ts";
import { verifyDetachedSignature } from "../src/lib/v2/signing.ts";
import {
  PRIVATE_DEV_TRUST_ROOTS,
  PRODUCTION_TRUST_ROOTS,
} from "../src/lib/v2/trustRoots.ts";

const CHANNEL_ENTRY_RE = /^channels\/([a-zA-Z0-9._-]+)\.json$/;
const DIRECT_MANIFEST_ENTRY_RE = /^releases\/([a-zA-Z0-9._-]+)\/manifest\.json$/;
const EXCLUDED_PATH_RE = /(?:qpc[-_]v2|qcf|QCF_SurahHeader_COLOR|quran[-_]morphology)/i;
const BAD_RIGHTS_STATUS_RE = /(?:unresolved|restricted|unconfirmed|prohibited|not_cleared|pending)/i;
const REAL_RESTRICTED_PROVIDER_RE = /(?:qul|kfgqpc|tarteel|quran\.com|digital[ _-]?khatt)/i;

function normalizeClientMode(mode) {
  if (mode === "production" || mode === "private_development") return mode;
  throw new Error(`INVALID_CLIENT_MODE: Expected 'production' or 'private_development', got '${String(mode)}'.`);
}

function resolveSafeRepoFile(repoRoot, relPath, label, { allowMissing = false } = {}) {
  if (
    typeof relPath !== "string" ||
    !relPath ||
    relPath.startsWith("/") ||
    relPath.includes("..") ||
    relPath.includes("\\") ||
    relPath.includes("?") ||
    relPath.includes("#") ||
    relPath.includes("%")
  ) {
    throw new Error(`UNSAFE_PATH: Refusing unsafe ${label} path '${String(relPath)}'.`);
  }
  if (EXCLUDED_PATH_RE.test(relPath)) {
    throw new Error(`EXCLUDED_ASSET: Refusing excluded/restricted ${label} path '${relPath}'.`);
  }
  const abs = path.resolve(repoRoot, relPath);
  const rootWithSep = repoRoot.endsWith(path.sep) ? repoRoot : repoRoot + path.sep;
  if (!abs.startsWith(rootWithSep)) {
    throw new Error(`UNSAFE_PATH: ${label} path escapes content repository root: '${relPath}'.`);
  }
  if (!fs.existsSync(abs)) {
    if (allowMissing) return null;
    throw new Error(`MISSING_FILE: Missing required ${label} file '${relPath}'.`);
  }
  const lstat = fs.lstatSync(abs);
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new Error(`UNSAFE_PATH: ${label} path must be a regular non-symlink file: '${relPath}'.`);
  }
  const realRoot = fs.realpathSync(repoRoot);
  const realAbs = fs.realpathSync(abs);
  const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (!realAbs.startsWith(realRootWithSep)) {
    throw new Error(`UNSAFE_PATH: ${label} realpath escapes content repository root: '${relPath}'.`);
  }
  return abs;
}

function readJsonBytesAndParse(absPath, label) {
  const bytes = new Uint8Array(fs.readFileSync(absPath));
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (err) {
    throw new Error(
      `INVALID_JSON: Invalid UTF-8 JSON for ${label} (${path.basename(absPath)}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { bytes, parsed };
}

function resolveTrustRootsForBundle(clientMode, { overrideTrustRoots, syntheticPackagingTest = false } = {}) {
  const expectedDomain = clientMode === "production" ? "production" : "private_development";
  if (overrideTrustRoots !== undefined && clientMode === "production" && syntheticPackagingTest !== true) {
    throw new Error(
      "UNTRUSTED_OVERRIDE_REJECTED: Custom production trust roots are refused outside explicit synthetic packaging tests.",
    );
  }
  const rawRoots =
    overrideTrustRoots !== undefined
      ? overrideTrustRoots
      : clientMode === "production"
        ? PRODUCTION_TRUST_ROOTS
        : PRIVATE_DEV_TRUST_ROOTS;

  const domainRoots = (Array.isArray(rawRoots) ? rawRoots : []).filter(
    (k) =>
      k &&
      typeof k === "object" &&
      k.algorithm === "Ed25519" &&
      k.trustDomain === expectedDomain &&
      typeof k.keyId === "string" &&
      k.keyId.length > 0 &&
      typeof k.publicKeyBase64 === "string" &&
      k.publicKeyBase64.length > 0,
  );
  // Require at least one non-revoked trust root while keeping revoked/retiring entries in the list
  // so verifyDetachedSignature() emits exact REVOKED_KEY / RETIRED_KEY diagnostics.
  if (!domainRoots.some((k) => k.status !== "revoked")) {
    throw new Error(
      `EMPTY_TRUST_ROOTS: Refusing ${clientMode} bundle because zero active Ed25519 trust roots are configured for trustDomain='${expectedDomain}'.`,
    );
  }
  return { expectedDomain, trustRoots: domainRoots };
}

function collectRelativeFilesRecursive(rootDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) {
        throw new Error(`UNSAFE_PATH: Symbolic link forbidden in staged content directory: '${path.relative(rootDir, full)}'.`);
      }
      if (lstat.isDirectory()) {
        walk(full);
      } else if (lstat.isFile()) {
        out.push(path.relative(rootDir, full).replace(/\\/g, "/"));
      } else {
        throw new Error(`UNSAFE_PATH: Non-regular file forbidden in staged content directory: '${path.relative(rootDir, full)}'.`);
      }
    }
  };
  walk(rootDir);
  return out.sort();
}

function assertSourceAttributionClosure(sourceAttributionPack, referencedIds, { clientMode, syntheticPackagingTest }) {
  if (!sourceAttributionPack) {
    throw new Error("MISSING_ATTRIBUTION_PACK: Manifest is missing decoded 'source-attribution' pack payload.");
  }
  const resourceMap = new Map();
  for (const res of sourceAttributionPack.resources) {
    if (resourceMap.has(res.id)) {
      throw new Error(`DUPLICATE_ATTRIBUTION_ID: Duplicate resource id '${res.id}' in source-attribution pack.`);
    }
    resourceMap.set(res.id, res);
    if (clientMode === "production") {
      if (res.distributionEligible && BAD_RIGHTS_STATUS_RE.test(res.rightsStatus)) {
        throw new Error(
          `CONTRADICTORY_RIGHTS_METADATA: Resource '${res.id}' declares distributionEligible=true with rightsStatus='${res.rightsStatus}'.`,
        );
      }
      if (syntheticPackagingTest) {
        const providerAndId = `${res.provider} ${res.id}`;
        if (REAL_RESTRICTED_PROVIDER_RE.test(providerAndId) || (!res.isFirstParty && !/^synthetic\b/i.test(res.provider))) {
          throw new Error(
            `SYNTHETIC_TEST_GUARD: Refusing non-synthetic attribution resource '${res.id}' (provider='${res.provider}') under synthetic packaging test trust roots.`,
          );
        }
      }
    }
  }

  for (const refId of referencedIds) {
    const res = resourceMap.get(refId);
    if (!res) {
      throw new Error(
        `MISSING_ATTRIBUTION_REF: Artifact references unknown source-attribution resource '${refId}'.`,
      );
    }
    if (clientMode === "production") {
      if (!res.distributionEligible) {
        throw new Error(
          `INELIGIBLE_RIGHTS_SOURCE: Referenced resource '${refId}' has distributionEligible=false.`,
        );
      }
      if (BAD_RIGHTS_STATUS_RE.test(res.rightsStatus)) {
        throw new Error(
          `UNRESOLVED_RIGHTS_GATE: Referenced resource '${refId}' has non-cleared rightsStatus='${res.rightsStatus}'.`,
        );
      }
      if (!res.licenseName.trim() || !res.requiredAttribution.trim() || !res.originalAuthors.trim()) {
        throw new Error(
          `INCOMPLETE_ATTRIBUTION: Referenced resource '${refId}' lacks required licence/author/attribution text.`,
        );
      }
      if (!res.isFirstParty && (!res.officialUrl.trim() || !res.licenseUrl.trim())) {
        throw new Error(
          `INCOMPLETE_ATTRIBUTION_URLS: Third-party referenced resource '${refId}' lacks officialUrl or licenseUrl.`,
        );
      }
    }
  }
}

async function verifyOptionalSidecar(repoRoot, art, ext, meta, label) {
  const sidecarRel = `${art.path}.${ext}`;
  const abs = resolveSafeRepoFile(repoRoot, sidecarRel, `${label} .${ext} sidecar`, { allowMissing: true });
  if (!abs) return null;
  if (!meta || typeof meta.bytes !== "number" || typeof meta.sha256 !== "string") {
    throw new Error(
      `UNDECLARED_SIDECAR: Unexpected compressed sidecar '${sidecarRel}' without signed compression metadata.`,
    );
  }
  const sideBytes = new Uint8Array(fs.readFileSync(abs));
  if (sideBytes.byteLength !== meta.bytes) {
    throw new Error(
      `SIDECAR_LENGTH_MISMATCH: Sidecar '${sidecarRel}' length mismatch: expected ${meta.bytes}, got ${sideBytes.byteLength}.`,
    );
  }
  const actualSha = await sha256Hex(sideBytes);
  if (actualSha !== meta.sha256) {
    throw new Error(
      `SIDECAR_HASH_MISMATCH: Sidecar '${sidecarRel}' SHA-256 mismatch: expected ${meta.sha256}, got ${actualSha}.`,
    );
  }
  return sidecarRel;
}

/**
 * Cryptographically verify a direct release manifest (`releases/<id>/manifest.json`)
 * and every required & optional pack/artifact it references.
 */
export async function verifyDirectManifestBundle(
  contentRepoDir,
  manifestRelPath,
  {
    clientMode = "production",
    expectedReleaseId = undefined,
    expectedManifestSha256 = undefined,
    channelSequence = undefined,
    overrideTrustRoots = undefined,
    syntheticPackagingTest = false,
    verifyExactDirectoryInventory = false,
    includeVerifiedSidecars = false,
    extraAllowedRelPaths = [],
  } = {},
) {
  const mode = normalizeClientMode(clientMode);
  const repoRoot = path.resolve(contentRepoDir);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    throw new Error(`MISSING_REPO_DIR: Content directory does not exist: '${repoRoot}'.`);
  }
  const match = DIRECT_MANIFEST_ENTRY_RE.exec(String(manifestRelPath || ""));
  if (!match || !isSafeMetadataPath(manifestRelPath)) {
    throw new Error(`UNSAFE_ENTRY_PATH: Invalid direct manifest path '${String(manifestRelPath)}'.`);
  }
  const pathReleaseId = match[1];
  if (expectedReleaseId !== undefined && expectedReleaseId !== pathReleaseId) {
    throw new Error(
      `MANIFEST_SUBSTITUTION: Direct manifest path releaseId '${pathReleaseId}' != expected '${expectedReleaseId}'.`,
    );
  }

  const { expectedDomain, trustRoots } = resolveTrustRootsForBundle(mode, {
    overrideTrustRoots,
    syntheticPackagingTest,
  });

  const manifestAbs = resolveSafeRepoFile(repoRoot, manifestRelPath, "manifest");
  const manifestSigRel = deriveDetachedSignaturePath(manifestRelPath);
  const manifestSigAbs = resolveSafeRepoFile(repoRoot, manifestSigRel, "manifest signature");

  const { bytes: manifestBytes, parsed: rawManifest } = readJsonBytesAndParse(manifestAbs, "manifest");
  const { parsed: manifestSig } = readJsonBytesAndParse(manifestSigAbs, "manifest signature");

  const actualManifestSha = await sha256Hex(manifestBytes);
  if (expectedManifestSha256 && actualManifestSha !== expectedManifestSha256) {
    throw new Error(
      `MANIFEST_SHA_MISMATCH: Expected manifestSha256=${expectedManifestSha256}, actual=${actualManifestSha}.`,
    );
  }

  const effectiveSequence =
    typeof channelSequence === "number"
      ? channelSequence
      : typeof rawManifest?.releaseSequence === "number"
        ? rawManifest.releaseSequence
        : undefined;

  // 1. Authenticate detached Ed25519 manifest signature
  const sigResult = await verifyDetachedSignature(manifestBytes, manifestSig, {
    expectedArtifactType: "manifest",
    expectedTrustDomain: expectedDomain,
    expectedSubject: manifestRelPath,
    trustRoots,
    channelSequence: effectiveSequence,
  });

  // 2. Full schema-v2, compatibility, trust-domain, eligibility (required + optional), and DAG checks
  const manifest = await validateManifestForClient(rawManifest, {
    clientMode: mode,
    expectedReleaseId: expectedReleaseId ?? pathReleaseId,
  });

  if (Array.isArray(manifest.trustModel.signingKeyIds)) {
    const declaredKeys = new Set(manifest.trustModel.signingKeyIds);
    for (const kid of sigResult.verifiedKeyIds) {
      if (!declaredKeys.has(kid)) {
        throw new Error(
          `SIGNING_KEY_METADATA_MISMATCH: Verified manifest key '${kid}' is absent from manifest.trustModel.signingKeyIds.`,
        );
      }
    }
  }

  // 3. Verify EVERY pack (required AND optional) and EVERY artifact before any file is emitted
  const relPaths = new Set([manifestRelPath, manifestSigRel]);
  const sidecarPaths = new Set();
  const seenArtifacts = new Map();
  const verifiedPackIds = [];
  const referencedAttributionIds = new Set();
  let sourceAttributionPack = null;
  let radioCatalogPack = null;

  for (const pack of manifest.packs) {
    if (mode === "production" && !pack.distributionEligible) {
      throw new Error(
        `INELIGIBLE_PACK: Production bundle refused pack '${pack.id}' with distributionEligible=false.`,
      );
    }

    for (const art of pack.artifacts) {
      if (!isSafeArtifactPath(art.path) || EXCLUDED_PATH_RE.test(art.path)) {
        throw new Error(`UNSAFE_ARTIFACT_PATH: Refusing artifact '${art.path}' in pack '${pack.id}'.`);
      }
      if (mode === "production" && !art.distributionEligible) {
        throw new Error(
          `INELIGIBLE_ARTIFACT: Production bundle refused artifact '${art.path}' in pack '${pack.id}'.`,
        );
      }
      const prevDesc = seenArtifacts.get(art.path);
      if (prevDesc && (prevDesc.decodedSha256 !== art.decodedSha256 || prevDesc.decodedBytes !== art.decodedBytes)) {
        throw new Error(
          `CONFLICTING_ARTIFACT_PATH: Artifact path '${art.path}' has conflicting descriptors in manifest.`,
        );
      }
      seenArtifacts.set(art.path, art);

      const artAbs = resolveSafeRepoFile(repoRoot, art.path, `pack '${pack.id}' artifact`);
      const artBytes = new Uint8Array(fs.readFileSync(artAbs));
      await verifyDecodedArtifactBytes(artBytes, art);

      const gzSidecar = await verifyOptionalSidecar(
        repoRoot,
        art,
        "gz",
        art.compression?.gzip,
        `pack '${pack.id}' artifact`,
      );
      if (gzSidecar) sidecarPaths.add(gzSidecar);

      const brSidecar = await verifyOptionalSidecar(
        repoRoot,
        art,
        "br",
        art.compression?.brotli,
        `pack '${pack.id}' artifact`,
      );
      if (brSidecar) sidecarPaths.add(brSidecar);

      for (const refId of art.attributionRefs || []) {
        referencedAttributionIds.add(refId);
      }

      if (pack.kind === "indexeddb-json") {
        const decoded = decodeAndValidateJsonPack(pack.id, artBytes);
        if (decoded && typeof decoded === "object") {
          if ("releaseId" in decoded && decoded.releaseId !== manifest.releaseId) {
            throw new Error(
              `PACK_RELEASE_ID_MISMATCH: Pack '${pack.id}' declares releaseId='${decoded.releaseId}' != manifest '${manifest.releaseId}'.`,
            );
          }
          if ("packId" in decoded && decoded.packId !== pack.id) {
            throw new Error(
              `PACK_ID_MISMATCH: Pack '${pack.id}' artifact declares packId='${decoded.packId}'.`,
            );
          }
          if (pack.id === "mutashabihat" && mode === "production") {
            if (decoded.visibility !== "public_eligible" || decoded.containsPrivatePreviewData) {
              throw new Error(
                `INELIGIBLE_MUTASHABIHAT_PACK: Production bundle refused mutashabihat visibility='${decoded.visibility}' containsPrivatePreviewData=${decoded.containsPrivatePreviewData}.`,
              );
            }
            if (decoded.datasetStatus === "private_preview_unapproved") {
              throw new Error(
                "INELIGIBLE_MUTASHABIHAT_PACK: Production bundle refused private_preview_unapproved mutashabihat pack.",
              );
            }
            if (
              decoded.datasetStatus === "empty_pending_scholarly_approval" &&
              (decoded.phrases.length > 0 || decoded.quarantined.length > 0 || decoded.includedPhraseCount > 0)
            ) {
              throw new Error(
                "CONTRADICTORY_MUTASHABIHAT_PACK: empty_pending_scholarly_approval mutashabihat pack must contain 0 phrases and 0 quarantined entries.",
              );
            }
            if (decoded.datasetStatus === "approved_complete" && decoded.quarantined.length > 0) {
              throw new Error(
                "INELIGIBLE_MUTASHABIHAT_PACK: Public mutashabihat pack must contain 0 quarantined entries.",
              );
            }
          }
          if (pack.id === manifest.attributionPackId) {
            sourceAttributionPack = decoded;
          }
          if (pack.id === "radio-catalog") {
            radioCatalogPack = decoded;
          }
        }
      }

      relPaths.add(art.path);
    }
    verifiedPackIds.push(pack.id);
  }

  // 4. Enforce complete source-attribution closure & rights evidence in production mode
  assertSourceAttributionClosure(sourceAttributionPack, referencedAttributionIds, {
    clientMode: mode,
    syntheticPackagingTest,
  });

  if (includeVerifiedSidecars) {
    for (const sc of sidecarPaths) relPaths.add(sc);
  }

  // 5. Optional exact directory inventory enforcement (no unlisted/stale files inside staged content-v2/)
  if (verifyExactDirectoryInventory) {
    const allowed = new Set([...relPaths, ...sidecarPaths, ...extraAllowedRelPaths]);
    const onDisk = collectRelativeFilesRecursive(repoRoot);
    const unexpected = onDisk.filter((rel) => !allowed.has(rel));
    if (unexpected.length > 0) {
      throw new Error(
        `UNEXPECTED_UNLISTED_FILE: Content directory contains ${unexpected.length} unlisted file(s) (first: '${unexpected[0]}').`,
      );
    }
  }

  return {
    entryType: "manifest",
    clientMode: mode,
    manifest,
    manifestRelPath,
    manifestSigRel,
    manifestSha256: actualManifestSha,
    verifiedManifestKeyIds: sigResult.verifiedKeyIds,
    verifiedPackIds,
    radioCatalogPack,
    relPaths: [...relPaths].sort(),
    verifiedSidecarPaths: [...sidecarPaths].sort(),
  };
}

/**
 * Cryptographically verify a channel pointer (`channels/<name>.json`), its detached Ed25519
 * signature, its pinned target release manifest, and every pack/artifact.
 */
export async function verifyChannelBundle(
  contentRepoDir,
  channelRelPath,
  {
    clientMode = "production",
    overrideTrustRoots = undefined,
    syntheticPackagingTest = false,
    verifyExactDirectoryInventory = false,
    includeVerifiedSidecars = false,
  } = {},
) {
  const mode = normalizeClientMode(clientMode);
  const repoRoot = path.resolve(contentRepoDir);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    throw new Error(`MISSING_REPO_DIR: Content directory does not exist: '${repoRoot}'.`);
  }
  const match = CHANNEL_ENTRY_RE.exec(String(channelRelPath || ""));
  if (!match || String(channelRelPath).endsWith(".sig.json") || !isSafeMetadataPath(channelRelPath)) {
    throw new Error(`UNSAFE_ENTRY_PATH: Invalid channel pointer path '${String(channelRelPath)}'.`);
  }
  const channelNameFromPath = match[1];

  const { expectedDomain, trustRoots } = resolveTrustRootsForBundle(mode, {
    overrideTrustRoots,
    syntheticPackagingTest,
  });

  const channelAbs = resolveSafeRepoFile(repoRoot, channelRelPath, "channel pointer");
  const channelSigRel = deriveDetachedSignaturePath(channelRelPath);
  const channelSigAbs = resolveSafeRepoFile(repoRoot, channelSigRel, "channel signature");

  const { bytes: channelBytes, parsed: rawChannel } = readJsonBytesAndParse(channelAbs, "channel pointer");
  const { parsed: channelSig } = readJsonBytesAndParse(channelSigAbs, "channel signature");

  const chanSigResult = await verifyDetachedSignature(channelBytes, channelSig, {
    expectedArtifactType: "channel",
    expectedTrustDomain: expectedDomain,
    expectedSubject: channelRelPath,
    trustRoots,
    channelSequence: typeof rawChannel?.channelSequence === "number" ? rawChannel.channelSequence : undefined,
  });

  const channel = validateChannelPointer(rawChannel, {
    clientMode: mode,
    expectedChannel: channelNameFromPath,
  });

  const verifiedManifest = await verifyDirectManifestBundle(repoRoot, channel.manifestPath, {
    clientMode: mode,
    expectedReleaseId: channel.activeReleaseId,
    expectedManifestSha256: channel.manifestSha256,
    channelSequence: channel.channelSequence,
    overrideTrustRoots,
    syntheticPackagingTest,
    verifyExactDirectoryInventory,
    includeVerifiedSidecars,
    extraAllowedRelPaths: [channelRelPath, channelSigRel],
  });

  if (
    channel.publicationMode !== verifiedManifest.manifest.publicationMode ||
    channel.trustDomain !== verifiedManifest.manifest.trustDomain
  ) {
    throw new Error(
      `CHANNEL_MANIFEST_MISMATCH: Channel (${channel.trustDomain}/${channel.publicationMode}) != manifest (${verifiedManifest.manifest.trustDomain}/${verifiedManifest.manifest.publicationMode}).`,
    );
  }

  const relPaths = [...new Set([channelRelPath, channelSigRel, ...verifiedManifest.relPaths])].sort();
  return {
    ...verifiedManifest,
    entryType: "channel",
    channel,
    channelRelPath,
    channelSigRel,
    verifiedChannelKeyIds: chanSigResult.verifiedKeyIds,
    relPaths,
  };
}

/**
 * Unified dispatcher accepting either `channels/<name>.json` or direct `releases/<id>/manifest.json`.
 */
export async function verifyV2BundleForPackaging(contentRepoDir, entryRelPath, options = {}) {
  const rel = String(entryRelPath || "");
  if (CHANNEL_ENTRY_RE.test(rel) && !rel.endsWith(".sig.json")) {
    return verifyChannelBundle(contentRepoDir, rel, options);
  }
  if (DIRECT_MANIFEST_ENTRY_RE.test(rel)) {
    return verifyDirectManifestBundle(contentRepoDir, rel, options);
  }
  throw new Error(
    `UNSAFE_ENTRY_PATH: Entry path must match 'channels/<name>.json' or 'releases/<id>/manifest.json', got '${rel}'.`,
  );
}

/**
 * Verify an already-staged `content-v2/` directory with strict recursive unlisted-file rejection.
 */
export async function verifyStagedContentDirectory(
  stagedContentV2Dir,
  {
    clientMode = "production",
    entryRelPath = undefined,
    overrideTrustRoots = undefined,
    syntheticPackagingTest = false,
  } = {},
) {
  const dir = path.resolve(stagedContentV2Dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`MISSING_STAGED_DIR: Staged content directory not found: '${dir}'.`);
  }
  let resolvedEntry = entryRelPath;
  if (!resolvedEntry) {
    const channelsDir = path.join(dir, "channels");
    if (fs.existsSync(channelsDir) && fs.statSync(channelsDir).isDirectory()) {
      const chanFiles = fs
        .readdirSync(channelsDir)
        .filter((f) => f.endsWith(".json") && !f.endsWith(".sig.json"))
        .sort();
      if (chanFiles.length !== 1) {
        throw new Error(
          `AMBIGUOUS_CHANNEL_INVENTORY: Expected exactly 1 channel pointer in staged content-v2/channels/, found ${chanFiles.length}.`,
        );
      }
      resolvedEntry = `channels/${chanFiles[0]}`;
    } else {
      const relDir = path.join(dir, "releases");
      if (!fs.existsSync(relDir) || !fs.statSync(relDir).isDirectory()) {
        throw new Error("MISSING_ENTRY_POINT: Staged content-v2/ has neither channels/ nor releases/.");
      }
      const releaseDirs = fs
        .readdirSync(relDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
      if (releaseDirs.length !== 1) {
        throw new Error(
          `AMBIGUOUS_RELEASE_INVENTORY: Expected exactly 1 release directory in staged content-v2/releases/, found ${releaseDirs.length}.`,
        );
      }
      resolvedEntry = `releases/${releaseDirs[0]}/manifest.json`;
    }
  }
  return verifyV2BundleForPackaging(dir, resolvedEntry, {
    clientMode,
    overrideTrustRoots,
    syntheticPackagingTest,
    verifyExactDirectoryInventory: true,
    includeVerifiedSidecars: false,
  });
}

// CLI entrypoint for shell build scripts (e.g., Android packaging guard and packaging tests)
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const repoDir = process.argv[2];
  const entryArg = process.argv[3];
  const modeArg = process.argv[4];
  if (!repoDir || !entryArg || !modeArg) {
    console.error(
      "Usage: verify-v2-bundle.mjs <contentRepoDir> <channels/*.json|releases/*/manifest.json|--staged-dir> <production|private_development>",
    );
    process.exit(1);
  }
  const mode = normalizeClientMode(modeArg);
  const syntheticPackagingTest = process.env.FATHAKER_SYNTHETIC_PACKAGING_TEST === "1";
  const overrideTrustRoots =
    syntheticPackagingTest && process.env.FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON
      ? JSON.parse(process.env.FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON)
      : undefined;

  const result =
    entryArg === "--staged-dir"
      ? await verifyStagedContentDirectory(repoDir, {
          clientMode: mode,
          overrideTrustRoots,
          syntheticPackagingTest,
        })
      : await verifyV2BundleForPackaging(repoDir, entryArg, {
          clientMode: mode,
          overrideTrustRoots,
          syntheticPackagingTest,
        });

  console.log(
    JSON.stringify({
      status: "PASS",
      entryType: result.entryType,
      releaseId: result.manifest.releaseId,
      clientMode: mode,
      publicationMode: result.manifest.publicationMode,
      verifiedPacks: result.verifiedPackIds.length,
      fileCount: result.relPaths.length,
      verifiedManifestKeyIds: result.verifiedManifestKeyIds,
    }),
  );
}
