/**
 * Neutral synthetic schema-v2 releases for the packaging and first-install suites.
 *
 * Every release is complete, valid and signed with an ephemeral Ed25519 key, so a test that changes
 * one thing is rejected for that thing. Nothing here contains real Quran resources.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { verifyV2BundleForPackaging } from "../../scripts/verify-v2-bundle.mjs";

export function sha256Hex(buf) {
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

export function canonicalJsonString(value) {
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

export function makeEd25519Key(keyId, trustDomain = "production", status = "active", extra = {}) {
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

/** The rejection code, wherever the module that raised it puts it. */
export function rejectionCode(err) {
  return err?.code ?? /^([A-Z][A-Z0-9_]+): /.exec(err?.message ?? "")?.[1] ?? `NO_CODE(${err?.message})`;
}

/** Assert one exact rejection: its code, and the detail that names the culprit. */
export async function rejects(promise, code, detail, label = code) {
  await assert.rejects(promise, (err) => {
    assert.equal(rejectionCode(err), code, `${label}: ${err?.message}`);
    assert.match(err.message, detail, label);
    return true;
  });
}

/** Verify a synthetic production release the way the builder does. */
export const verifySynthetic = (fx, entry = fx.channelRel, roots = fx.trustRoots) =>
  verifyV2BundleForPackaging(fx.repoDir, entry, {
    clientMode: "production",
    overrideTrustRoots: roots,
    syntheticPackagingTest: true,
  });

