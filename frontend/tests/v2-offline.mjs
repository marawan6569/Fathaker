/**
 * Schema-V2 Offline Integrity, Manifest Validation, Reconstruction, and Search Unit Tests.
 * Runs in neutral mode with zero private dependencies during standard `npm test`,
 * and automatically executes exhaustive full-corpus (604p / 6,236 ayahs / 83,668 tokens /
 * 296 text oracle + 604 page oracle + 43 historical page scenarios + phrase search)
 * checks when `P5_PUBLISHED_REPO` is set in private QA runs.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";

import {
  computePackSha256,
  decodeAndValidateJsonPack,
  ManifestValidationError,
  IntegrityVerificationError,
  SUPPORTED_READER_CONTRACTS,
  validateManifestForClient,
  validatePackObject,
  verifyDecodedArtifactBytes,
} from "../src/lib/v2/integrity.ts";
import {
  buildPreparedReleaseIndexes,
  DEFAULT_LEASE_TTL_MS,
  PERSONAL_SCHEMA_VERSION,
} from "../src/lib/v2/db.ts";
import {
  buildReaderManifest,
  buildReaderNavigation,
  createOfflineMushafDataProvider,
  extractFontAssetUrlsFromManifest,
  loadPinnedReleaseFromIndexedDB,
  reconstructMutashabihatPhrase,
  reconstructReaderPage,
} from "../src/lib/v2/mushafProvider.ts";
import {
  highlightV2DisplayText,
  normalizeUthmaniFolded,
  normalizeUthmaniNoTashkeel,
  resolveDisplayMatchRanges,
  searchV2Corpus,
  sliceHighlightParts,
  tokenizeSearchUnits,
} from "../src/lib/v2/search.ts";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function buildSyntheticValidManifest(overrides = {}) {
  const mkArt = (id, relPath, mediaType, contentStr, distElig = true) => {
    const buf = Buffer.from(contentStr, "utf8");
    return {
      id,
      path: relPath,
      mediaType,
      decodedSha256: sha256(buf),
      decodedBytes: buf.length,
      distributionEligible: distElig,
      attributionRefs: ["synth-src"],
    };
  };
  const mkPack = async (id, kind, dependsOn, artifacts, distElig = true) => ({
    id,
    kind,
    required: true,
    tier: "core",
    version: "v1",
    dependsOn,
    packSha256: await computePackSha256(artifacts),
    totalDecodedBytes: artifacts.reduce((s, a) => s + a.decodedBytes, 0),
    distributionEligible: distElig,
    artifacts,
  });

  const packs = [
    await mkPack("quran-core", "indexeddb-json", [], [mkArt("payload", "packs/quran-core.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("quran-script-qpc-hafs", "indexeddb-json", ["quran-core"], [mkArt("payload", "packs/quran-script-qpc-hafs.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("quran-script-digital-khatt-v2", "indexeddb-json", ["quran-core"], [mkArt("payload", "packs/quran-script-digital-khatt-v2.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("mushaf-layout-1421h", "indexeddb-json", ["quran-core"], [mkArt("payload", "packs/mushaf-layout-1421h.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("quran-search", "indexeddb-json", ["quran-core", "quran-script-qpc-hafs"], [mkArt("payload", "packs/quran-search.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("mutashabihat", "indexeddb-json", ["quran-core", "quran-script-qpc-hafs"], [mkArt("payload", "packs/mutashabihat.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("render-profiles", "indexeddb-json", ["quran-core", "font-assets"], [mkArt("payload", "packs/render-profiles.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("radio-catalog", "indexeddb-json", [], [mkArt("payload", "packs/radio-catalog.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("source-attribution", "indexeddb-json", [], [mkArt("payload", "packs/source-attribution.0001.json", "application/json; charset=utf-8", "{}")]),
    await mkPack("font-assets", "cache-assets", [], [
      mkArt("digitalKhattV2", "assets/DigitalKhattV2.0001.woff2", "font/woff2", "font1"),
      mkArt("uthmanicHafsV22", "assets/UthmanicHafs_V22.0001.woff2", "font/woff2", "font2"),
      mkArt("surahHeader", "assets/header-surah-name.0001.woff2", "font/woff2", "font3"),
      mkArt("juzHeader", "assets/header-juz.0001.woff2", "font/woff2", "font4"),
    ]),
  ];

  const pubMode = overrides.publicationMode ?? "public_eligible";
  const trustDomain =
    overrides.trustDomain ?? (pubMode === "private_development" ? "private_development" : "production");

  return {
    schema: 2,
    releaseId: "2026-12-10-unit-r1",
    releaseSequence: 1,
    trustDomain,
    corpusCode: "hafs-asim-kufi",
    editionCode: "madani-1421h-15lines",
    layoutVersion: "v1",
    compatibility: {
      minAppSchemaVersion: 2,
      maxAppSchemaVersion: 2,
      readerContractVersion: "fathaker-v2.0",
    },
    publicationMode: pubMode,
    distributionEligible: true,
    deploymentEligible: true,
    containsPrivatePreviewData: false,
    mutashabihatStatus: "empty_pending_scholarly_approval",
    inputManifestSha256: "a".repeat(64),
    trustModel: {
      hashScope: "decoded_uncompressed_bytes",
      hashAlgorithm: "SHA-256",
      authenticityStatus: "ed25519_detached_signed_v1",
      sigContractVersion: "fathaker-sig-v1",
      signatureAlgorithm: "Ed25519",
      signingKeyIds: ["unit-test-k1"],
      manifestDeliveryPolicy: "same-origin",
      productionSigningRequirement: "Ed25519",
    },
    attributionPackId: "source-attribution",
    renderProfileDependencies: [
      {
        profileCode: "madani-1421h-dk-v2",
        profileVersion: "v2",
        requiredPackIds: ["quran-core", "quran-script-digital-khatt-v2", "mushaf-layout-1421h", "font-assets"],
        requiredFontAssetIds: ["digitalKhattV2", "uthmanicHafsV22", "surahHeader", "juzHeader"],
      },
    ],
    packs,
    ...overrides,
  };
}

test("v2 manifest validation enforces schema compatibility, DAG, paths, and strict production isolation", async () => {
  const validPub = await buildSyntheticValidManifest();
  const ok = await validateManifestForClient(validPub, { clientMode: "production" });
  assert.equal(ok.releaseId, "2026-12-10-unit-r1");

  // Production client HARD-REJECTS private_development manifest
  const privManifest = await buildSyntheticValidManifest({
    publicationMode: "private_development",
    distributionEligible: false,
    deploymentEligible: false,
    containsPrivatePreviewData: true,
  });
  await assert.rejects(
    () => validateManifestForClient(privManifest, { clientMode: "production" }),
    (err) => err instanceof ManifestValidationError && err.code === "PRIVATE_MANIFEST_REJECTED",
  );
  // Private dev client accepts it
  const privOk = await validateManifestForClient(privManifest, { clientMode: "private_development" });
  assert.equal(privOk.publicationMode, "private_development");

  // Incompatible app schema version rejected
  const futureSchema = await buildSyntheticValidManifest({
    compatibility: { minAppSchemaVersion: 3, maxAppSchemaVersion: 4, readerContractVersion: "fathaker-v3.0" },
  });
  await assert.rejects(
    () => validateManifestForClient(futureSchema, { clientMode: "production" }),
    (err) => err instanceof ManifestValidationError && err.code === "INCOMPATIBLE_SCHEMA",
  );

  // Unsupported reader contract version rejected even when app schema matches
  const badReaderContract = await buildSyntheticValidManifest({
    compatibility: { minAppSchemaVersion: 2, maxAppSchemaVersion: 2, readerContractVersion: "fathaker-v99.0" },
  });
  await assert.rejects(
    () => validateManifestForClient(badReaderContract, { clientMode: "production" }),
    (err) => err instanceof ManifestValidationError && err.code === "INCOMPATIBLE_SCHEMA",
  );
  assert.equal(SUPPORTED_READER_CONTRACTS.has("fathaker-v2.0"), true);
  assert.equal(PERSONAL_SCHEMA_VERSION >= 1, true);
  assert.equal(DEFAULT_LEASE_TTL_MS >= 1000, true);
  assert.equal(validatePackObject("quran-core", { schema: 2, broken: true }), false);
  assert.equal(validatePackObject("source-attribution", { schema: 1 }), false);

  // Schema-valid single-diacritic Quran text mutation passes AJV alone, so canonical SHA-256 MUST catch it!
  const cleanScript = {
    schema: 2,
    packId: "quran-script-qpc-hafs",
    corpusCode: "qul-hafs-v1",
    scriptCode: "qpc_hafs",
    scriptVersion: "1.0.0",
    encodingKind: "unicode",
    unicodePolicy: "preserve_exact_bytes",
    tokenJoinSeparator: " ",
    isCanonicalCopyText: true,
    isSearchableText: true,
    tokenCount: 1,
    contentSha256: "a".repeat(64),
    tokens: ["بِسۡمِ"],
  };
  const tamperedScript = { ...cleanScript, tokens: ["بَسۡمِ"] }; // schema-valid & identical byte length!
  assert.equal(validatePackObject("quran-script-qpc-hafs", cleanScript), true);
  assert.equal(validatePackObject("quran-script-qpc-hafs", tamperedScript), true);
  const { canonicalJsonString, sha256Hex } = await import("../src/lib/v2/integrity.ts");
  const cleanBytes = new TextEncoder().encode(canonicalJsonString(cleanScript));
  const tamperedBytes = new TextEncoder().encode(canonicalJsonString(tamperedScript));
  assert.equal(cleanBytes.byteLength, tamperedBytes.byteLength);
  assert.notEqual(await sha256Hex(cleanBytes), await sha256Hex(tamperedBytes));

  // Cyclic dependency rejected
  const cyclic = await buildSyntheticValidManifest();
  cyclic.packs.find((p) => p.id === "quran-core").dependsOn = ["quran-script-qpc-hafs"];
  await assert.rejects(
    () => validateManifestForClient(cyclic, { clientMode: "production" }),
    (err) => err instanceof ManifestValidationError && err.code === "INVALID_DEPENDENCY",
  );

  // Excluded QCF_SurahHeader_COLOR path rejected
  const badAsset = await buildSyntheticValidManifest();
  const fp = badAsset.packs.find((p) => p.id === "font-assets");
  fp.artifacts[0].path = "assets/QCF_SurahHeader_COLOR-Regular.woff2";
  fp.packSha256 = await computePackSha256(fp.artifacts);
  await assert.rejects(
    () => validateManifestForClient(badAsset, { clientMode: "production" }),
    (err) => err instanceof ManifestValidationError && err.code === "UNSAFE_PATH",
  );

  // Tampered packSha256 rejected
  const tamperedPackSha = await buildSyntheticValidManifest();
  tamperedPackSha.packs[0].packSha256 = "f".repeat(64);
  await assert.rejects(
    () => validateManifestForClient(tamperedPackSha, { clientMode: "production" }),
    (err) => err instanceof ManifestValidationError && err.code === "PACK_HASH_MISMATCH",
  );
});

test("v2 decoded SHA-256 integrity detects truncation, hash mismatch, and corrupt payloads", async () => {
  const payloadBytes = new TextEncoder().encode('{"schema":2,"packId":"radio-catalog","catalogRevision":"r1","offlineStreamNotice":"n","stations":[],"categories":[],"stationCategories":[],"tags":[],"stationTags":[],"navigation":[]}');
  const art = {
    id: "payload",
    path: "packs/radio-catalog.1234.json",
    mediaType: "application/json; charset=utf-8",
    decodedSha256: sha256(payloadBytes),
    decodedBytes: payloadBytes.byteLength,
    distributionEligible: true,
    attributionRefs: ["fathaker"],
  };

  // Valid bytes pass
  await verifyDecodedArtifactBytes(payloadBytes, art);
  const parsed = decodeAndValidateJsonPack("radio-catalog", payloadBytes);
  assert.equal(parsed.packId, "radio-catalog");

  // Truncated bytes fail
  await assert.rejects(
    () => verifyDecodedArtifactBytes(payloadBytes.subarray(0, payloadBytes.byteLength - 4), art),
    (err) => err instanceof IntegrityVerificationError && err.code === "LENGTH_MISMATCH",
  );

  // Same-length corrupted byte fails SHA-256
  const corrupted = new Uint8Array(payloadBytes);
  corrupted[corrupted.length - 2] = 0x20;
  await assert.rejects(
    () => verifyDecodedArtifactBytes(corrupted, art),
    (err) => err instanceof IntegrityVerificationError && err.code === "HASH_MISMATCH",
  );
});

test("v2 Arabic normalization matches norm-v1 (preserves standalone hamza) vs norm-v2 (strips standalone hamza)", () => {
  // NFD hamza composition + combining marks + CGJ + tatweel + Alef Wasla
  const dkSample = "بِسْمِ ٱللَّهِ\u034f ٱلرَّحْمَـٰنِ ا\u0654لسَّمَآءِ";
  const plain = normalizeUthmaniNoTashkeel(dkSample);
  assert.equal(plain.includes("\u034f"), false);
  assert.equal(plain.includes("\u0640"), false);

  const v1 = normalizeUthmaniFolded("ٱلسَّمَآءِ", "norm-v1");
  const v2 = normalizeUthmaniFolded("ٱلسَّمَآءِ", "norm-v2");
  assert.equal(v1, "السماء");
  assert.equal(v2, "السما");
});

test("v2 offline provider & search reconstruct exact canonical identities, pages, and Mutashabihat", async () => {
  const core = {
    schema: 2,
    packId: "quran-core",
    corpus: {
      code: "hafs-asim-kufi",
      nameArabic: "حفص",
      nameEnglish: "Hafs",
      countingTradition: "kufi",
      surahCount: 1,
      ayahCount: 2,
      tokenCount: 6,
      semanticWordCount: 4,
    },
    surahs: [
      {
        n: 1,
        nameArabic: "الفاتحة",
        nameWithoutTashkeel: "الفاتحة",
        nameSimple: "Al-Fatihah",
        nameTransliterated: "Al-Fatihah",
        revelationPlace: "makkah",
        revelationOrder: 1,
        versesCount: 2,
        bismillahPre: false,
        headerLigature: null,
      },
    ],
    ayahs: [
      [1, 1, 2, 1, 3, 1, 1, 1, 1, 1, null, ""],
      [1, 2, 2, 4, 6, 1, 1, 1, 1, 1, 1, "recommended"],
    ],
    divisions: {
      juz: [[1, null, 1, 2, 2]],
      hizb: [[1, null, 1, 2, 2]],
      rub: [[1, null, 1, 2, 2]],
      manzil: [[1, null, 1, 2, 2]],
      ruku: [[1, 1, 1, 2, 2]],
    },
    sajdas: [[1, 2, "recommended"]],
    juzLigatures: { "1": "juz001" },
  };
  const hafs = {
    schema: 2,
    packId: "quran-script-qpc-hafs",
    corpusCode: "hafs-asim-kufi",
    scriptCode: "qpc_hafs",
    scriptVersion: "v1",
    encodingKind: "unicode",
    unicodePolicy: "preserve_raw",
    tokenJoinSeparator: " ",
    isCanonicalCopyText: true,
    isSearchableText: true,
    contentSha256: "b".repeat(64),
    tokenCount: 6,
    tokens: ["بِسْمِ", "ٱللَّهِ", "١", "ٱلْحَمْدُ", "لِلَّهِ", "٢"],
  };
  const dk = {
    ...hafs,
    packId: "quran-script-digital-khatt-v2",
    scriptCode: "digital_khatt_v2",
    unicodePolicy: "preserve_raw_dk_nfd",
    isCanonicalCopyText: false,
    isSearchableText: false,
    tokens: ["بِسْمِ", "ٱللَّهِ\u034f", "۝١", "ٱلْحَمْدُ", "لِلَّهِ ا\u0654", "۝٢"],
  };
  const layout = {
    schema: 2,
    packId: "mushaf-layout-1421h",
    corpusCode: "hafs-asim-kufi",
    editionCode: "madani-1421h-15lines",
    editionNameArabic: "مصحف المدينة ١٤٢١هـ",
    editionNameEnglish: "Madani 1421H",
    layoutVersion: "v1",
    layoutContentSha256: "c".repeat(64),
    totalPages: 1,
    totalLines: 3,
    coveredTokens: 6,
    basmallahText: "بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ",
    pages: [[1, 1, 6, 1, 1, 1, [[1, 1, 1, 1], [2, 0, 1, 1, 3], [3, 0, 0, 4, 6]]]],
  };
  const mutashabihat = {
    schema: 2,
    packId: "mutashabihat",
    corpusCode: "hafs-asim-kufi",
    visibility: "public_eligible",
    containsPrivatePreviewData: false,
    datasetStatus: "approved_complete",
    approvedPhraseCount: 1,
    approvedOccurrenceCount: 2,
    includedPhraseCount: 1,
    includedOccurrenceCount: 2,
    relationshipSha256: "d".repeat(64),
    phrases: [
      {
        id: 50,
        publicId: "p50",
        srcAyahIdx: 1,
        srcFrom: 1,
        srcTo: 2,
        srcValid: true,
        srcBlocked: false,
        srcInOccs: true,
        status: "approved",
        approval: "local_editorial",
        isApproved: true,
        occs: [
          ["occ-1", 1, 1, 2, 1, 2, "approved", "local_editorial", "exact_uthmani", true],
          ["occ-2", 2, 1, 2, 4, 5, "approved", "local_editorial", "exact_uthmani", false],
        ],
      },
    ],
    quarantined: [],
  };
  const searchPack = {
    schema: 2,
    packId: "quran-search",
    corpusCode: "hafs-asim-kufi",
    defaultAlgorithm: "norm-v1",
    ayahCount: 2,
    profiles: [
      {
        code: "default-quran-search",
        version: "norm-v1",
        algorithmVersion: "norm-v1",
        stability: "recommended_default",
        isDefault: true,
        profileSha256: "e".repeat(64),
        includesLegacyCompat: true,
      },
    ],
    uthmaniNoTashkeel: ["بسم ٱلله", "ٱلحمد لله"],
    uthmaniFoldedByAlgorithm: { "norm-v1": ["بسم الله", "الحمد لله"] },
    legacyCompat: { display: ["بِسْمِ اللَّهِ", "الْحَمْدُ لِلَّهِ"], plain: ["بسم الله", "الحمد لله"] },
  };
  const manifest = await buildSyntheticValidManifest();
  const indexes = buildPreparedReleaseIndexes(manifest.releaseId, core, layout, mutashabihat);
  const loaded = {
    releaseId: manifest.releaseId,
    manifest,
    core,
    hafs,
    dk,
    layout,
    mutashabihat,
    renderProfiles: {
      schema: 2,
      packId: "render-profiles",
      corpusCode: "hafs-asim-kufi",
      editionCode: "madani-1421h-15lines",
      surah1HeaderFallback: "styled_unicode_banner",
      approvedSurahHeadingStyle: "madani_cartouche_font",
      excludedAssets: ["QCF_SurahHeader_COLOR-Regular"],
      profiles: [],
    },
    radioCatalog: null,
    attribution: {
      schema: 2,
      packId: "source-attribution",
      releaseId: manifest.releaseId,
      titleArabic: "المصادر",
      titleEnglish: "Sources",
      summaryArabic: "ملخص",
      resources: [],
    },
    indexes,
    fontUrls: extractFontAssetUrlsFromManifest(manifest, "/content-v2"),
  };

  const provider = createOfflineMushafDataProvider({ preloaded: loaded });
  assert.equal(provider.kind, "offline-indexeddb");
  const page1 = await provider.getPage(1);
  assert.equal(page1.lines.length, 3);
  assert.equal(page1.lines[1].t, "ayah");
  assert.equal(page1.lines[1].tokens[1].d, "ٱللَّهِ\u034f");
  assert.equal(page1.lines[2].tokens[1].d, "لِلَّهِ ا\u0654");
  assert.equal(page1.lines[2].tokens[2].k, "e");
  assert.equal(page1.mutashabihat["1:1"].length, 1);

  const phDetail = await provider.getMutashabihatPhrase(50);
  assert.equal(phDetail.occurrences.length, 2);
  assert.equal(phDetail.sourceText, "بِسْمِ ٱللَّهِ");
  assert.equal(phDetail.occurrences[1].matchText, "ٱلْحَمْدُ لِلَّهِ");

  // Search tests (contains, prefix, suffix, exact, cross-ayah rejection, offset pagination, highlighting)
  const ds = { releaseId: manifest.releaseId, core, hafs, search: searchPack, mutashabihat, indexes };
  const resText = searchV2Corpus(ds, { text: "الحمد" });
  assert.deepEqual(resText.allNumberInCorpus, [2]);
  assert.equal(resText.matchMode, "contains");
  assert.equal(resText.algorithmVersion, "norm-v1");

  // Prefix (starts with complete ayah) vs mid-ayah word
  const resPrefixMatch = searchV2Corpus(ds, { text: "بسم", matchMode: "prefix" });
  assert.deepEqual(resPrefixMatch.allNumberInCorpus, [1]);
  const resPrefixNonStart = searchV2Corpus(ds, { text: "الله", matchMode: "prefix" });
  assert.deepEqual(resPrefixNonStart.allNumberInCorpus, []);

  // Suffix (ends with complete ayah) vs start-of-ayah word
  const resSuffixMatch = searchV2Corpus(ds, { text: "الحمد لله", matchMode: "suffix" });
  assert.deepEqual(resSuffixMatch.allNumberInCorpus, [2]);
  const resSuffixAllah = searchV2Corpus(ds, { text: "الله", matchMode: "suffix" });
  assert.deepEqual(resSuffixAllah.allNumberInCorpus, [1]);
  const resSuffixNonEnd = searchV2Corpus(ds, { text: "الحمد", matchMode: "suffix" });
  assert.deepEqual(resSuffixNonEnd.allNumberInCorpus, []);

  // Exact (whole-ayah) matching
  const resExactHit = searchV2Corpus(ds, { text: "بسم الله", matchMode: "exact" });
  assert.deepEqual(resExactHit.allNumberInCorpus, [1]);
  const resExactPartial = searchV2Corpus(ds, { text: "بسم", matchMode: "exact" });
  assert.deepEqual(resExactPartial.allNumberInCorpus, []);

  // No cross-ayah matching (last word of ayah 1 + first word of ayah 2)
  const resCrossAyah = searchV2Corpus(ds, { text: "الله الحمد", matchMode: "contains" });
  assert.deepEqual(resCrossAyah.allNumberInCorpus, []);

  // Pagination offset + limit
  const resPageAll = searchV2Corpus(ds, { page1421h: 1, offset: 0, limit: 1 });
  assert.equal(resPageAll.total, 2);
  assert.equal(resPageAll.hits.length, 1);
  assert.equal(resPageAll.hits[0].verseKey, "1:1");
  const resPageNext = searchV2Corpus(ds, { page1421h: 1, offset: 1, limit: 1 });
  assert.equal(resPageNext.total, 2);
  assert.equal(resPageNext.hits.length, 1);
  assert.equal(resPageNext.hits[0].verseKey, "1:2");

  // Highlighting preserves canonical displayText byte-for-byte across all match modes
  const sampleDisplay = resPageAll.hits[0].displayText; // "بِسْمِ ٱللَّهِ"
  for (const [q, mode, expectedMarked] of [
    ["بسم", "prefix", "بِسْمِ"],
    ["الله", "suffix", "ٱللَّهِ"],
    ["بسم الله", "exact", "بِسْمِ ٱللَّهِ"],
    ["بِسْمِ", "contains", "بِسْمِ"],
  ]) {
    const parts = highlightV2DisplayText(sampleDisplay, q, { matchMode: mode });
    assert.equal(parts.map((p) => p.text).join(""), sampleDisplay, `Byte-faithful displayText broken for ${mode}`);
    const marked = parts.filter((p) => p.kind).map((p) => p.text).join(" ");
    assert.equal(marked, expectedMarked, `Unexpected highlight for mode=${mode}, q=${q}`);
  }

  // Synchronous cached provider methods eliminate route-transition flashes once loaded
  assert.equal(provider.getCachedManifest()?.corpusCode, manifest.corpusCode);
  assert.equal(provider.getCachedNavigation()?.totalPages, 1);
  assert.equal(provider.getCachedPage(1)?.page, 1);

  const resPage = searchV2Corpus(ds, { page1421h: 1 });
  assert.deepEqual(resPage.allNumberInCorpus, [1, 2]);
  assert.deepEqual(resPage.hits[0].matchRanges, []);
  assert.equal(resPage.hits[0].matchRangeMapping, "none");
  const resPhrase = searchV2Corpus(ds, { phraseId: 50 });
  assert.deepEqual(resPhrase.allNumberInCorpus, [1, 2]);
});

test("v2 diacritic-aware partial search, Quranic orthography, and exact substring range mapping", () => {
  const assertNoDetachedMarks = (text, ranges, label) => {
    for (const [s, e] of ranges) {
      assert.ok(s >= 0 && e > s && e <= text.length, `${label}: invalid range [${s},${e}]`);
      assert.equal(/^\p{Mn}/u.test(text.slice(s)), false, `${label}: range starts on combining mark`);
      assert.equal(/^\p{Mn}/u.test(text.slice(e)), false, `${label}: range splits trailing combining mark`);
    }
    const parts = sliceHighlightParts(text, ranges);
    assert.equal(parts.map((p) => p.text).join(""), text, `${label}: byte-faithful display broken`);
  };

  // 1. Exact Bismillah substring highlighting specification (1:1 canonical qpc_hafs)
  const bismillah = "بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ";
  const expectExact = (text, query, expectedSubstrings, opts = {}) => {
    const { ranges, mapping } = resolveDisplayMatchRanges(text, query, opts);
    assert.equal(mapping, expectedSubstrings.length > 0 ? "exact" : "unmapped", `mapping for q="${query}"`);
    assertNoDetachedMarks(text, ranges, `q="${query}"`);
    const got = ranges.map(([s, e]) => text.slice(s, e));
    assert.deepEqual(got, expectedSubstrings, `Exact substrings mismatch for q="${query}" on "${text}"`);
  };

  expectExact(bismillah, "ب", ["بِ"]);
  expectExact(bismillah, "بِ", ["بِ"]);
  expectExact(bismillah, "بِس", ["بِسۡ"]);
  expectExact(bismillah, "سْ", ["سۡ"]);
  expectExact(bismillah, "بسم", ["بِسۡمِ"]);
  expectExact(bismillah, "بِسْمِ", ["بِسۡمِ"]);
  expectExact(bismillah, "بَ", []);
  expectExact(bismillah, "بُ", []);
  expectExact(bismillah, "بْ", []);
  // Repeated occurrences within one ayah (all 4 lam occurrences & all 3 meem occurrences)
  expectExact(bismillah, "ل", ["ل", "لَّ", "ل", "ل"]);
  expectExact(bismillah, "م", ["مِ", "مَٰ", "مِ"]);
  expectExact(bismillah, "مِ", ["مِ", "مِ"]); // excludes مَٰ
  expectExact(bismillah, "مَ", ["مَٰ"]); // excludes مِ
  expectExact(bismillah, "مٰ", ["مَٰ"]); // explicit dagger alif
  // Prefix / suffix / exact boundaries on Bismillah
  expectExact(bismillah, "بِ", ["بِ"], { matchMode: "prefix" });
  expectExact(bismillah, "مِ", ["مِ"], { matchMode: "suffix" });
  {
    const { ranges } = resolveDisplayMatchRanges(bismillah, "مِ", { matchMode: "suffix" });
    assert.equal(ranges[0][1], bismillah.length, "Suffix range must end at end of ayah, not earlier مِ");
  }
  expectExact(bismillah, "بِسۡمِ", [], { matchMode: "suffix" });
  expectExact(bismillah, "بِسْمِ اللهِ الرَّحْمَنِ الرَّحِيمِ", [bismillah], { matchMode: "exact" });

  // 2. Partial vocalization, partial words, explicit shadda, and combining-mark order independence
  const fatiha2 = "ٱلۡحَمۡدُ لِلَّهِ رَبِّ ٱلۡعَٰلَمِينَ";
  expectExact(fatiha2, "الحمد", ["ٱلۡحَمۡدُ"]);
  expectExact(fatiha2, "الحمدُ", ["ٱلۡحَمۡدُ"]);
  expectExact(fatiha2, "الحمدِ", []);
  expectExact(fatiha2, "الحمدَ", []);
  expectExact(fatiha2, "حَمْ", ["حَمۡ"]); // partial word inside ٱلۡحَمۡدُ
  expectExact(fatiha2, "حَمِ", []);
  expectExact(fatiha2, "رَبّ", ["رَبِّ"]); // shadda without vowel matches shadda+kasra
  expectExact(fatiha2, "رَب\u0651\u0650", ["رَبِّ"]); // shadda then kasra
  expectExact(fatiha2, "رَب\u0650\u0651", ["رَبِّ"]); // kasra then shadda (reversed combining order!)
  expectExact(fatiha2, "رَبَّ", []); // fatha does not match kasra
  expectExact(fatiha2, "رَبِ", ["رَبِّ"]); // unspecified shadda remains unconstrained

  // 3. Tanween equivalences (izhar, KFGQPC open, Unicode open, and Iqlab)
  expectExact("رَغَدًا", "رغدًا", ["رَغَدًا"]);
  expectExact("هُدٗى", "هدًى", ["هُدٗى"]);
  expectExact("أَبَدَۢا", "أبدًا", ["أَبَدَۢا"]);
  expectExact("أَبَدَۢا", "أبدَ", []); // Iqlab fathatan must not falsely match plain fatha
  expectExact("سَوَآءٌ", "سواءٌ", ["سَوَآءٌ"]);
  expectExact("غِشَٰوَةٞۖ", "غشوةٌ", ["غِشَٰوَةٞۖ"]);
  expectExact("عَذَابٌ أَلِيمُۢ بِمَا", "أليمٌ", ["أَلِيمُۢ"]);
  expectExact("عَذَابٌ أَلِيمُۢ بِمَا", "أليمُ", []); // Iqlab dammatan must not falsely match plain damma
  expectExact("شَيۡءٍ", "شيءٍ", ["شَيۡءٍ"]);
  expectExact("ظُلُمَٰتٖ", "ظلمتٍ", ["ظُلُمَٰتٖ"]);
  expectExact("كَافِرِۭ", "كافرٍ", ["كَافِرِۭ"]);
  expectExact("كَافِرِۭ", "كافرِ", []); // Iqlab kasratan must not falsely match plain kasra

  // 4. Quranic annotations, CGJ, tatweel carriers, kashida, and Rub el Hizb
  expectExact("لَا رَيۡبَۛ فِيهِۛ", "رَيْبَ", ["رَيۡبَۛ"]); // combining waqf stays attached
  expectExact("بِسۡمِ ٱللَّهِ\u034f", "اللهِ", ["ٱللَّهِ\u034f"]); // CGJ stays attached
  expectExact("بِـَٔايَٰتِنَآ", "بِ", ["بِ"]); // carrier ـَٔ does not attach to بِ
  expectExact("بِـَٔايَٰتِنَآ", "بَ", []); // fatha on ـَٔ must NOT leak onto بِ
  expectExact("كـَلَّاۚ", "كَ", ["كـَ"]); // visual kashida vowel attaches to ك
  expectExact("۞ وَقَالَ ٱرۡكَبُواْ", "وقال", ["وَقَالَ"], { matchMode: "prefix" }); // leading Rub el Hizb skipped

  // 5. Verified token + character orthographic alignment (Imla'i -> Canonical Uthmani) & refusal to fabricate
  const salatAyah = "وَيُقِيمُونَ ٱلصَّلَوٰةَ وَمِمَّا";
  const salatLegacyDisp = "وَيُقِيمُونَ الصَّلَاةَ وَمِمَّا";
  const salatWhole = resolveDisplayMatchRanges(salatAyah, "الصلاة", {
    profileMode: "uthmani_folded",
    algorithmVersion: "norm-v1",
    legacyDisplayText: salatLegacyDisp,
  });
  assert.equal(salatWhole.mapping, "token_orthographic");
  assert.deepEqual(salatWhole.ranges.map(([s, e]) => salatAyah.slice(s, e)), ["ٱلصَّلَوٰةَ"]);

  // Partial-word verified Quranic orthographic alignment (وٰ <-> ا): "صلا" -> "صَّلَوٰ", "صلاة" -> "صَّلَوٰةَ"
  const salatPartial = resolveDisplayMatchRanges(salatAyah, "صلا", {
    profileMode: "uthmani_folded",
    algorithmVersion: "norm-v1",
    legacyDisplayText: salatLegacyDisp,
  });
  assert.equal(salatPartial.mapping, "char_orthographic");
  assert.deepEqual(salatPartial.ranges.map(([s, e]) => salatAyah.slice(s, e)), ["صَّلَوٰ"]);
  const salatStem = resolveDisplayMatchRanges(salatAyah, "صلاة", {
    profileMode: "uthmani_folded",
    algorithmVersion: "norm-v1",
    legacyDisplayText: salatLegacyDisp,
  });
  assert.equal(salatStem.mapping, "char_orthographic");
  assert.deepEqual(salatStem.ranges.map(([s, e]) => salatAyah.slice(s, e)), ["صَّلَوٰةَ"]);

  // Explicit partial-diacritic constraint preserved across Imla'i orthographic projection
  const salatKasraMismatch = resolveDisplayMatchRanges(salatAyah, "الصَّلَاةِ", {
    profileMode: "uthmani_folded",
    algorithmVersion: "norm-v1",
    legacyDisplayText: salatLegacyDisp,
  });
  assert.deepEqual(salatKasraMismatch.ranges, []);

  // Split-token vocative alignment (يَا أَيُّهَا <-> يَٰٓأَيُّهَا) & dagger-alif partial alignment (كتاب <-> كِتَٰبُ)
  const yaAyah = "يَٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُواْ";
  const yaImlaei = "يَا أَيُّهَا الَّذِينَ آمَنُوا";
  const yaRes = resolveDisplayMatchRanges(yaAyah, "يا أيها الذين آمنوا", {
    legacyDisplayText: yaImlaei,
  });
  assert.equal(yaRes.mapping, "token_orthographic");
  assert.deepEqual(yaRes.ranges.map(([s, e]) => yaAyah.slice(s, e)), [yaAyah]);
  const kitabRes = resolveDisplayMatchRanges("ذَٰلِكَ ٱلۡكِتَٰبُ", "كتاب", {
    legacyDisplayText: "ذَٰلِكَ الْكِتَابُ",
  });
  assert.equal(kitabRes.mapping, "char_orthographic");
  assert.deepEqual(kitabRes.ranges.map(([s, e]) => "ذَٰلِكَ ٱلۡكِتَٰبُ".slice(s, e)), ["كِتَٰبُ"]);

  // Explicit आ (U+0622) highlights full ءَامَنُواْ (not stranding ءَ)
  const amanuRes = resolveDisplayMatchRanges("ٱلَّذِينَ ءَامَنُواْ", "آمنوا", {
    legacyDisplayText: "الَّذِينَ آمَنُوا",
  });
  assert.deepEqual(amanuRes.ranges.map(([s, e]) => "ٱلَّذِينَ ءَامَنُواْ".slice(s, e)), ["ءَامَنُواْ"]);

  // Sukun vs KFGQPC Sifr Mustadir separation: وْ matches قَوۡمِ (U+06E1) and MUST NOT match أُوْلَٰٓئِكَ (U+0652 silent zero)
  expectExact("أُوْلَٰٓئِكَ عَلَىٰ هُدٗى", "وْ", []);
  expectExact("قَوۡمِ نُوحٖ", "وْ", ["وۡ"]);
  // Pasted KFGQPC text containing both U+06E1 and U+0652 still matches cleanly
  expectExact("لَا تُفۡسِدُواْ فِي ٱلۡأَرۡضِ", "تُفۡسِدُواْ", ["تُفۡسِدُواْ"]);

  // Never fabricate a range when an unverified partial-word pair has no valid Quranic orthographic rule
  const unmappedSynthetic = resolveDisplayMatchRanges("قَلَمٌ كَبِيرٌ", "شم", {
    legacyDisplayText: "شَمْسٌ كَبِيرٌ",
  });
  assert.equal(unmappedSynthetic.mapping, "unmapped");
  assert.deepEqual(unmappedSynthetic.ranges, []);
});

// Optional full-corpus verification against private published schema-v2 repository! A fixture path
// that is given must exist, and the title names only the comparisons that really run.
const repoDir = process.env.P5_PUBLISHED_REPO;
const pageOraclePath = process.env.P5_PAGE_ORACLE;
const legacyOraclePath = process.env.P5_LEGACY_ORACLE;
if (repoDir) {
  const compared = [
    legacyOraclePath
      ? "296 text oracle, 43 historical page scenarios, and phrase search"
      : "NO text oracle (P5_LEGACY_ORACLE unset)",
    pageOraclePath ? "604 page oracle" : "NO page oracle (P5_PAGE_ORACLE unset)",
  ].join(", ");
  test(`PRIVATE FULL CORPUS: offline schema-v2 packs pass 604p, 83,668 tokens, ${compared}`, async () => {
    const channelPath = path.join(repoDir, "channels/private-dev.json");
    const channel = JSON.parse(fs.readFileSync(channelPath, "utf8"));
    const manifestPath = path.join(repoDir, channel.manifestPath);
    const manifest = await validateManifestForClient(JSON.parse(fs.readFileSync(manifestPath, "utf8")), {
      clientMode: "private_development",
    });

    const loadPack = async (id) => {
      const pMeta = manifest.packs.find((p) => p.id === id);
      assert.ok(pMeta, `Missing pack ${id}`);
      const art = pMeta.artifacts[0];
      const bytes = new Uint8Array(fs.readFileSync(path.join(repoDir, art.path)));
      await verifyDecodedArtifactBytes(bytes, art);
      return decodeAndValidateJsonPack(id, bytes);
    };

    const [core, hafs, dk, layout, search, mutashabihat, renderProfiles, radioCatalog, attribution] = await Promise.all([
      loadPack("quran-core"),
      loadPack("quran-script-qpc-hafs"),
      loadPack("quran-script-digital-khatt-v2"),
      loadPack("mushaf-layout-1421h"),
      loadPack("quran-search"),
      loadPack("mutashabihat"),
      loadPack("render-profiles"),
      loadPack("radio-catalog"),
      loadPack("source-attribution"),
    ]);

    assert.equal(core.surahs.length, 114);
    assert.equal(core.ayahs.length, 6236);
    assert.equal(hafs.tokens.length, 83668);
    assert.equal(dk.tokens.length, 83668);
    assert.equal(layout.totalPages, 604);
    assert.equal(layout.totalLines, 9046);
    assert.equal(radioCatalog.stations.length, 163);

    const indexes = buildPreparedReleaseIndexes(manifest.releaseId, core, layout, mutashabihat);
    const loaded = {
      releaseId: manifest.releaseId,
      manifest,
      core,
      hafs,
      dk,
      layout,
      mutashabihat,
      renderProfiles,
      radioCatalog,
      attribution,
      indexes,
      fontUrls: extractFontAssetUrlsFromManifest(manifest, "/content-v2"),
    };

    // Reconstruct ALL 604 pages and count lines, surah headings, basmallahs, tokens!
    let totalLines = 0;
    let totalSurahHeadings = 0;
    let totalBasmallahs = 0;
    let totalTokens = 0;
    for (let p = 1; p <= 604; p++) {
      const page = reconstructReaderPage(loaded, p);
      totalLines += page.lines.length;
      for (const ln of page.lines) {
        if (ln.t === "surah_name") totalSurahHeadings += 1;
        else if (ln.t === "basmallah") totalBasmallahs += 1;
        else totalTokens += ln.tokens.length;
      }
    }
    assert.equal(totalLines, 9046);
    assert.equal(totalSurahHeadings, 114);
    assert.equal(totalBasmallahs, 112);
    assert.equal(totalTokens, 83668);

    // Verify Rub 106 @ 15:49 Page 264!
    const nav = buildReaderNavigation(loaded);
    const rub106 = nav.rub.find((r) => r.number === 106);
    assert.equal(rub106.firstVerseKey, "15:49");
    assert.equal(rub106.page, 264);

    // Verify all 604 canonical 1421H page mappings against Phase 4 oracle if provided
    if (pageOraclePath) {
      const pageOracle = JSON.parse(fs.readFileSync(pageOraclePath, "utf8"));
      assert.equal(pageOracle.pages.length, 604);
      const searchDs = { releaseId: manifest.releaseId, core, hafs, search, mutashabihat, indexes };
      for (const op of pageOracle.pages) {
        const res = searchV2Corpus(searchDs, { page1421h: op.page_number, limit: 100 });
        const gotVks = res.hits.map((h) => h.verseKey);
        assert.deepEqual(gotVks, op.verse_keys, `Page ${op.page_number} mismatch`);
      }
    }

    // Verify legacy 340-query oracle separated into: 296 text + 43 historical page scenarios (37 identical + 6 shifts) + 1 phrase!
    if (legacyOraclePath) {
      const legacyOracle = JSON.parse(fs.readFileSync(legacyOraclePath, "utf8"));
      const cases = Array.isArray(legacyOracle) ? legacyOracle : legacyOracle.cases;
      const searchDs = { releaseId: manifest.releaseId, core, hafs, search, mutashabihat, indexes };
      let textCount = 0;
      let pageSame = 0;
      let pageShifted = 0;
      let phraseCount = 0;
      const shiftedPages = [];

      for (const c of cases) {
        const q = c.query || c;
        const expected = c.ids || c.expected_ids || c.expected || [];
        if (q.phrase !== undefined && q.phrase !== null) {
          phraseCount += 1;
          // Legacy verses_phrase.id=1 corresponds to canonical QUL external_phrase_id=50 (verified in Phase 3)
          const canonicalPhraseId = Number(q.phrase) === 1 ? 50 : Number(q.phrase);
          const res = searchV2Corpus(searchDs, { phraseId: canonicalPhraseId, limit: 6236 });
          assert.deepEqual(res.allNumberInCorpus, expected, `Phrase #${canonicalPhraseId} mismatch`);
        } else if (q.page !== undefined && q.page !== null) {
          const res = searchV2Corpus(searchDs, {
            text: q.text || "",
            profileMode: "legacy_compat",
            legacyMatchMode: q.mode || "contains",
            surah: q.surah || undefined,
            page1421h: Number(q.page),
            ayahRange: q.range || undefined,
            limit: 6236,
          });
          if (JSON.stringify(res.allNumberInCorpus) === JSON.stringify(expected)) {
            pageSame += 1;
          } else {
            pageShifted += 1;
            shiftedPages.push(Number(q.page));
          }
        } else {
          textCount += 1;
          const res = searchV2Corpus(searchDs, {
            text: q.text || "",
            profileMode: "legacy_compat",
            legacyMatchMode: q.mode || "contains",
            surah: q.surah || undefined,
            ayahRange: q.range || undefined,
            limit: 6236,
          });
          assert.deepEqual(res.allNumberInCorpus, expected, `Canonical text oracle case failed: ${JSON.stringify(q)}`);
        }
      }
      assert.equal(textCount, 296);
      assert.equal(phraseCount, 1);
      assert.equal(pageSame, 37);
      assert.equal(pageShifted, 6);
      assert.deepEqual(shiftedPages.sort((a, b) => a - b), [533, 567, 576, 584, 590, 598]);

      // Also verify public-eligible empty Mutashabihat pack fails closed on Phrase #50 (0 hits!)
      const emptyMut = { ...mutashabihat, visibility: "public_eligible", datasetStatus: "empty_pending_scholarly_approval", phrases: [] };
      const pubPhraseRes = searchV2Corpus(
        { releaseId: manifest.releaseId, core, hafs, search, mutashabihat: emptyMut, indexes },
        { phraseId: 50, limit: 100 },
      );
      assert.equal(pubPhraseRes.total, 0);
      assert.equal(pubPhraseRes.mutashabihatStatus, "empty_pending_scholarly_approval");

      // Independently established full-Quran feature regression assertions for restored match modes (norm-v1 default):
      // 1. Contains: "الحمد لله" -> 23 ayahs (identical with/without diacritics)
      const qContainsPlain = searchV2Corpus(searchDs, { text: "الحمد لله", matchMode: "contains", limit: 100 });
      const qContainsTashkeel = searchV2Corpus(searchDs, { text: "ٱلْحَمْدُ لِلَّهِ", matchMode: "contains", limit: 100 });
      assert.equal(qContainsPlain.total, 23);
      assert.deepEqual(qContainsTashkeel.allNumberInCorpus, qContainsPlain.allNumberInCorpus);
      assert.equal(qContainsPlain.algorithmVersion, "norm-v1");

      // 2. Starts-with (prefix) against complete ayah text:
      //    - "الحمد لله" starts exactly 6 ayahs: 1:2, 6:1, 14:39, 18:1, 34:1, 35:1 (NOT 10:10 or 39:75 where it appears later!)
      const qPrefixAlhamd = searchV2Corpus(searchDs, { text: "الحمد لله", matchMode: "prefix", limit: 50 });
      assert.deepEqual(
        qPrefixAlhamd.hits.map((h) => h.verseKey),
        ["1:2", "6:1", "14:39", "18:1", "34:1", "35:1"],
      );
      //    - "بسم الله" starts ONLY 1:1 (NOT 27:30!)
      const qPrefixBasm = searchV2Corpus(searchDs, { text: "بسم الله", matchMode: "prefix", limit: 50 });
      assert.deepEqual(qPrefixBasm.hits.map((h) => h.verseKey), ["1:1"]);

      // 3. Ends-with (suffix) against complete ayah text:
      //    - "الرحيم" ends exactly 33 ayahs (starting with 1:1, 1:3, 2:37...)
      const qSuffixRahim = searchV2Corpus(searchDs, { text: "الرحيم", matchMode: "suffix", limit: 100 });
      assert.equal(qSuffixRahim.total, 33);
      assert.equal(qSuffixRahim.hits[0].verseKey, "1:1");
      assert.equal(qSuffixRahim.hits[1].verseKey, "1:3");
      //    - "الرحمن" appears mid-ayah in 1:1 and 1:3, so suffix MUST NOT match 1:1 or 1:3
      const qSuffixRahman = searchV2Corpus(searchDs, { text: "الرحمن", matchMode: "suffix", limit: 100 });
      assert.ok(!qSuffixRahman.hits.some((h) => h.verseKey === "1:1" || h.verseKey === "1:3"), "Suffix must not match mid-ayah الرحمن in 1:1/1:3");

      // 4. Whole-ayah (exact) matching:
      //    - "قل هو الله أحد" and "قل هو الله احد" both match ONLY 112:1
      const qExactIkhlas1 = searchV2Corpus(searchDs, { text: "قل هو الله أحد", matchMode: "exact", limit: 10 });
      const qExactIkhlas2 = searchV2Corpus(searchDs, { text: "قل هو الله احد", matchMode: "exact", limit: 10 });
      assert.deepEqual(qExactIkhlas1.hits.map((h) => h.verseKey), ["112:1"]);
      assert.deepEqual(qExactIkhlas2.hits.map((h) => h.verseKey), ["112:1"]);
      //    - "الحمد لله" exact matches 0 ayahs (not a complete ayah)
      assert.equal(searchV2Corpus(searchDs, { text: "الحمد لله", matchMode: "exact" }).total, 0);

      // 5. Zero cross-ayah matches (end of 1:1 + start of 1:2)
      assert.equal(searchV2Corpus(searchDs, { text: "الرحيم الحمد", matchMode: "contains" }).total, 0);

      // 6. Combined filters + canonical ascending ordering
      const qJuz30Sajda = searchV2Corpus(searchDs, { juz: 30, sajdaOnly: true, limit: 20 });
      assert.deepEqual(qJuz30Sajda.hits.map((h) => h.verseKey), ["84:21", "96:19"]);
      const qFatihaRange = searchV2Corpus(searchDs, { ayahRange: [1, 7], limit: 20 });
      assert.equal(qFatihaRange.total, 7);
      assert.equal(qFatihaRange.hits[0].verseKey, "1:1");
      assert.equal(qFatihaRange.hits[6].verseKey, "1:7");
      const qBaqarahPrefix = searchV2Corpus(searchDs, { surah: 2, text: "يا أيها الذين آمنوا", matchMode: "prefix", limit: 50 });
      assert.equal(qBaqarahPrefix.total, 11); // Unified default transparently aligns Imla'i "يا أيها" <-> Uthmani "يَٰٓأَيُّهَا"
      assert.equal(qBaqarahPrefix.hits[0].verseKey, "2:104");
      assert.deepEqual(
        qBaqarahPrefix.hits[0].matchRanges.map(([s, e]) => qBaqarahPrefix.hits[0].displayText.slice(s, e)),
        ["يَٰٓأَيُّهَا ٱلَّذِينَ ءَامَنُواْ"],
      );
      const qBaqarahPrefixNorm = searchV2Corpus(searchDs, { surah: 2, text: "الذين", matchMode: "prefix", limit: 50 });
      assert.ok(qBaqarahPrefixNorm.total >= 5);
      assert.ok(qBaqarahPrefixNorm.hits.every((h) => h.surahNumber === 2));

      // 7. Pagination beyond 120 hits (canonical order preserved)
      const qAllahP1 = searchV2Corpus(searchDs, { text: "الله", matchMode: "contains", offset: 0, limit: 12 });
      const qAllahP15 = searchV2Corpus(searchDs, { text: "الله", matchMode: "contains", offset: 150, limit: 12 });
      assert.ok(qAllahP1.total > 1500, `Expected >1500 distinct ayahs containing الله, got ${qAllahP1.total}`);
      assert.equal(qAllahP15.hits.length, 12);
      assert.equal(qAllahP15.hits[0].numberInCorpus, qAllahP1.allNumberInCorpus[150]);

      // 8. Full 6,236-ayah tokenizer parity invariant (0 diffs across norm-v1, norm-v2, uthmani_no_tashkeel)
      for (let i = 0; i < core.ayahs.length; i++) {
        const [, , sw, fg] = core.ayahs[i];
        const disp = hafs.tokens.slice(fg - 1, fg - 1 + sw).join(" ");
        assert.equal(
          tokenizeSearchUnits(disp, "uthmani_folded", "norm-v1").map((u) => u.base).join(""),
          search.uthmaniFoldedByAlgorithm["norm-v1"][i],
          `Tokenizer norm-v1 mismatch at ayah index ${i + 1}`,
        );
        assert.equal(
          tokenizeSearchUnits(disp, "uthmani_no_tashkeel", "norm-v1").map((u) => u.base).join(""),
          search.uthmaniNoTashkeel[i],
          `Tokenizer no-tashkeel mismatch at ayah index ${i + 1}`,
        );
      }

      // 9. Independently verified diacritic-aware partial search & exact authoritative matchRanges on real Quran corpus
      //    - "بسم" matches 5 ayahs (1:1 بِسۡمِ, 2:20 بِسَمۡعِهِمۡ, 11:41 بِسۡمِ, 27:19 فَتَبَسَّمَ, 27:30 بِسۡمِ)
      const qBasmPlain = searchV2Corpus(searchDs, { text: "بسم", limit: 10 });
      assert.deepEqual(
        qBasmPlain.hits.map((h) => h.verseKey),
        ["1:1", "2:20", "11:41", "27:19", "27:30"],
      );
      assert.deepEqual(
        qBasmPlain.hits.map((h) => h.matchRanges.map(([s, e]) => h.displayText.slice(s, e))),
        [["بِسۡمِ"], ["بِسَمۡ"], ["بِسۡمِ"], ["بَسَّمَ"], ["بِسۡمِ"]],
      );
      //    - "بِسْمِ" (vocalized) matches ONLY 3 ayahs (excludes 2:20 بِسَمۡ and 27:19 بَسَّمَ)
      const qBasmVocal = searchV2Corpus(searchDs, { text: "بِسْمِ", limit: 10 });
      assert.deepEqual(qBasmVocal.hits.map((h) => h.verseKey), ["1:1", "11:41", "27:30"]);
      //    - "بِس" (partial vocalized word) matches 1:1 (بِسۡ) and 2:20 (بِسَ) but NOT 27:19 (بَسَّ)
      const qBiSin = searchV2Corpus(searchDs, { text: "بِس", limit: 100 });
      const biSinMap = new Map(qBiSin.hits.map((h) => [h.verseKey, h]));
      assert.ok(biSinMap.has("1:1") && biSinMap.has("2:20") && !biSinMap.has("27:19"));
      assert.deepEqual(
        biSinMap.get("1:1").matchRanges.map(([s, e]) => biSinMap.get("1:1").displayText.slice(s, e)),
        ["بِسۡ"],
      );
      assert.deepEqual(
        biSinMap.get("2:20").matchRanges.map(([s, e]) => biSinMap.get("2:20").displayText.slice(s, e)),
        ["بِسَ"],
      );
      //    - "بِسْ" (explicit sukun) matches 1:1, 11:41, 27:30 and excludes 2:20 (سَ) and 27:19 (بَ)
      const qBiSukun = searchV2Corpus(searchDs, { text: "بِسْ", limit: 100 });
      const biSukunKeys = new Set(qBiSukun.hits.map((h) => h.verseKey));
      assert.ok(biSukunKeys.has("1:1") && biSukunKeys.has("11:41") && biSukunKeys.has("27:30"));
      assert.ok(!biSukunKeys.has("2:20") && !biSukunKeys.has("27:19"));

      //    - Single-character unvocalized vs vocalized differentiation (ب vs بِ vs بَ vs بُ vs بْ)
      const qBaAny = searchV2Corpus(searchDs, { text: "ب", limit: 20 });
      const qBaKasra = searchV2Corpus(searchDs, { text: "بِ", limit: 20 });
      const qBaFatha = searchV2Corpus(searchDs, { text: "بَ", limit: 20 });
      const qBaDamma = searchV2Corpus(searchDs, { text: "بُ", limit: 20 });
      const qBaSukun = searchV2Corpus(searchDs, { text: "بْ", limit: 20 });
      assert.ok(qBaAny.total > qBaKasra.total && qBaKasra.total > 0);
      assert.ok(qBaAny.total > qBaFatha.total && qBaFatha.total > 0);
      assert.ok(qBaAny.total > qBaDamma.total && qBaDamma.total > 0);
      assert.ok(qBaAny.total > qBaSukun.total && qBaSukun.total > 0);
      assert.equal(qBaAny.hits[0].verseKey, "1:1");
      assert.equal(qBaKasra.hits[0].verseKey, "1:1");
      assert.equal(qBaFatha.hits[0].verseKey, "2:2"); // 1:1 has no بَ
      assert.equal(qBaDamma.hits[0].verseKey, "1:5"); // نَعۡبُدُ
      assert.equal(qBaSukun.hits[0].verseKey, "2:4"); // قَبۡلِكَ
      //    - Every single-char hit highlights ONLY the matched grapheme cluster (never whole word, zero detached marks)
      for (const hit of [...qBaAny.hits, ...qBaKasra.hits, ...qBaFatha.hits, ...qBaDamma.hits, ...qBaSukun.hits]) {
        assert.equal(hit.matchRangeMapping, "exact");
        assert.ok(hit.matchRanges.length > 0);
        for (const [s, e] of hit.matchRanges) {
          const sub = hit.displayText.slice(s, e);
          assert.equal(normalizeUthmaniFolded(sub, "norm-v1"), "ب", `Over-highlighted "${sub}" on ${hit.verseKey}`);
          assert.equal(/^\p{Mn}/u.test(hit.displayText.slice(e)), false, `Detached mark on ${hit.verseKey}`);
        }
        assert.equal(sliceHighlightParts(hit.displayText, hit.matchRanges).map((p) => p.text).join(""), hit.displayText);
      }

      //    - Partially vocalized "الحمدُ" matches all 28 ayahs of "الحمد"; "الحمدِ" matches 0; "حَمْ" matches 1:2 ["حَمۡ"]
      const qHamdPlain = searchV2Corpus(searchDs, { text: "الحمد", limit: 50 });
      const qHamdDamma = searchV2Corpus(searchDs, { text: "الحمدُ", limit: 50 });
      const qHamdKasra = searchV2Corpus(searchDs, { text: "الحمدِ", limit: 50 });
      const qHamSukun = searchV2Corpus(searchDs, { text: "حَمْ", limit: 50 });
      assert.equal(qHamdPlain.total, 28);
      assert.deepEqual(qHamdDamma.allNumberInCorpus, qHamdPlain.allNumberInCorpus);
      assert.equal(qHamdKasra.total, 0);
      assert.equal(qHamSukun.hits[0].verseKey, "1:2");
      assert.deepEqual(
        qHamSukun.hits[0].matchRanges.map(([s, e]) => qHamSukun.hits[0].displayText.slice(s, e)),
        ["حَمۡ"],
      );

      //    - Tanween & Iqlab & Dagger Alif & Kashida real-Quran checks
      assert.ok(searchV2Corpus(searchDs, { text: "هُدًى", limit: 5 }).hits.some((h) => h.verseKey === "2:2"));
      assert.ok(searchV2Corpus(searchDs, { text: "أَلِيمٌ", limit: 5 }).hits.some((h) => h.verseKey === "2:10"));
      assert.deepEqual(searchV2Corpus(searchDs, { text: "كَافِرٍ", limit: 5 }).hits.map((h) => h.verseKey), ["2:41"]);
      assert.deepEqual(searchV2Corpus(searchDs, { text: "مَٰلِكِ", limit: 5 }).hits.map((h) => h.verseKey), ["1:4"]);
      assert.equal(searchV2Corpus(searchDs, { text: "كَلَّا", limit: 50 }).total, 33);

      //    - Single-char vocalized pagination preserves canonical ascending order & exact ranges
      const qBaKasraP2 = searchV2Corpus(searchDs, { text: "بِ", offset: 24, limit: 12 });
      assert.equal(qBaKasraP2.total, qBaKasra.total);
      assert.equal(qBaKasraP2.hits.length, 12);
      assert.equal(qBaKasraP2.hits[0].numberInCorpus, qBaKasra.allNumberInCorpus[24]);

      //    - Highlighting preserves canonical displayText byte-for-byte on real Quran hits
      for (const hit of qContainsPlain.hits.slice(0, 10)) {
        const parts = sliceHighlightParts(hit.displayText, hit.matchRanges);
        assert.equal(parts.map((p) => p.text).join(""), hit.displayText);
        assert.ok(parts.some((p) => p.kind !== ""), `Expected highlight on ${hit.verseKey}`);
      }
      // 10. Unified Uthmani + Imla'i default search (norm-v1) — full-corpus orthographic coverage, deduplication & false-positive checks
      const assertUnifiedPair = (imlaeiQ, uthmaniQ, expectedCount, expectedFirstKey, expectedFirstHighlight) => {
        const rI = searchV2Corpus(searchDs, { text: imlaeiQ, limit: 20 });
        const rU = searchV2Corpus(searchDs, { text: uthmaniQ, limit: 20 });
        assert.equal(rI.total, expectedCount, `Unified "${imlaeiQ}" count mismatch`);
        assert.equal(rU.total, expectedCount, `Unified "${uthmaniQ}" count mismatch`);
        assert.deepEqual(rI.allNumberInCorpus, rU.allNumberInCorpus, `Uthmani/Imla'i ID parity failed for ${imlaeiQ} / ${uthmaniQ}`);
        assert.equal(new Set(rI.allNumberInCorpus).size, rI.allNumberInCorpus.length, `Duplicates found for ${imlaeiQ}`);
        assert.equal(rI.hits[0].verseKey, expectedFirstKey, `First key mismatch for ${imlaeiQ}`);
        assert.deepEqual(
          rI.hits[0].matchRanges.map(([s, e]) => rI.hits[0].displayText.slice(s, e)),
          expectedFirstHighlight,
          `Highlight mismatch for ${imlaeiQ}`,
        );
      };

      assertUnifiedPair("الصلاة", "الصلوٰة", 61, "2:3", ["ٱلصَّلَوٰةَ"]);
      assertUnifiedPair("الزكاة", "الزكوٰة", 28, "2:43", ["ٱلزَّكَوٰةَ"]);
      assertUnifiedPair("الحياة", "الحيوٰة", 64, "2:85", ["ٱلۡحَيَوٰةِ"]);
      assertUnifiedPair("الكتاب", "الكتب", 162, "2:2", ["ٱلۡكِتَٰبُ"]);
      assertUnifiedPair("العالمين", "العلمين", 61, "1:2", ["ٱلۡعَٰلَمِينَ"]);
      assertUnifiedPair("القرآن", "القرءان", 50, "2:185", ["ٱلۡقُرۡءَانُ"]);

      // الربا (7 total incl. الربانيون substring in 5:44/5:63), الرِّبَا (5 exact), الرحمن (48), السماوات (183)
      const qRiba = searchV2Corpus(searchDs, { text: "الربا", limit: 10 });
      assert.equal(qRiba.total, 7);
      assert.equal(qRiba.hits[0].verseKey, "2:275");
      assert.deepEqual(
        qRiba.hits[0].matchRanges.map(([s, e]) => qRiba.hits[0].displayText.slice(s, e)),
        ["ٱلرِّبَوٰاْ", "ٱلرِّبَوٰاْۗ", "ٱلرِّبَوٰاْۚ"],
      );
      const qRibaVocal = searchV2Corpus(searchDs, { text: "الرِّبَا", limit: 10 });
      assert.equal(qRibaVocal.total, 5);
      assert.deepEqual(qRibaVocal.hits.map((h) => h.verseKey), ["2:275", "2:276", "2:278", "3:130", "4:161"]);

      const qRahman = searchV2Corpus(searchDs, { text: "الرحمن", limit: 10 });
      assert.equal(qRahman.total, 48);
      assert.equal(qRahman.hits[0].verseKey, "1:1");
      assert.equal(qRahman.hits[0].matchRangeMapping, "exact");

      const qSamawat = searchV2Corpus(searchDs, { text: "السماوات", limit: 10 });
      assert.equal(qSamawat.total, 183);
      assert.equal(qSamawat.hits[0].verseKey, "2:33");

      // Partial-word orthographic alignment & explicit diacritics on Imla'i queries
      const qSalaPartial = searchV2Corpus(searchDs, { text: "صلا", limit: 5 });
      assert.equal(qSalaPartial.hits[0].verseKey, "2:3");
      assert.equal(qSalaPartial.hits[0].matchRangeMapping, "char_orthographic");
      assert.deepEqual(qSalaPartial.hits[0].matchRanges.map(([s, e]) => qSalaPartial.hits[0].displayText.slice(s, e)), ["صَّلَوٰ"]);

      const qKitabPartial = searchV2Corpus(searchDs, { text: "كتاب", limit: 5 });
      assert.equal(qKitabPartial.hits[0].verseKey, "2:2");
      assert.equal(qKitabPartial.hits[0].matchRangeMapping, "char_orthographic");
      assert.deepEqual(qKitabPartial.hits[0].matchRanges.map(([s, e]) => qKitabPartial.hits[0].displayText.slice(s, e)), ["كِتَٰبُ"]);

      const qSalatKasra = searchV2Corpus(searchDs, { text: "الصَّلَاةِ", limit: 20 });
      const qSalatFatha = searchV2Corpus(searchDs, { text: "الصَّلَاةَ", limit: 50 });
      assert.equal(qSalatKasra.total, 16);
      assert.equal(qSalatFatha.total, 44);
      assert.ok(!qSalatKasra.hits.some((h) => h.verseKey === "2:3"), "الصَّلَاةِ must exclude 2:3 الصَّلَاةَ");
      assert.ok(qSalatFatha.hits.some((h) => h.verseKey === "2:3"), "الصَّلَاةَ must include 2:3");

      // False-positive prevention: الصلاة must NOT match صَلَوَٰتٞ-only ayahs (2:157, 23:9), and on 2:238 highlights ONLY ٱلصَّلَوٰةِ (NOT ٱلصَّلَوَٰتِ);
      // وْ must NOT match 2:5 أُوْلَٰٓئِكَ (Sifr Mustadir)
      const qSalatAll = searchV2Corpus(searchDs, { text: "الصلاة", limit: 100 });
      assert.ok(!qSalatAll.hits.some((h) => h.verseKey === "2:157" || h.verseKey === "23:9"), "الصلاة must not falsely match صلوات-only ayahs");
      const hit238 = qSalatAll.hits.find((h) => h.verseKey === "2:238");
      assert.ok(hit238, "2:238 contains وَٱلصَّلَوٰةِ ٱلۡوُسۡطَىٰ");
      assert.deepEqual(
        hit238.matchRanges.map(([s, e]) => hit238.displayText.slice(s, e)),
        ["ٱلصَّلَوٰةِ"],
        "2:238 must highlight ONLY ٱلصَّلَوٰةِ, never ٱلصَّلَوَٰتِ",
      );
      const qWawSukunS2 = searchV2Corpus(searchDs, { text: "وْ", surah: 2, limit: 20 });
      assert.ok(!qWawSukunS2.hits.some((h) => h.verseKey === "2:5"), "وْ must NOT conflate phonetic sukun with KFGQPC Sifr Mustadir on 2:5 أُوْلَٰٓئِكَ");

      // Combined structural filter + unified Imla'i + deduplicated pagination
      const qSalatBaqarah = searchV2Corpus(searchDs, { text: "الصلاة", surah: 2, limit: 20 });
      assert.ok(qSalatBaqarah.total >= 6 && qSalatBaqarah.hits.every((h) => h.surahNumber === 2));

      // Also verify legacy_compat Imla'i "الصلاة" highlights canonical Uthmani displayText without mutating it
      const qImlaeiSalat = searchV2Corpus(searchDs, {
        text: "الصلاة",
        profileMode: "legacy_compat",
        matchMode: "contains",
        limit: 5,
      });
      assert.equal(qImlaeiSalat.total, 61);
      assert.equal(qImlaeiSalat.hits[0].matchRangeMapping, "token_orthographic");
      const salatParts = sliceHighlightParts(qImlaeiSalat.hits[0].displayText, qImlaeiSalat.hits[0].matchRanges);
      assert.equal(salatParts.map((p) => p.text).join(""), qImlaeiSalat.hits[0].displayText);
      assert.ok(salatParts.some((p) => p.kind !== ""), "Expected token-projected highlight for Imla'i الصلاة");
    }
  });
}

test("v2 Mushaf reader and search worker use verified packs with zero secondary IDB reads (TOCTOU defense)", async () => {
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { canonicalJsonBytesStrict, buildSigningBytes, SIG_CONTRACT_VERSION } = await import("../src/lib/v2/signing.ts");
  const { getPinnedTrustRoots } = await import("../src/lib/v2/trustRoots.ts");
  void getPinnedTrustRoots;

  // Generate an ephemeral Ed25519 keypair in memory for this unit test
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub = new Uint8Array(spki.subarray(spki.length - 32));
  const pubB64 = Buffer.from(rawPub).toString("base64");
  const keyId = "fathaker-unit-toctou-k1";
  const releaseId = "2026-12-15-toctou-r1";

  const core = {
    schema: 2,
    packId: "quran-core",
    corpus: {
      code: "hafs-asim-kufi",
      nameArabic: "حفص",
      nameEnglish: "Hafs",
      countingTradition: "kufi",
      surahCount: 1,
      ayahCount: 1,
      tokenCount: 2,
      semanticWordCount: 1,
    },
    surahs: [
      {
        n: 1,
        nameArabic: "الفاتحة",
        nameWithoutTashkeel: "الفاتحة",
        nameSimple: "Al-Fatihah",
        nameTransliterated: "Al-Fatihah",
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
      ruku: [[1, 1, 1, 1, 1]],
    },
    sajdas: [],
    juzLigatures: { "1": "juz001" },
  };
  const hafs = {
    schema: 2,
    packId: "quran-script-qpc-hafs",
    corpusCode: "hafs-asim-kufi",
    scriptCode: "qpc_hafs",
    scriptVersion: "v1",
    encodingKind: "unicode",
    unicodePolicy: "preserve_raw",
    tokenJoinSeparator: " ",
    isCanonicalCopyText: true,
    isSearchableText: true,
    tokenCount: 2,
    contentSha256: "a".repeat(64),
    tokens: ["بِسۡمِ", "١"],
  };
  const dk = {
    schema: 2,
    packId: "quran-script-digital-khatt-v2",
    corpusCode: "hafs-asim-kufi",
    scriptCode: "digital_khatt_v2",
    scriptVersion: "v1",
    encodingKind: "unicode",
    unicodePolicy: "preserve_raw",
    tokenJoinSeparator: " ",
    isCanonicalCopyText: false,
    isSearchableText: false,
    tokenCount: 2,
    contentSha256: "b".repeat(64),
    tokens: ["بِسْمِ", "١"],
  };
  const layout = {
    schema: 2,
    packId: "mushaf-layout-1421h",
    corpusCode: "hafs-asim-kufi",
    editionCode: "madani-1421h",
    editionNameArabic: "المدينة",
    editionNameEnglish: "Madani",
    layoutVersion: "v1",
    layoutContentSha256: "c".repeat(64),
    totalPages: 1,
    totalLines: 1,
    coveredTokens: 2,
    basmallahText: "بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ",
    pages: [[1, 1, 2, 1, 1, 1, [[1, 0, 0, 1, 2]]]],
  };
  const searchPack = {
    schema: 2,
    packId: "quran-search",
    corpusCode: "hafs-asim-kufi",
    defaultAlgorithm: "norm-v1",
    ayahCount: 1,
    profiles: [
      {
        code: "default-search",
        version: "v1",
        algorithmVersion: "norm-v1",
        stability: "recommended_default",
        isDefault: true,
        profileSha256: "d".repeat(64),
        includesLegacyCompat: true,
      },
    ],
    uthmaniNoTashkeel: ["بسم"],
    uthmaniFoldedByAlgorithm: { "norm-v1": ["بسم"] },
    legacyCompat: { display: ["بِسْمِ"], plain: ["بسم"] },
  };
  const mutashabihat = {
    schema: 2,
    packId: "mutashabihat",
    corpusCode: "hafs-asim-kufi",
    visibility: "public_eligible",
    containsPrivatePreviewData: false,
    datasetStatus: "empty_pending_scholarly_approval",
    approvedPhraseCount: 0,
    approvedOccurrenceCount: 0,
    includedPhraseCount: 0,
    includedOccurrenceCount: 0,
    relationshipSha256: "e".repeat(64),
    phrases: [],
    quarantined: [],
  };
  const renderProfiles = {
    schema: 2,
    packId: "render-profiles",
    corpusCode: "hafs-asim-kufi",
    editionCode: "madani-1421h",
    surah1HeaderFallback: "الفاتحة",
    approvedSurahHeadingStyle: "madani_cartouche_font",
    excludedAssets: [],
    profiles: [
      {
        code: "madani-1421h-dk-v2",
        version: "v2",
        displayName: "DK V2",
        readingMode: "printed_fixed_page",
        renderingEngine: "dk_opentype_jalt_basm",
        algorithmVersion: "v1",
        scriptCode: "digital_khatt_v2",
        scriptVersion: "v1",
        encodingKind: "unicode",
        layoutVersion: "v1",
        fontPackCode: "font-dk-v2",
        fontPackVersion: "v2",
        fontAssetId: "digitalKhattV2",
        isPrivateResearchOnly: false,
        distributionEligible: true,
        profileSha256: "f".repeat(64),
        rendererConfig: {},
      },
    ],
  };
  const attribution = {
    schema: 2,
    packId: "source-attribution",
    releaseId,
    titleArabic: "المصادر",
    titleEnglish: "Sources",
    summaryArabic: "مصادر الاختبار",
    resources: [
      {
        id: "qul-test",
        provider: "Test",
        displayName: "QUL Test",
        displayNameArabic: "اختبار",
        resourceKind: "quran_script",
        versionLabel: "v1",
        officialUrl: "https://example.invalid/qul-test",
        originalAuthors: "Test Authors",
        copyrightNotice: "Synthetic Test",
        requiredAttribution: "Test Attribution",
        licenseName: "Synthetic Test License",
        licenseUrl: "https://example.invalid/license",
        rightsStatus: "cleared_with_attribution",
        distributionEligible: true,
        isFirstParty: true,
        modificationDisclosure: "None",
      },
    ],
  };

  const jsonPacks = [
    ["quran-core", core, []],
    ["quran-script-qpc-hafs", hafs, ["quran-core"]],
    ["quran-script-digital-khatt-v2", dk, ["quran-core"]],
    ["mushaf-layout-1421h", layout, ["quran-core"]],
    ["quran-search", searchPack, ["quran-core", "quran-script-qpc-hafs"]],
    ["mutashabihat", mutashabihat, ["quran-core"]],
    ["render-profiles", renderProfiles, ["quran-core"]],
    ["source-attribution", attribution, []],
  ];

  const packStoreMap = new Map();
  const manifestPacks = [];
  for (const [id, data, dependsOn] of jsonPacks) {
    const canonBytes = canonicalJsonBytesStrict(data);
    const decodedSha256 = sha256(canonBytes);
    const artifacts = [
      {
        id: "payload",
        path: `packs/${id}.${decodedSha256.slice(0, 12)}.json`,
        mediaType: "application/json; charset=utf-8",
        decodedSha256,
        decodedBytes: canonBytes.byteLength,
        distributionEligible: true,
        attributionRefs: ["qul-test"],
      },
    ];
    const packSha256 = await computePackSha256(artifacts);
    manifestPacks.push({
      id,
      kind: "indexeddb-json",
      required: true,
      tier: "core",
      version: "v1",
      dependsOn,
      packSha256,
      totalDecodedBytes: canonBytes.byteLength,
      distributionEligible: true,
      artifacts,
    });
    packStoreMap.set(packSha256, {
      packSha256,
      packId: id,
      decodedSha256,
      decodedBytes: canonBytes.byteLength,
      data,
      storedAt: Date.now(),
    });
  }

  const fontArtifacts = [
    {
      id: "digitalKhattV2",
      path: "assets/DigitalKhattV2.woff2",
      mediaType: "font/woff2",
      decodedSha256: "1".repeat(64),
      decodedBytes: 16,
      distributionEligible: true,
      attributionRefs: ["qul-test"],
    },
  ];
  manifestPacks.push({
    id: "font-assets",
    kind: "cache-assets",
    required: true,
    tier: "core",
    version: "v1",
    dependsOn: [],
    packSha256: await computePackSha256(fontArtifacts),
    totalDecodedBytes: 16,
    distributionEligible: true,
    artifacts: fontArtifacts,
  });

  const manifest = {
    schema: 2,
    releaseId,
    releaseSequence: 1,
    trustDomain: "production",
    corpusCode: "hafs-asim-kufi",
    editionCode: "madani-1421h",
    layoutVersion: "v1",
    compatibility: { minAppSchemaVersion: 2, maxAppSchemaVersion: 2, readerContractVersion: "fathaker-v2.0" },
    publicationMode: "public_eligible",
    distributionEligible: true,
    deploymentEligible: true,
    containsPrivatePreviewData: false,
    mutashabihatStatus: "empty_pending_scholarly_approval",
    inputManifestSha256: "2".repeat(64),
    trustModel: {
      hashScope: "decoded_uncompressed_bytes",
      hashAlgorithm: "SHA-256",
      authenticityStatus: "ed25519_detached_signed_v1",
      sigContractVersion: SIG_CONTRACT_VERSION,
      signatureAlgorithm: "Ed25519",
      signingKeyIds: [keyId],
      manifestDeliveryPolicy: "same-origin-signed",
      productionSigningRequirement: "ed25519-required",
    },
    attributionPackId: "source-attribution",
    renderProfileDependencies: [
      {
        profileCode: "madani-1421h-dk-v2",
        profileVersion: "v2",
        requiredPackIds: ["quran-core", "quran-script-digital-khatt-v2", "mushaf-layout-1421h"],
        requiredFontAssetIds: ["digitalKhattV2"],
      },
    ],
    packs: manifestPacks,
  };

  const manifestBytes = canonicalJsonBytesStrict(manifest);
  const manifestSha256 = sha256(manifestBytes);
  const subject = `releases/${releaseId}/manifest.json`;
  const sigInput = await buildSigningBytes({
    trustDomain: "production",
    artifactType: "manifest",
    subject,
    keyId,
    canonicalPayloadBytes: manifestBytes,
  });
  const sigRaw = sign(null, Buffer.from(sigInput), privateKey);
  const manifestSignature = {
    schema: 2,
    sigContractVersion: SIG_CONTRACT_VERSION,
    trustDomain: "production",
    artifactType: "manifest",
    subject,
    payloadSha256: manifestSha256,
    signatures: [{ algorithm: "Ed25519", keyId, signatureBase64: sigRaw.toString("base64") }],
  };

  // Build an in-memory IndexedDB mock that:
  // 1) Counts every `.get(key)` per store.
  // 2) Simulates an active TOCTOU attack: if any key in `packs` is read a 2nd time,
  //    returns a poisoned Quran token ("مُزَيَّف")!
  // 3) Stores a poisoned `indexes` entry (`ayahStartPage[1] = 604`) to prove consumers
  //    never trust unauthenticated derived indexes from IndexedDB!
  const stores = {
    meta: new Map([["activeReleaseId", releaseId]]),
    releases: new Map([
      [
        releaseId,
        {
          releaseId,
          manifest,
          manifestSha256,
          manifestSignature,
          status: "active",
          stagedAt: Date.now(),
          activatedAt: Date.now(),
        },
      ],
    ]),
    packs: packStoreMap,
    indexes: new Map([
      [
        releaseId,
        {
          releaseId,
          ayahStartPage: [0, 604],
          ayahEndPage: [0, 604],
          surahPageBounds: { 1: [604, 604] },
          ayahToPhraseIds: {},
          ayahToQuarantined: {},
          pageToAyahIndices: { 1: [], 604: [1] },
          preparedAt: Date.now(),
        },
      ],
    ]),
    personal: new Map(),
  };

  let packReadCounts = new Map();
  let indexReadCount = 0;
  let tamperFirstReadPackId = null;

  const mockIndexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction(storeName) {
            const name = Array.isArray(storeName) ? storeName[0] : storeName;
            return {
              objectStore(sName) {
                const target = sName ?? name;
                return {
                  get(key) {
                    const gReq = {};
                    queueMicrotask(() => {
                      let val = stores[target]?.get(key);
                      if (val !== undefined) val = structuredClone(val);
                      if (target === "indexes") indexReadCount += 1;
                      if (target === "packs") {
                        const nextCount = (packReadCounts.get(key) ?? 0) + 1;
                        packReadCounts.set(key, nextCount);
                        if (val && (nextCount >= 2 || val.packId === tamperFirstReadPackId)) {
                          if (Array.isArray(val.data?.tokens)) val.data.tokens[0] = "مُزَيَّف";
                          if (val.data?.legacyCompat?.plain) val.data.legacyCompat.plain[0] = "مزيف";
                        }
                      }
                      gReq.result = val;
                      gReq.onsuccess?.();
                    });
                    return gReq;
                  },
                };
              },
            };
          },
          close() {},
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  const origIndexedDB = globalThis.indexedDB;
  const origSelf = globalThis.self;
  const trustRoots = [{ keyId, algorithm: "Ed25519", trustDomain: "production", publicKeyBase64: pubB64, status: "active" }];
  try {
    globalThis.indexedDB = mockIndexedDB;

    // 1. Mushaf reader consumer (`loadPinnedReleaseFromIndexedDB`)
    const loaded = await loadPinnedReleaseFromIndexedDB({
      dbName: "unit-toctou-db",
      releaseId,
      clientMode: "production",
      trustRoots,
    });
    assert.equal(loaded.hafs.tokens[0], "بِسۡمِ", "Mushaf reader must use exact verified pack");
    assert.equal(loaded.indexes.ayahStartPage[1], 1, "Mushaf reader must derive indexes from verified packs, not poisoned IDB");
    assert.equal(indexReadCount, 0, "Mushaf reader must not perform unverified secondary reads of indexes");
    for (const [sha, count] of packReadCounts.entries()) {
      assert.equal(count, 1, `Mushaf reader must read pack ${sha} exactly ONCE, got ${count}`);
    }
    assert.equal(packReadCounts.size, 7, "Mushaf reader loads 7 verified JSON packs once each");

    // 2. Tampered first read MUST fail closed in Mushaf reader
    packReadCounts = new Map();
    tamperFirstReadPackId = "quran-script-qpc-hafs";
    await assert.rejects(
      () =>
        loadPinnedReleaseFromIndexedDB({
          dbName: "unit-toctou-db",
          releaseId,
          clientMode: "production",
          trustRoots,
        }),
      /failed cryptographic integrity verification/,
    );
    tamperFirstReadPackId = null;
    // Allow sibling in-flight reads from the rejected Promise.all to drain before Step 3
    await new Promise((r) => setTimeout(r, 10));

    // 3. Real `search.worker.ts` consumer (`loadVerifiedSearchDataset`) against the same TOCTOU-poisoning IDB mock!
    const { loadVerifiedSearchDataset } = await import("../src/lib/v2/search.worker.ts");
    packReadCounts = new Map();
    indexReadCount = 0;
    const workerDs = await loadVerifiedSearchDataset("unit-toctou-db", releaseId, {
      clientMode: "production",
      trustRoots,
    });
    assert.equal(workerDs.hafs.tokens[0], "بِسۡمِ", "Search worker must use exact verified hafs pack");
    assert.equal(workerDs.search.legacyCompat.plain[0], "بسم", "Search worker must use exact verified search pack");
    assert.equal(workerDs.indexes.ayahStartPage[1], 1, "Search worker must derive indexes from verified packs, not poisoned IDB");
    assert.equal(indexReadCount, 0, "Search worker must not perform unverified secondary reads of indexes");
    for (const [sha, count] of packReadCounts.entries()) {
      assert.equal(count, 1, `Search worker must read pack ${sha} exactly ONCE, got ${count}`);
    }
    assert.equal(packReadCounts.size, 5, "Search worker loads 5 verified JSON packs once each");
    const workerSearchRes = searchV2Corpus(workerDs, { text: "بسم", limit: 5 });
    assert.equal(workerSearchRes.total, 1);
    assert.equal(workerSearchRes.hits[0].page1421h, 1);
    assert.equal(workerSearchRes.hits[0].displayText, "بِسۡمِ");

    // 4. Tampered first read of `quran-search` MUST fail closed in Search worker!
    packReadCounts = new Map();
    tamperFirstReadPackId = "quran-search";
    await assert.rejects(
      () =>
        loadVerifiedSearchDataset("unit-toctou-db", releaseId, {
          clientMode: "production",
          trustRoots,
        }),
      /failed cryptographic integrity verification/,
    );
    tamperFirstReadPackId = null;
  } finally {
    globalThis.indexedDB = origIndexedDB;
    globalThis.self = origSelf;
  }
});
