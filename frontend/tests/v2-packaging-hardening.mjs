#!/usr/bin/env node
/**
 * Phase 6E.0B — H6 Authenticated Production Content Packaging & Atomic Staging Suite.
 *
 * Strictly uses neutral synthetic schema-v2 fixtures + ephemeral Ed25519 keys in an isolated
 * temp directory outside Git. Never copies real restricted Quran resources into public-mode
 * artifacts. Verifies actual files emitted on disk (zero mocks).
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";

import {
  verifyChannelBundle,
  verifyDirectManifestBundle,
  verifyStagedContentDirectory,
  verifyV2BundleForPackaging,
} from "../scripts/verify-v2-bundle.mjs";
import { PRODUCTION_TRUST_ROOTS } from "../src/lib/v2/trustRoots.ts";

const FRONTEND_ROOT = path.resolve(import.meta.dirname, "..");
const VERIFY_SCRIPT = path.join(FRONTEND_ROOT, "scripts/verify-v2-bundle.mjs");
const BUILD_SCRIPT = path.join(FRONTEND_ROOT, "scripts/build-v2-product.mjs");

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function compareCodePoints(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const cpA = a.codePointAt(i);
    const cpB = b.codePointAt(j);
    if (cpA !== cpB) return cpA - cpB;
    i += cpA > 0xffff ? 2 : 1;
    j += cpB > 0xffff ? 2 : 1;
  }
  return i < a.length ? 1 : j < b.length ? -1 : 0;
}

function canonicalJsonString(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalJsonString(v)).join(",") + "]";
  const keys = Object.keys(value).sort(compareCodePoints);
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJsonString(value[k])).join(",") + "}";
}

function computePackSha256(artifacts) {
  const descriptors = artifacts.map((a) => ({
    decodedBytes: a.decodedBytes,
    decodedSha256: a.decodedSha256,
    id: a.id,
    mediaType: a.mediaType,
  }));
  return sha256Hex(Buffer.from(canonicalJsonString(descriptors), "utf8"));
}

function makeEd25519Key(keyId, trustDomain = "production", status = "active", extra = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const rawPub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    keyId,
    privateKey,
    trustRoot: {
      keyId,
      algorithm: "Ed25519",
      trustDomain,
      publicKeyBase64: rawPub.toString("base64"),
      status,
      ...extra,
    },
  };
}

function signEnvelope(payloadBytes, artifactType, subject, keySpecs, trustDomain = "production") {
  const payloadSha256 = sha256Hex(payloadBytes);
  const signatures = keySpecs
    .map(({ keyId, privateKey }) => {
      const header = Buffer.from(
        `fathaker-sig-v1\nalg=Ed25519\ndomain=${trustDomain}\ntype=${artifactType}\nsubject=${subject}\nkeyId=${keyId}\npayloadSha256=${payloadSha256}\n`,
        "utf8",
      );
      const sig = cryptoSign(null, Buffer.concat([header, payloadBytes]), privateKey);
      return {
        algorithm: "Ed25519",
        keyId,
        signatureBase64: sig.toString("base64"),
      };
    })
    .sort((a, b) => compareCodePoints(a.keyId, b.keyId));
  return {
    schema: 2,
    sigContractVersion: "fathaker-sig-v1",
    trustDomain,
    artifactType,
    subject,
    payloadSha256,
    signatures,
  };
}

function snapshotTree(dir) {
  const entries = {};
  const walk = (cur) => {
    for (const e of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, e.name);
      const rel = path.relative(dir, full).replace(/\\/g, "/");
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        entries[rel] = sha256Hex(fs.readFileSync(full));
      }
    }
  };
  walk(dir);
  return entries;
}

function buildSyntheticRepo(tmpRoot, {
  releaseId = "syn-2026-r1",
  channelName = "public",
  channelSequence = 1,
  trustDomain = "production",
  publicationMode = "public_eligible",
  manifestMutator = null,
  channelMutator = null,
  attributionMutator = null,
  mutashabihatMutator = null,
  extraOptionalPack = null,
  signingKeys = null,
  manifestSigningKeys = null,
  omitChannelSig = false,
  omitManifestSig = false,
  tamperChannelSig = false,
  tamperManifestSig = false,
  withGzipSidecar = false,
  tamperGzipSidecar = false,
  writeUnlistedFile = false,
} = {}) {
  const repoDir = path.join(tmpRoot, `repo-${Math.random().toString(36).slice(2, 10)}`);
  fs.mkdirSync(path.join(repoDir, "packs"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "assets"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "channels"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "releases", releaseId), { recursive: true });

  const prodKey = makeEd25519Key("syn-prod-k1", trustDomain);
  const chanSigners = signingKeys ?? [prodKey];
  const manSigners = manifestSigningKeys ?? chanSigners;
  const zeroSha = "0".repeat(64);
  const corpus = "SYN-CORPUS";
  const attRef = "synthetic-first-party";

  const jsonPacks = {
    "quran-core": {
      schema: 2,
      packId: "quran-core",
      corpus: {
        code: corpus,
        nameArabic: "مصدر اصطناعي",
        nameEnglish: "Synthetic Test Corpus",
        countingTradition: "synthetic",
        surahCount: 1,
        ayahCount: 1,
        tokenCount: 2,
        semanticWordCount: 1,
      },
      surahs: [
        {
          n: 1,
          nameArabic: "سورة اختبار",
          nameWithoutTashkeel: "سورة اختبار",
          nameSimple: "Test",
          nameTransliterated: "Test",
          revelationPlace: "makkah",
          revelationOrder: 1,
          versesCount: 1,
          bismillahPre: false,
          headerLigature: null,
        },
      ],
      ayahs: [[1, 1, 1, 1, 2, 1, 1, 1, 1, 1, null, ""]],
      divisions: {
        juz: [[1, null, 1, 1, 1]],
        hizb: [[1, null, 1, 1, 1]],
        rub: [[1, null, 1, 1, 1]],
        manzil: [[1, null, 1, 1, 1]],
        ruku: [[1, null, 1, 1, 1]],
      },
      sajdas: [],
      juzLigatures: {},
    },
    "quran-script-qpc-hafs": {
      schema: 2,
      packId: "quran-script-qpc-hafs",
      corpusCode: corpus,
      scriptCode: "qpc_hafs",
      scriptVersion: "syn-1",
      encodingKind: "unicode",
      unicodePolicy: "byte_faithful",
      tokenJoinSeparator: " ",
      isCanonicalCopyText: true,
      isSearchableText: true,
      contentSha256: zeroSha,
      tokenCount: 2,
      tokens: ["كلمة", "١"],
    },
    "quran-script-digital-khatt-v2": {
      schema: 2,
      packId: "quran-script-digital-khatt-v2",
      corpusCode: corpus,
      scriptCode: "digital_khatt_v2",
      scriptVersion: "syn-1",
      encodingKind: "unicode",
      unicodePolicy: "byte_faithful",
      tokenJoinSeparator: " ",
      isCanonicalCopyText: false,
      isSearchableText: false,
      contentSha256: zeroSha,
      tokenCount: 2,
      tokens: ["كلمة", "١"],
    },
    "mushaf-layout-1421h": {
      schema: 2,
      packId: "mushaf-layout-1421h",
      corpusCode: corpus,
      editionCode: "syn-1421h",
      editionNameArabic: "تخطيط اختبار",
      editionNameEnglish: "Synthetic Layout",
      layoutVersion: "syn-1",
      layoutContentSha256: zeroSha,
      totalPages: 1,
      totalLines: 1,
      coveredTokens: 2,
      basmallahText: "بسم",
      pages: [[1, 1, 2, 1, 1, 1, [[1, 0, 1, 1, 2]]]],
    },
    "quran-search": {
      schema: 2,
      packId: "quran-search",
      corpusCode: corpus,
      defaultAlgorithm: "norm-v1",
      ayahCount: 1,
      profiles: [
        {
          code: "uthmani_folded",
          version: "1",
          algorithmVersion: "norm-v1",
          stability: "recommended_default",
          isDefault: true,
          profileSha256: zeroSha,
          includesLegacyCompat: false,
        },
      ],
      uthmaniNoTashkeel: ["كلمة"],
      uthmaniFoldedByAlgorithm: { "norm-v1": ["كلمه"] },
      legacyCompat: null,
    },
    mutashabihat: {
      schema: 2,
      packId: "mutashabihat",
      corpusCode: corpus,
      visibility: "public_eligible",
      containsPrivatePreviewData: false,
      datasetStatus: "empty_pending_scholarly_approval",
      approvedPhraseCount: 0,
      approvedOccurrenceCount: 0,
      includedPhraseCount: 0,
      includedOccurrenceCount: 0,
      relationshipSha256: zeroSha,
      phrases: [],
      quarantined: [],
    },
    "render-profiles": {
      schema: 2,
      packId: "render-profiles",
      corpusCode: corpus,
      editionCode: "syn-1421h",
      surah1HeaderFallback: "Test",
      approvedSurahHeadingStyle: "madani_cartouche_font",
      excludedAssets: [],
      profiles: [
        {
          code: "syn-printed",
          version: "1",
          displayName: "Synthetic Printed",
          readingMode: "printed_fixed_page",
          renderingEngine: "dk_opentype_jalt_basm",
          algorithmVersion: "1",
          scriptCode: "digital_khatt_v2",
          scriptVersion: "syn-1",
          encodingKind: "unicode",
          layoutVersion: "syn-1",
          fontPackCode: "font-assets",
          fontPackVersion: "1",
          fontAssetId: "syn-font-1",
          isPrivateResearchOnly: false,
          distributionEligible: true,
          profileSha256: zeroSha,
          rendererConfig: {},
        },
      ],
    },
    "radio-catalog": {
      schema: 2,
      packId: "radio-catalog",
      catalogRevision: "syn-radio-1",
      offlineStreamNotice: "Synthetic offline notice",
      stations: [
        {
          id: 1,
          name: "إذاعة اختبار",
          slug: "syn-test-radio",
          image: null,
          rank: 1,
          likesCount: 0,
          viewsCount: 0,
        },
      ],
      categories: [],
      stationCategories: [],
      tags: [],
      stationTags: [],
      navigation: [],
    },
    "source-attribution": {
      schema: 2,
      packId: "source-attribution",
      releaseId,
      titleArabic: "مصادر اختبار",
      titleEnglish: "Synthetic Attribution",
      summaryArabic: "بيانات اختبار اصطناعية فقط",
      resources: [
        {
          id: attRef,
          provider: "Synthetic Test Harness",
          displayName: "Synthetic Test Fixture",
          displayNameArabic: "بيانات اصطناعية",
          resourceKind: "synthetic_fixture",
          versionLabel: "1.0",
          officialUrl: "https://example.invalid/synthetic",
          originalAuthors: "Synthetic Fixture Author",
          copyrightNotice: "Synthetic test fixture only",
          requiredAttribution: "Synthetic Fixture",
          licenseName: "CC0-1.0",
          licenseUrl: "https://example.invalid/cc0",
          rightsStatus: "cleared_synthetic_test",
          distributionEligible: true,
          isFirstParty: true,
          modificationDisclosure: "None",
        },
      ],
    },
  };

  if (mutashabihatMutator) mutashabihatMutator(jsonPacks.mutashabihat);
  if (attributionMutator) attributionMutator(jsonPacks["source-attribution"]);

  const manifestPacks = [];
  for (const [id, obj] of Object.entries(jsonPacks)) {
    const bytes = Buffer.from(canonicalJsonString(obj), "utf8");
    const digest = sha256Hex(bytes);
    const rel = `packs/${id}.${digest.slice(0, 12)}.json`;
    fs.writeFileSync(path.join(repoDir, rel), bytes);
    const art = {
      id,
      path: rel,
      mediaType: "application/json",
      decodedSha256: digest,
      decodedBytes: bytes.byteLength,
      distributionEligible: true,
      attributionRefs: [attRef],
    };
    if (withGzipSidecar && id === "quran-core") {
      const gz = gzipSync(bytes);
      fs.writeFileSync(path.join(repoDir, rel + ".gz"), tamperGzipSidecar ? Buffer.from("corrupt") : gz);
      art.compression = { gzip: { bytes: gz.byteLength, sha256: sha256Hex(gz) } };
    }
    manifestPacks.push({
      id,
      kind: "indexeddb-json",
      required: true,
      tier: "core",
      version: "1.0.0",
      dependsOn: id === "quran-core" ? [] : ["quran-core"],
      packSha256: computePackSha256([art]),
      totalDecodedBytes: art.decodedBytes,
      distributionEligible: true,
      artifacts: [art],
    });
  }

  // Required font-assets cache pack
  const fontBytes = Buffer.from("SYNTHETIC-WOFF2-BYTES", "utf8");
  const fontSha = sha256Hex(fontBytes);
  const fontRel = `assets/syn-font-${fontSha.slice(0, 12)}.woff2`;
  fs.writeFileSync(path.join(repoDir, fontRel), fontBytes);
  const fontArt = {
    id: "syn-font-1",
    path: fontRel,
    mediaType: "font/woff2",
    decodedSha256: fontSha,
    decodedBytes: fontBytes.byteLength,
    distributionEligible: true,
    attributionRefs: [attRef],
  };
  manifestPacks.push({
    id: "font-assets",
    kind: "cache-assets",
    required: true,
    tier: "core",
    version: "1.0.0",
    dependsOn: [],
    packSha256: computePackSha256([fontArt]),
    totalDecodedBytes: fontArt.decodedBytes,
    distributionEligible: true,
    artifacts: [fontArt],
  });

  if (extraOptionalPack) {
    const optBytes = Buffer.from(canonicalJsonString(extraOptionalPack.payload ?? { sentinel: true }), "utf8");
    const optSha = sha256Hex(optBytes);
    const optRel = extraOptionalPack.path ?? `packs/${extraOptionalPack.id}.${optSha.slice(0, 12)}.json`;
    fs.mkdirSync(path.dirname(path.join(repoDir, optRel)), { recursive: true });
    fs.writeFileSync(path.join(repoDir, optRel), optBytes);
    const optArt = {
      id: extraOptionalPack.id,
      path: optRel,
      mediaType: extraOptionalPack.mediaType ?? "application/json",
      decodedSha256: optSha,
      decodedBytes: optBytes.byteLength,
      distributionEligible: extraOptionalPack.artifactEligible ?? extraOptionalPack.distributionEligible ?? false,
      attributionRefs: extraOptionalPack.attributionRefs ?? [attRef],
    };
    manifestPacks.push({
      id: extraOptionalPack.id,
      kind: extraOptionalPack.kind ?? "indexeddb-json",
      required: false,
      tier: "optional",
      version: "1.0.0",
      dependsOn: [],
      packSha256: computePackSha256([optArt]),
      totalDecodedBytes: optArt.decodedBytes,
      distributionEligible: extraOptionalPack.distributionEligible ?? false,
      artifacts: [optArt],
    });
  }

  const manifest = {
    schema: 2,
    releaseId,
    releaseSequence: channelSequence,
    trustDomain,
    corpusCode: corpus,
    editionCode: "syn-1421h",
    layoutVersion: "syn-1",
    compatibility: {
      minAppSchemaVersion: 2,
      maxAppSchemaVersion: 2,
      readerContractVersion: "fathaker-v2.0",
    },
    publicationMode,
    distributionEligible: true,
    deploymentEligible: true,
    containsPrivatePreviewData: false,
    mutashabihatStatus: "empty_pending_scholarly_approval",
    inputManifestSha256: zeroSha,
    trustModel: {
      hashScope: "decoded_uncompressed_bytes",
      hashAlgorithm: "SHA-256",
      authenticityStatus: "ed25519_detached_signed_v1",
      sigContractVersion: "fathaker-sig-v1",
      signatureAlgorithm: "Ed25519",
      signingKeyIds: manSigners.map((k) => k.keyId),
      manifestDeliveryPolicy: "same-origin-signed",
      productionSigningRequirement: "ed25519-required",
    },
    attributionPackId: "source-attribution",
    renderProfileDependencies: [
      {
        profileCode: "syn-printed",
        profileVersion: "1",
        requiredPackIds: ["quran-core", "quran-script-digital-khatt-v2", "mushaf-layout-1421h"],
        requiredFontAssetIds: ["syn-font-1"],
      },
    ],
    packs: manifestPacks,
  };
  if (manifestMutator) manifestMutator(manifest, repoDir);

  const manifestRel = `releases/${releaseId}/manifest.json`;
  const manifestSigRel = `releases/${releaseId}/manifest.sig.json`;
  const manifestBytes = Buffer.from(canonicalJsonString(manifest), "utf8");
  fs.writeFileSync(path.join(repoDir, manifestRel), manifestBytes);
  const manifestSha = sha256Hex(manifestBytes);
  if (!omitManifestSig) {
    const mSig = signEnvelope(manifestBytes, "manifest", manifestRel, manSigners, trustDomain);
    if (tamperManifestSig) {
      const b = Buffer.from(mSig.signatures[0].signatureBase64, "base64");
      b[0] ^= 0xff;
      mSig.signatures[0].signatureBase64 = b.toString("base64");
    }
    fs.writeFileSync(path.join(repoDir, manifestSigRel), Buffer.from(canonicalJsonString(mSig), "utf8"));
  }

  const channelRel = `channels/${channelName}.json`;
  const channelSigRel = `channels/${channelName}.sig.json`;
  const channel = {
    schema: 2,
    channel: channelName,
    trustDomain,
    channelSequence,
    activeReleaseId: releaseId,
    previousReleaseId: null,
    manifestPath: manifestRel,
    manifestSha256: manifestSha,
    manifestSignaturePath: manifestSigRel,
    publicationMode,
  };
  if (channelMutator) channelMutator(channel);

  const channelBytes = Buffer.from(canonicalJsonString(channel), "utf8");
  fs.writeFileSync(path.join(repoDir, channelRel), channelBytes);
  if (!omitChannelSig) {
    const cSig = signEnvelope(channelBytes, "channel", channelRel, chanSigners, trustDomain);
    if (tamperChannelSig) {
      const b = Buffer.from(cSig.signatures[0].signatureBase64, "base64");
      b[0] ^= 0xff;
      cSig.signatures[0].signatureBase64 = b.toString("base64");
    }
    fs.writeFileSync(path.join(repoDir, channelSigRel), Buffer.from(canonicalJsonString(cSig), "utf8"));
  }

  if (writeUnlistedFile) {
    fs.writeFileSync(path.join(repoDir, "packs/unlisted-extra.json"), "{}");
  }

  return {
    repoDir,
    channelRel,
    manifestRel,
    prodKey,
    trustRoots: [prodKey.trustRoot],
  };
}

test("H6: PRODUCTION_TRUST_ROOTS remains strictly empty and CLI fails closed", () => {
  assert.deepEqual(PRODUCTION_TRUST_ROOTS, []);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-h6-empty-"));
  try {
    const fx = buildSyntheticRepo(tmp);
    const res = spawnSync(process.execPath, [VERIFY_SCRIPT, fx.repoDir, fx.channelRel, "production"], {
      encoding: "utf8",
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /EMPTY_TRUST_ROOTS/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("H6: custom production trust roots rejected outside explicit synthetic packaging test mode", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-h6-override-"));
  try {
    const fx = buildSyntheticRepo(tmp);
    await assert.rejects(
      verifyChannelBundle(fx.repoDir, fx.channelRel, {
        clientMode: "production",
        overrideTrustRoots: fx.trustRoots,
        syntheticPackagingTest: false,
      }),
      /UNTRUSTED_OVERRIDE_REJECTED/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("H6: authorized synthetic channel and direct-manifest verification pass cleanly", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-h6-ok-"));
  try {
    const fx = buildSyntheticRepo(tmp, { withGzipSidecar: true });
    const chanRes = await verifyV2BundleForPackaging(fx.repoDir, fx.channelRel, {
      clientMode: "production",
      overrideTrustRoots: fx.trustRoots,
      syntheticPackagingTest: true,
      verifyExactDirectoryInventory: true,
    });
    assert.equal(chanRes.entryType, "channel");
    assert.equal(chanRes.verifiedPackIds.length, 10);
    assert.equal(chanRes.verifiedSidecarPaths.length, 1);

    const dirRes = await verifyDirectManifestBundle(fx.repoDir, fx.manifestRel, {
      clientMode: "production",
      overrideTrustRoots: fx.trustRoots,
      syntheticPackagingTest: true,
    });
    assert.equal(dirRes.entryType, "manifest");
    assert.equal(dirRes.manifest.releaseId, "syn-2026-r1");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("H6: adversarial rejection matrix (signatures, keys, domains, eligibility, rights, sidecars, paths)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-h6-adv-"));
  try {
    const wrongKey = makeEd25519Key("syn-wrong-k1", "production");
    const devKey = makeEd25519Key("syn-dev-k1", "private_development");
    const revokedKey = makeEd25519Key("syn-revoked-k1", "production", "revoked");
    const seqRevokedKey = makeEd25519Key("syn-seqrev-k1", "production", "active", { revokedAtSequence: 2 });

    const cases = [
      ["missing_channel_sig", { omitChannelSig: true }, /MISSING_FILE/],
      ["missing_manifest_sig", { omitManifestSig: true }, /MISSING_FILE/],
      ["tampered_channel_sig", { tamperChannelSig: true }, /INVALID_SIGNATURE/],
      ["tampered_manifest_sig", { tamperManifestSig: true }, /INVALID_SIGNATURE/],
      ["untrusted_signing_key", { signingKeys: [wrongKey] }, /UNKNOWN_KEY/, (fx) => fx.trustRoots],
      ["dev_key_rejected_in_prod", { trustDomain: "private_development", signingKeys: [devKey] }, /EMPTY_TRUST_ROOTS/, () => [devKey.trustRoot]],
      ["revoked_key_rejected", { signingKeys: [revokedKey] }, /REVOKED_KEY/, (fx) => [fx.prodKey.trustRoot, revokedKey.trustRoot]],
      ["revoked_at_sequence_rejected", { channelSequence: 2, signingKeys: [seqRevokedKey] }, /REVOKED_KEY/, (fx) => [fx.prodKey.trustRoot, seqRevokedKey.trustRoot]],
      ["private_dev_manifest_in_prod", { publicationMode: "private_development", trustDomain: "private_development" }, /TRUST_DOMAIN_MISMATCH|PRIVATE_MANIFEST_REJECTED/, () => [makeEd25519Key("syn-prod-other", "production").trustRoot]],
      ["private_pub_mode_with_prod_key", { publicationMode: "private_development", trustDomain: "production" }, /PRIVATE_MANIFEST_REJECTED/],
      ["contradictory_private_preview_flag", { manifestMutator: (m) => { m.containsPrivatePreviewData = true; } }, /PRIVATE_MANIFEST_REJECTED/],
      ["contradictory_distribution_eligible_false", { manifestMutator: (m) => { m.distributionEligible = false; } }, /PRIVATE_MANIFEST_REJECTED/],
      ["contradictory_mutashabihat_status", { manifestMutator: (m) => { m.mutashabihatStatus = "private_preview_unapproved"; } }, /PRIVATE_MANIFEST_REJECTED/],
      ["signing_key_ids_mismatch", { manifestMutator: (m) => { m.trustModel.signingKeyIds = ["different-key-id"]; } }, /SIGNING_KEY_METADATA_MISMATCH/],
      ["ineligible_optional_sentinel_pack", {
        extraOptionalPack: {
          id: "sentinel-optional",
          kind: "cache-assets",
          mediaType: "application/octet-stream",
          path: "assets/sentinel-optional.bin",
          distributionEligible: false,
          artifactEligible: false,
        },
      }, /PRIVATE_MANIFEST_REJECTED|INELIGIBLE_PACK/],
      ["ineligible_optional_artifact_only", {
        extraOptionalPack: {
          id: "sentinel-optional-art",
          kind: "cache-assets",
          mediaType: "application/octet-stream",
          path: "assets/sentinel-optional-art.bin",
          distributionEligible: true,
          artifactEligible: false,
        },
      }, /PRIVATE_MANIFEST_REJECTED|INELIGIBLE_ARTIFACT/],
      ["missing_attribution_ref", {
        extraOptionalPack: {
          id: "sentinel-no-ref",
          kind: "cache-assets",
          mediaType: "application/octet-stream",
          path: "assets/sentinel-no-ref.bin",
          distributionEligible: true,
          artifactEligible: true,
          attributionRefs: ["nonexistent-source-id"],
        },
      }, /MISSING_ATTRIBUTION_REF/],
      ["unresolved_rights_gate", {
        attributionMutator: (a) => { a.resources[0].rightsStatus = "unresolved_gate"; },
      }, /CONTRADICTORY_RIGHTS_METADATA|UNRESOLVED_RIGHTS_GATE/],
      ["non_synthetic_provider_blocked_under_synthetic_guard", {
        attributionMutator: (a) => { a.resources[0].provider = "QUL Tarteel"; a.resources[0].isFirstParty = false; },
      }, /SYNTHETIC_TEST_GUARD/],
      ["tampered_gzip_sidecar", { withGzipSidecar: true, tamperGzipSidecar: true }, /SIDECAR_LENGTH_MISMATCH|SIDECAR_HASH_MISMATCH/],
      ["unlisted_extra_file_in_directory", { writeUnlistedFile: true }, /UNEXPECTED_UNLISTED_FILE/],
      ["channel_manifest_sha_mismatch", { channelMutator: (c) => { c.manifestSha256 = "f".repeat(64); } }, /MANIFEST_SHA_MISMATCH/],
    ];

    for (const [label, opts, pattern, rootsFn] of cases) {
      const fx = buildSyntheticRepo(tmp, opts);
      const roots = rootsFn ? rootsFn(fx) : fx.trustRoots;
      await assert.rejects(
        verifyV2BundleForPackaging(fx.repoDir, fx.channelRel, {
          clientMode: "production",
          overrideTrustRoots: roots,
          syntheticPackagingTest: true,
          verifyExactDirectoryInventory: true,
        }),
        (err) => {
          const hay = `${err?.code || ""} ${err?.message || ""}`;
          assert.match(hay, pattern, `Case '${label}' threw '${hay}', expected ${pattern}`);
          return true;
        },
        `Case '${label}' unexpectedly resolved`,
      );
    }

    // Invalid direct-manifest path mismatch & traversal
    const fxGood = buildSyntheticRepo(tmp);
    await assert.rejects(
      verifyDirectManifestBundle(fxGood.repoDir, fxGood.manifestRel, {
        clientMode: "production",
        expectedReleaseId: "wrong-release-id",
        overrideTrustRoots: fxGood.trustRoots,
        syntheticPackagingTest: true,
      }),
      (err) => /MANIFEST_SUBSTITUTION/.test(`${err?.code || ""} ${err?.message || ""}`),
    );
    await assert.rejects(
      verifyV2BundleForPackaging(fxGood.repoDir, "../releases/syn-2026-r1/manifest.json", {
        clientMode: "production",
        overrideTrustRoots: fxGood.trustRoots,
        syntheticPackagingTest: true,
      }),
      (err) => /UNSAFE_ENTRY_PATH/.test(`${err?.code || ""} ${err?.message || ""}`),
    );
    await assert.rejects(
      verifyStagedContentDirectory(
        (() => {
          const bad = buildSyntheticRepo(tmp, { writeUnlistedFile: true });
          return bad.repoDir;
        })(),
        {
          clientMode: "production",
          overrideTrustRoots: fxGood.trustRoots,
          syntheticPackagingTest: true,
        },
      ),
      (err) => /INVALID_SIGNATURE|UNKNOWN_KEY|UNEXPECTED_UNLISTED_FILE/.test(`${err?.code || ""} ${err?.message || ""}`),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("H6: real build-v2-product.mjs atomic staging, stale cleanup, rollback preservation, and prod leak check", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-h6-build-"));
  try {
    const fxGood = buildSyntheticRepo(tmp, { releaseId: "syn-prod-build-1" });
    const fxBad = buildSyntheticRepo(tmp, {
      releaseId: "syn-prod-build-bad",
      extraOptionalPack: {
        id: "sentinel-optional",
        kind: "cache-assets",
        mediaType: "application/octet-stream",
        path: "assets/sentinel-optional.bin",
        distributionEligible: false,
      },
    });
    const outDir = path.join(tmp, "site_prod");
    const synthEnv = {
      ...process.env,
      FATHAKER_BUNDLE_V2_CONTENT: "1",
      FATHAKER_SYNTHETIC_PACKAGING_TEST: "1",
      FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: JSON.stringify(fxGood.trustRoots),
    };

    // 1. Failing build targeting brand-new outDir emits 0 files and 0 leftover .stage-* dirs
    const failNew = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxBad.repoDir, "", "production", fxBad.channelRel],
      {
        encoding: "utf8",
        env: { ...synthEnv, FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: JSON.stringify(fxBad.trustRoots) },
      },
    );
    assert.notEqual(failNew.status, 0);
    assert.equal(fs.existsSync(outDir), false, "Failed build must not create outDir");
    assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.includes(".stage-")), []);

    // 2. Authorized synthetic production-like build via channel pointer succeeds cleanly
    const okOut = execFileSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxGood.repoDir, "", "production", fxGood.channelRel],
      { encoding: "utf8", env: synthEnv },
    );
    const summary = JSON.parse(okOut.slice(okOut.indexOf("{")));
    assert.equal(summary.status, "PASS");
    assert.equal(summary.bundledContent.releaseId, "syn-prod-build-1");
    assert.equal(fs.existsSync(path.join(outDir, "content-v2", fxGood.channelRel)), true);
    assert.equal(fs.existsSync(path.join(outDir, "sw.js")), true);

    // 3. Inject stale marker file -> valid rebuild removes stale marker atomically
    fs.writeFileSync(path.join(outDir, "stale-old-artifact.txt"), "stale");
    execFileSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxGood.repoDir, "", "production", fxGood.channelRel],
      { encoding: "utf8", env: synthEnv },
    );
    assert.equal(fs.existsSync(path.join(outDir, "stale-old-artifact.txt")), false);

    // 4. Failing replacement build preserves prior valid outDir byte-for-byte
    const beforeSnap = snapshotTree(outDir);
    const failReplace = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, outDir, fxBad.repoDir, "", "production", fxBad.channelRel],
      {
        encoding: "utf8",
        env: { ...synthEnv, FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: JSON.stringify(fxBad.trustRoots) },
      },
    );
    assert.notEqual(failReplace.status, 0);
    const afterSnap = snapshotTree(outDir);
    assert.deepEqual(afterSnap, beforeSnap, "Prior valid build must remain byte-for-byte intact after failed rebuild");

    // 5. Real production fail-closed shell build (no channels/public.json, empty PRODUCTION_TRUST_ROOTS)
    const emptyRepo = path.join(tmp, "empty_repo");
    fs.mkdirSync(emptyRepo, { recursive: true });
    const shellDir = path.join(tmp, "site_prod_shell");
    const shellOut = execFileSync(
      process.execPath,
      [BUILD_SCRIPT, shellDir, emptyRepo, "", "production", "channels/public.json"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FATHAKER_BUNDLE_V2_CONTENT: "0",
          FATHAKER_SYNTHETIC_PACKAGING_TEST: "0",
          FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: "",
          FATHAKER_V2_TRUST_ROOTS_JSON: "",
        },
      },
    );
    const shellSummary = JSON.parse(shellOut.slice(shellOut.indexOf("{")));
    assert.equal(shellSummary.status, "PASS");
    assert.equal(shellSummary.bundledContent, null);
    assert.equal(fs.existsSync(path.join(shellDir, "content-v2")), false);

    // 6. Real production build with bundled content & empty PRODUCTION_TRUST_ROOTS MUST fail closed
    const realProdFail = spawnSync(
      process.execPath,
      [BUILD_SCRIPT, path.join(tmp, "site_real_prod_fail"), fxGood.repoDir, "", "production", fxGood.channelRel],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FATHAKER_BUNDLE_V2_CONTENT: "1",
          FATHAKER_SYNTHETIC_PACKAGING_TEST: "0",
          FATHAKER_SYNTHETIC_TEST_TRUST_ROOTS_JSON: "",
          FATHAKER_V2_TRUST_ROOTS_JSON: "",
        },
      },
    );
    assert.notEqual(realProdFail.status, 0);
    assert.match(realProdFail.stderr + realProdFail.stdout, /EMPTY_TRUST_ROOTS/);
    assert.equal(fs.existsSync(path.join(tmp, "site_real_prod_fail")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