export function snapshotTree(dir) {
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

export function buildSyntheticRepo(tmpRoot, {
  releaseId = "syn-2026-r1",
  channelName = "public",
  channelSequence = 1,
  trustDomain = "production",
  publicationMode = "public_eligible",
  manifestMutator = null,
  channelMutator = null,
  attributionMutator = null,
  mutashabihatMutator = null,
  packMutator = null,
  extraOptionalPack = null,
  signingKeys = null,
  manifestSigningKeys = null,
  omitChannelSig = false,
  omitManifestSig = false,
  tamperChannelSig = false,
  tamperManifestSig = false,
  withGzipSidecar = false,
  tamperGzipSidecar = null, // "length" or "hash"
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
  const privateRelease = publicationMode === "private_development";
  const corpus = "SYN-CORPUS";
  const attRef = "synthetic-first-party";
  const mutashabihatRef = "synthetic-mutashabihat";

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
        ayahCount: 2,
        tokenCount: 8,
        semanticWordCount: 6,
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
          versesCount: 2,
          bismillahPre: false,
          headerLigature: null,
        },
      ],
      // Three words and an end marker each: tokens 1..4 and 5..8.
      ayahs: [
        [1, 1, 3, 1, 4, 1, 1, 1, 1, 1, null, ""],
        [1, 2, 3, 5, 8, 1, 1, 1, 1, 1, null, ""],
      ],
      divisions: {
        juz: [[1, null, 1, 2, 2]],
        hizb: [[1, null, 1, 2, 2]],
        rub: [[1, null, 1, 2, 2]],
        manzil: [[1, null, 1, 2, 2]],
        ruku: [[1, null, 1, 2, 2]],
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
      tokenCount: 8,
      tokens: ["كلمة", "أولى", "هنا", "١", "كلمة", "ثانية", "هنا", "٢"],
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
      tokenCount: 8,
      tokens: ["كلمة", "أولى", "هنا", "١", "كلمة", "ثانية", "هنا", "٢"],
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
      coveredTokens: 8,
      basmallahText: "بسم",
      pages: [[1, 1, 8, 1, 1, 1, [[1, 0, 1, 1, 8]]]],
    },
    "quran-search": {
      schema: 2,
      packId: "quran-search",
      corpusCode: corpus,
      defaultAlgorithm: "norm-v1",
      ayahCount: 2,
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
      uthmaniNoTashkeel: ["كلمة أولى هنا", "كلمة ثانية هنا"],
      uthmaniFoldedByAlgorithm: { "norm-v1": ["كلمه اولي هنا", "كلمه ثانيه هنا"] },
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
      relationshipSha256: sha256Hex(Buffer.from("[]", "utf8")),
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
          rightsStatus: "cleared_with_attribution",
          distributionEligible: true,
          isFirstParty: true,
          modificationDisclosure: "None",
        },
        {
          id: mutashabihatRef,
          provider: "Synthetic Test Harness",
          displayName: "Synthetic Mutashabihat Fixture",
          displayNameArabic: "متشابهات اصطناعية",
          resourceKind: "mutashabihat",
          versionLabel: "1.0",
          officialUrl: "https://example.invalid/synthetic-mutashabihat",
          originalAuthors: "Synthetic Fixture Author",
          copyrightNotice: "Synthetic test fixture only",
          requiredAttribution: "Synthetic Mutashabihat Fixture",
          licenseName: "CC0-1.0",
          licenseUrl: "https://example.invalid/cc0",
          rightsStatus: "conditional_no_modify",
          distributionEligible: true,
          isFirstParty: false,
          modificationDisclosure: "None",
        },
      ],
    },
  };

  if (mutashabihatMutator) mutashabihatMutator(jsonPacks.mutashabihat);
  if (attributionMutator) attributionMutator(jsonPacks["source-attribution"]);
  if (packMutator) packMutator(jsonPacks);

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
      attributionRefs: [id === "mutashabihat" ? mutashabihatRef : attRef],
    };
    if (withGzipSidecar && id === "quran-core") {
      const gz = gzipSync(bytes);
      art.compression = { gzip: { bytes: gz.byteLength, sha256: sha256Hex(gz) } };
      if (tamperGzipSidecar === "hash") gz[gz.length - 1] ^= 0xff;
      fs.writeFileSync(path.join(repoDir, rel + ".gz"), tamperGzipSidecar === "length" ? gz.subarray(1) : gz);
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
    // cache-assets packs hold binary files. Pass `payload` to put JSON in one deliberately.
    const optBytes =
      extraOptionalPack.kind === "cache-assets" && !extraOptionalPack.payload
        ? Buffer.from([0x00, 0xff, 0xfe, 0x53, 0x59, 0x4e])
        : Buffer.from(canonicalJsonString(extraOptionalPack.payload ?? { sentinel: true }), "utf8");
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
    distributionEligible: !privateRelease,
    deploymentEligible: !privateRelease,
    containsPrivatePreviewData: false,
    mutashabihatStatus: jsonPacks.mutashabihat.datasetStatus,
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

/**
 * Replace the empty Mutashabihat dataset with two fully approved phrases of two occurrences each:
 * phrase 1 is a single word, phrase 2 two words that end at the last word of the ayah.
 * `change(phrases)` may then break one record. Totals and the digest are recomputed afterwards, so
 * they never cause the rejection themselves.
 */
export function approvedMutashabihat(change = null) {
  return (pack) => {
    // The first token of ayah 1 is 1, and of ayah 2 it is 5.
    const occurrence = (phrase, ayah, from, to) => [
      `syn:${phrase}:${ayah}`, ayah, from, to, (ayah - 1) * 4 + from, (ayah - 1) * 4 + to, "approved", "local_editorial", "exact", ayah === 1,
    ];
    pack.phrases = [[1, 1, 1], [2, 2, 3]].map(([id, from, to]) => ({
      id,
      publicId: `syn:phrase:${id}`,
      srcAyahIdx: 1,
      srcFrom: from,
      srcTo: to,
      srcValid: true,
      srcBlocked: false,
      srcInOccs: true,
      status: "approved",
      approval: "verified_upstream",
      isApproved: true,
      occs: [occurrence(id, 1, from, to), occurrence(id, 2, from, to)],
    }));
    if (change) change(pack.phrases);
    pack.datasetStatus = "approved_complete";
    pack.includedPhraseCount = pack.approvedPhraseCount = pack.phrases.length;
    pack.includedOccurrenceCount = pack.approvedOccurrenceCount = pack.phrases.reduce((n, p) => n + p.occs.length, 0);
    pack.relationshipSha256 = sha256Hex(Buffer.from(canonicalJsonString(pack.phrases), "utf8"));
  };
}
