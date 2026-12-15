/**
 * Real Offline MushafDataProvider backed by immutable Schema-V2 packs in IndexedDB + Cache Storage.
 *
 * Guarantees:
 * - Implements the exact `MushafDataProvider` interface (`kind: "offline-indexeddb"`) consumed
 *   directly by the approved Phase 4 Svelte 5 `MushafReader` components without duplication.
 * - Pins ONE immutable `releaseId` snapshot for the lifetime of the provider instance and holds
 *   an IndexedDB client lease so concurrent background updates can NEVER produce mixed-release
 *   pages, tokens, scripts, or Mutashabihat spans.
 * - Performs ZERO network requests to Django or the origin for any page, token, line, division,
 *   Mutashabihat detail, or attribution lookup.
 * - Preserves byte-faithful `qpc_hafs` (canonical copy text) and `digital_khatt_v2` (NFD hamza + CGJ)
 *   Unicode strings and approved Madani Cartouche Surah headings.
 */

import type {
  ManifestV2,
  MushafLayoutPackV2,
  MutashabihatPackV2,
  QuranCorePackV2,
  QuranScriptPackV2,
  RadioCatalogPackV2,
  RenderProfilesPackV2,
  SourceAttributionPackV2,
} from "../contracts.v2.generated";
import type {
  DivisionNavItem,
  MushafDataProvider,
  MushafFontAssetUrls,
  MutashabihatPhraseDetail,
  MutashabihatSpan,
  PageNavItem,
  QuarantinedMutashabihat,
  ReaderAyahMeta,
  ReaderLine,
  ReaderManifest,
  ReaderNavigation,
  ReaderPageData,
  ReaderRenderProfileMeta,
  ReaderToken,
  SajdaNavItem,
  SurahNavItem,
} from "../mushaf/types";
import {
  buildPreparedReleaseIndexes,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_V2_DB_NAME,
  formatClientLeaseLockName,
  getMeta,
  getRelease,
  loadVerifiedReleasePack,
  updateClientLease,
  type PreparedReleaseIndexes,
} from "./db.ts";
import {
  sha256Hex,
  validateManifestForClient,
  type ClientMode,
} from "./integrity.ts";
import {
  canonicalJsonBytesStrict,
  verifyDetachedSignature,
  type TrustRootKey,
} from "./signing.ts";
import { getPinnedTrustRoots } from "./trustRoots.ts";

export interface OfflineLoadedRelease {
  releaseId: string;
  manifest: ManifestV2;
  core: QuranCorePackV2;
  hafs: QuranScriptPackV2;
  dk: QuranScriptPackV2;
  layout: MushafLayoutPackV2;
  mutashabihat: MutashabihatPackV2;
  renderProfiles: RenderProfilesPackV2;
  radioCatalog: RadioCatalogPackV2 | null;
  attribution: SourceAttributionPackV2;
  indexes: PreparedReleaseIndexes;
  fontUrls: MushafFontAssetUrls;
}

export interface OfflineMushafProviderOptions {
  dbName?: string;
  contentBaseUrl?: string;
  /** Optional explicit releaseId to pin; defaults to current activeReleaseId at load time. */
  releaseId?: string;
  /** Client trust domain for authenticating stored release manifest signatures. */
  clientMode?: ClientMode;
  /** Pinned Ed25519 public trust roots (defaults to compile-time pinned keys for `clientMode`). */
  trustRoots?: readonly TrustRootKey[];
  /** Optional explicit lease tabId (auto-generated if omitted). */
  tabId?: string;
  /** Lease TTL in milliseconds (heartbeat renews at TTL/3; defaults to DEFAULT_LEASE_TTL_MS). */
  leaseTtlMs?: number;
  /** Preloaded in-memory packs (for unit testing or instant hydration without reopening IDB). */
  preloaded?: OfflineLoadedRelease;
}

export interface MutashabihatPhraseSummary {
  phraseId: number;
  sourceVerseKey: string;
  sourcePage: number;
  surahNumber: number;
  surahName: string;
  occurrencesCount: number;
  ayahsCount: number;
  isApproved: boolean;
}

export interface ExtendedOfflineMushafProvider extends MushafDataProvider {
  readonly kind: "offline-indexeddb";
  getLeaseTabId(): string;
  getPinnedReleaseId(): Promise<string>;
  getRawManifestV2(): Promise<ManifestV2>;
  getRadioCatalog(): Promise<RadioCatalogPackV2 | null>;
  getSourceAttribution(): Promise<SourceAttributionPackV2>;
  getMutashabihatPack(): Promise<MutashabihatPackV2 | null>;
  getMutashabihatPhraseSummaries(): Promise<MutashabihatPhraseSummary[]>;
  dispose(): Promise<void>;
}

export function extractFontAssetUrlsFromManifest(
  manifest: ManifestV2,
  contentBaseUrl: string = "/content-v2",
): MushafFontAssetUrls {
  const base = contentBaseUrl.replace(/\/+$/, "");
  const fontPack = manifest.packs.find((p) => p.id === "font-assets");
  const byId = new Map<string, string>();
  if (fontPack) {
    for (const art of fontPack.artifacts) {
      byId.set(art.id, `${base}/${art.path}`);
    }
  }
  return {
    digitalKhattV2: byId.get("digitalKhattV2") ?? "",
    uthmanicHafsV22: byId.get("uthmanicHafsV22") ?? "",
    surahHeader: byId.get("surahHeader") ?? "",
    juzHeader: byId.get("juzHeader") ?? "",
  };
}

/**
 * Deterministically reconstruct a single `ReaderPageData` from compact Schema-V2 packs.
 * Pure, synchronous, zero network calls.
 */
export function reconstructReaderPage(
  loaded: OfflineLoadedRelease,
  pageNumber: number,
): ReaderPageData {
  const { core, hafs, dk, layout, mutashabihat, indexes } = loaded;
  const p = Math.max(1, Math.min(layout.totalPages, Math.floor(pageNumber)));
  const pageTuple = layout.pages[p - 1];
  if (!pageTuple || pageTuple[0] !== p) {
    throw new Error(`Page ${p} not found in MushafLayoutPackV2.`);
  }

  const [, firstG, lastG, primaryJuz, primaryHizb, primaryRub, compactLines] = pageTuple;
  const surahByNum = new Map(core.surahs.map((s) => [s.n, s]));

  // Build local token index -> ayah index lookup strictly for ayahs on this page!
  const pageAyahIndices = indexes.pageToAyahIndices[p] ?? [];
  const tokenToAyahTuple = new Map<number, { ayahIdx: number; tuple: QuranCorePackV2["ayahs"][number] }>();
  for (const ayahIdx of pageAyahIndices) {
    const tup = core.ayahs[ayahIdx - 1];
    for (let g = tup[3]; g <= tup[4]; g++) {
      tokenToAyahTuple.set(g, { ayahIdx, tuple: tup });
    }
  }

  const lines: ReaderLine[] = [];
  const seenSurahs = new Map<number, { number: number; nameArabic: string; headerLigature: string | null }>();

  for (const ln of compactLines) {
    const lineNum = ln[0];
    const lineTypeCode = ln[1];
    const isCentered = ln[2] === 1;

    if (lineTypeCode === 1) {
      const sNum = ln[3];
      const surah = surahByNum.get(sNum);
      if (!surah) throw new Error(`Unknown Surah ${sNum} on page ${p} line ${lineNum}`);
      seenSurahs.set(sNum, {
        number: surah.n,
        nameArabic: surah.nameArabic,
        headerLigature: surah.headerLigature,
      });
      lines.push({
        n: lineNum,
        t: "surah_name",
        c: isCentered,
        surahNumber: surah.n,
        surahName: surah.nameArabic,
        headerLigature: surah.headerLigature,
      });
    } else if (lineTypeCode === 2) {
      lines.push({
        n: lineNum,
        t: "basmallah",
        c: isCentered,
        text: layout.basmallahText,
      });
    } else {
      const lineFirstG = ln[3];
      const lineLastG = ln[4];
      const tokens: ReaderToken[] = [];
      for (let g = lineFirstG; g <= lineLastG; g++) {
        const ref = tokenToAyahTuple.get(g);
        if (!ref) {
          throw new Error(`Token g=${g} on page ${p} line ${lineNum} not mapped to an ayah.`);
        }
        const [sNum, numInSurah, semanticWords, ayahFirstG] = ref.tuple;
        const pos = g - ayahFirstG + 1;
        const kind: "w" | "e" = pos <= semanticWords ? "w" : "e";
        const vk = `${sNum}:${numInSurah}`;
        if (!seenSurahs.has(sNum)) {
          const surah = surahByNum.get(sNum)!;
          seenSurahs.set(sNum, {
            number: surah.n,
            nameArabic: surah.nameArabic,
            headerLigature: surah.headerLigature,
          });
        }
        tokens.push({
          g,
          loc: `${vk}:${pos}`,
          vk,
          s: sNum,
          a: numInSurah,
          w: pos,
          k: kind,
          h: hafs.tokens[g - 1],
          d: dk.tokens[g - 1],
        });
      }
      lines.push({
        n: lineNum,
        t: "ayah",
        c: isCentered,
        tokens,
      });
    }
  }

  const ayahsMeta: ReaderAyahMeta[] = [];
  const mutashabihatByVk: Record<string, MutashabihatSpan[]> = {};
  const quarantinedByVk: Record<string, QuarantinedMutashabihat[]> = {};
  const phraseById = new Map(mutashabihat.phrases.map((ph) => [ph.id, ph]));

  for (const ayahIdx of pageAyahIndices) {
    const tup = core.ayahs[ayahIdx - 1];
    const [sNum, numInSurah, semanticWords, ayahFirstG, ayahLastG, juz, hizb, rub, manzil, ruku, sajdaNum, sajdaType] =
      tup;
    const surah = surahByNum.get(sNum)!;
    const vk = `${sNum}:${numInSurah}`;
    ayahsMeta.push({
      verseKey: vk,
      legacyVersePk: `S${sNum}V${numInSurah}`,
      surahNumber: sNum,
      surahName: surah.nameArabic,
      numberInSurah: numInSurah,
      numberInCorpus: ayahIdx,
      semanticWordsCount: semanticWords,
      juz,
      hizb,
      rub,
      manzil,
      ruku,
      sajdaNumber: sajdaNum,
      sajdaType,
      startsOnPage: firstG !== null ? ayahFirstG >= firstG : true,
      endsOnPage: lastG !== null ? ayahLastG <= lastG : true,
    });

    const pIds = indexes.ayahToPhraseIds[ayahIdx];
    if (pIds && pIds.length > 0) {
      const spans: MutashabihatSpan[] = [];
      for (const pid of pIds) {
        const ph = phraseById.get(pid);
        if (!ph) continue;
        for (const occ of ph.occs) {
          if (occ[1] !== ayahIdx) continue;
          spans.push({
            phraseId: ph.id,
            phrasePublicId: ph.publicId,
            occurrenceId: occ[0],
            wordFrom: occ[2],
            wordTo: occ[3],
            startGlobalIndex: occ[4],
            endGlobalIndex: occ[5],
            reviewStatus: occ[6],
            approvalSource: occ[7],
            matchKind: occ[8],
            isApproved: occ[6] === "approved" && ph.isApproved,
            belongsToBlockedSourcePhrase: ph.srcBlocked,
          });
        }
      }
      if (spans.length > 0) mutashabihatByVk[vk] = spans;
    }

    const qList = indexes.ayahToQuarantined[ayahIdx];
    if (qList && qList.length > 0) {
      quarantinedByVk[vk] = qList.map((q) => ({
        phraseId: q[1],
        wordFrom: q[2],
        wordTo: q[3],
        reviewStatus: q[4],
        matchKind: q[5],
        isExactDuplicate: q[6],
        anomalyFlags: q[7],
      }));
    }
  }

  return {
    page: p,
    lineCount: compactLines.length,
    isOpeningPage: (p === 1 || p === 2) && compactLines.length === 8,
    juz: primaryJuz,
    hizb: primaryHizb,
    rub: primaryRub,
    juzLigature: primaryJuz !== null ? (core.juzLigatures[String(primaryJuz)] ?? null) : null,
    surahs: Array.from(seenSurahs.values()),
    ayahs: ayahsMeta,
    lines,
    mutashabihat: mutashabihatByVk,
    quarantinedMutashabihat: quarantinedByVk,
  };
}

/**
 * Deterministically reconstruct `MutashabihatPhraseDetail` (including exact QPC Hafs snippets)
 * without duplicating ayah text inside the Mutashabihat pack.
 */
export function reconstructMutashabihatPhrase(
  loaded: OfflineLoadedRelease,
  phraseId: number,
): MutashabihatPhraseDetail | null {
  const { core, hafs, mutashabihat, indexes } = loaded;
  const ph = mutashabihat.phrases.find((p) => p.id === phraseId);
  if (!ph) return null;

  const surahByNum = new Map(core.surahs.map((s) => [s.n, s]));

  const ayahWords = (ayahIdx: number): string[] => {
    const tup = core.ayahs[ayahIdx - 1];
    const firstG = tup[3];
    const semanticCount = tup[2];
    const words: string[] = [];
    for (let i = 0; i < semanticCount; i++) {
      words.push(hafs.tokens[firstG + i - 1]);
    }
    return words;
  };

  let sourceText: string | null = null;
  if (ph.srcValid && !ph.srcBlocked) {
    const words = ayahWords(ph.srcAyahIdx);
    sourceText = words.slice(ph.srcFrom - 1, ph.srcTo).join(" ");
  }

  const srcTup = core.ayahs[ph.srcAyahIdx - 1];
  const srcVk = `${srcTup[0]}:${srcTup[1]}`;

  const surahSet = new Set<number>();
  const vkSet = new Set<string>();
  const occs = ph.occs.map((o) => {
    const ayahIdx = o[1];
    const tup = core.ayahs[ayahIdx - 1];
    const sNum = tup[0];
    const numInSurah = tup[1];
    const vk = `${sNum}:${numInSurah}`;
    const surah = surahByNum.get(sNum)!;
    surahSet.add(sNum);
    vkSet.add(vk);

    const words = ayahWords(ayahIdx);
    const wf = o[2] - 1;
    const wt = o[3];
    return {
      occurrenceId: o[0],
      verseKey: vk,
      legacyVersePk: `S${sNum}V${numInSurah}`,
      surahNumber: sNum,
      surahName: surah.nameArabic,
      numberInSurah: numInSurah,
      page: indexes.ayahStartPage[ayahIdx] || 1,
      wordFrom: o[2],
      wordTo: o[3],
      startGlobalIndex: o[4],
      endGlobalIndex: o[5],
      reviewStatus: o[6],
      approvalSource: o[7],
      matchKind: o[8],
      isSourceAyah: o[9],
      beforeText: words.slice(0, wf).join(" "),
      matchText: words.slice(wf, wt).join(" "),
      afterText: words.slice(wt).join(" "),
    };
  });

  return {
    phraseId: ph.id,
    phrasePublicId: ph.publicId,
    sourceVerseKey: srcVk,
    sourcePage: indexes.ayahStartPage[ph.srcAyahIdx] || 1,
    sourceWordFrom: ph.srcFrom,
    sourceWordTo: ph.srcTo,
    sourceRangeValid: ph.srcValid,
    sourceHighlightBlocked: ph.srcBlocked,
    sourceText,
    sourceInExportedOccurrences: ph.srcInOccs,
    reviewStatus: ph.status,
    approvalSource: ph.approval,
    isApproved: ph.isApproved,
    occurrencesCount: occs.length,
    surahsCount: surahSet.size,
    ayahsCount: vkSet.size,
    occurrences: occs,
  };
}

export function buildReaderNavigation(loaded: OfflineLoadedRelease): ReaderNavigation {
  const { core, layout, indexes } = loaded;
  const surahByNum = new Map(core.surahs.map((s) => [s.n, s]));

  const surahs: SurahNavItem[] = core.surahs.map((s) => {
    const bounds = indexes.surahPageBounds[s.n] ?? [1, 1];
    return {
      number: s.n,
      nameArabic: s.nameArabic,
      nameSimple: s.nameSimple,
      nameTransliterated: s.nameTransliterated,
      revelationPlace: s.revelationPlace,
      versesCount: s.versesCount,
      bismillahPre: s.bismillahPre,
      startPage: bounds[0],
      endPage: bounds[1],
      headerLigature: s.headerLigature,
    };
  });

  const mapDivs = (list: QuranCorePackV2["divisions"]["juz"], isJuz: boolean): DivisionNavItem[] =>
    list.map(([num, surahRel, firstIdx, lastIdx, vCount]) => {
      const fa = core.ayahs[firstIdx - 1];
      const la = core.ayahs[lastIdx - 1];
      const surah = surahByNum.get(fa[0])!;
      return {
        number: num,
        surahRelativeNumber: surahRel,
        firstVerseKey: `${fa[0]}:${fa[1]}`,
        firstLegacyVersePk: `S${fa[0]}V${fa[1]}`,
        lastVerseKey: `${la[0]}:${la[1]}`,
        surahNumber: fa[0],
        surahName: surah.nameArabic,
        versesCount: vCount,
        page: indexes.ayahStartPage[firstIdx] || 1,
        juzLigature: isJuz ? (core.juzLigatures[String(num)] ?? null) : null,
      };
    });

  const sajdas: SajdaNavItem[] = core.sajdas.map(([sNum, ayahIdx, sType]) => {
    const a = core.ayahs[ayahIdx - 1];
    const surah = surahByNum.get(a[0])!;
    return {
      number: sNum,
      sajdaType: sType,
      verseKey: `${a[0]}:${a[1]}`,
      legacyVersePk: `S${a[0]}V${a[1]}`,
      surahNumber: a[0],
      surahName: surah.nameArabic,
      numberInSurah: a[1],
      page: indexes.ayahStartPage[ayahIdx] || 1,
    };
  });

  const pages: PageNavItem[] = layout.pages.map(([pageNum, , , pJuz, pHizb, pRub, pLines]) => {
    const aIndices = indexes.pageToAyahIndices[pageNum] ?? [];
    const firstA = aIndices.length > 0 ? core.ayahs[aIndices[0] - 1] : null;
    const lastA = aIndices.length > 0 ? core.ayahs[aIndices[aIndices.length - 1] - 1] : null;
    const sNums: number[] = [];
    for (const ai of aIndices) {
      const sn = core.ayahs[ai - 1][0];
      if (!sNums.includes(sn)) sNums.push(sn);
    }
    return {
      page: pageNum,
      lines: pLines.length,
      juz: pJuz,
      hizb: pHizb,
      rub: pRub,
      firstVerseKey: firstA ? `${firstA[0]}:${firstA[1]}` : null,
      lastVerseKey: lastA ? `${lastA[0]}:${lastA[1]}` : null,
      surahs: sNums,
      juzLigature: pJuz !== null ? (core.juzLigatures[String(pJuz)] ?? null) : null,
    };
  });

  const ayahToPage: Record<string, number> = {};
  for (let i = 0; i < core.ayahs.length; i++) {
    const a = core.ayahs[i];
    ayahToPage[`${a[0]}:${a[1]}`] = indexes.ayahStartPage[i + 1] || 1;
  }

  return {
    editionCode: layout.editionCode,
    layoutVersion: layout.layoutVersion,
    totalPages: layout.totalPages,
    surahs,
    juz: mapDivs(core.divisions.juz, true),
    hizb: mapDivs(core.divisions.hizb, false),
    rub: mapDivs(core.divisions.rub, false),
    manzil: mapDivs(core.divisions.manzil, false),
    ruku: mapDivs(core.divisions.ruku, false),
    sajdas,
    pages,
    ayahToPage,
  };
}

export function buildReaderManifest(loaded: OfflineLoadedRelease): ReaderManifest {
  const { manifest, layout, mutashabihat, renderProfiles, attribution } = loaded;
  const profiles: ReaderRenderProfileMeta[] = renderProfiles.profiles.map((p) => ({
    code: p.code,
    version: p.version,
    displayName: p.displayName,
    readingMode: p.readingMode,
    renderingEngine: p.renderingEngine,
    algorithmVersion: p.algorithmVersion,
    scriptCode: p.scriptCode,
    scriptVersion: p.scriptVersion,
    encodingKind: p.encodingKind,
    layoutVersion: p.layoutVersion,
    fontPackCode: p.fontPackCode,
    fontPackVersion: p.fontPackVersion,
    isPrivateResearchOnly: p.isPrivateResearchOnly,
    distributionEligible: p.distributionEligible,
    profileSha256: p.profileSha256,
    rendererConfig: p.rendererConfig,
  }));

  return {
    contractSchema: manifest.compatibility.readerContractVersion,
    corpusCode: manifest.corpusCode,
    editionCode: layout.editionCode,
    editionNameArabic: layout.editionNameArabic,
    editionNameEnglish: layout.editionNameEnglish,
    layoutVersion: layout.layoutVersion,
    layoutContentSha256: layout.layoutContentSha256,
    totalPages: layout.totalPages,
    totalLines: layout.totalLines,
    coveredTokens: layout.coveredTokens,
    visibility: mutashabihat.visibility,
    containsPrivatePreviewData: manifest.containsPrivatePreviewData,
    includesQpcV2Research: false,
    excludedAssets: renderProfiles.excludedAssets,
    surah1HeaderFallback: renderProfiles.surah1HeaderFallback,
    renderProfiles: profiles,
    navigationSha256: manifest.packs.find((p) => p.id === "quran-core")?.packSha256 ?? "",
    mutashabihatSha256: mutashabihat.relationshipSha256,
    attribution: {
      releaseId: manifest.releaseId,
      titleArabic: attribution.titleArabic,
      resourceCount: attribution.resources.length,
    },
  };
}

declare const __FATHAKER_CLIENT_MODE__: string;
const DEFAULT_PROVIDER_CLIENT_MODE: ClientMode =
  typeof __FATHAKER_CLIENT_MODE__ !== "undefined" && __FATHAKER_CLIENT_MODE__ === "private_development"
    ? "private_development"
    : "production";

export async function loadPinnedReleaseFromIndexedDB(
  options: {
    dbName?: string;
    contentBaseUrl?: string;
    releaseId?: string;
    clientMode?: ClientMode;
    trustRoots?: readonly TrustRootKey[];
  } = {},
): Promise<OfflineLoadedRelease> {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const baseUrl = options.contentBaseUrl ?? "/content-v2";
  const targetReleaseId = options.releaseId ?? (await getMeta<string>("activeReleaseId", dbName));
  if (!targetReleaseId) {
    throw new Error("لا يوجد إصدار مثبّت ومفعّل للمكتبة في IndexedDB.");
  }

  const relRec = await getRelease(targetReleaseId, dbName);
  if (!relRec) {
    throw new Error(`Release '${targetReleaseId}' metadata missing in IndexedDB.`);
  }

  // Authenticate stored manifest against pinned Ed25519 trust roots BEFORE trusting any pack digest.
  // Never default trustDomain from untrusted stored manifest data.
  const effectiveMode: ClientMode = options.clientMode ?? DEFAULT_PROVIDER_CLIENT_MODE;
  const effectiveRoots = options.trustRoots ?? getPinnedTrustRoots(effectiveMode);
  if (!relRec.manifestSignature) {
    throw new Error(`Release '${targetReleaseId}' is missing its detached Ed25519 manifestSignature.`);
  }
  const canonicalManifestBytes = canonicalJsonBytesStrict(relRec.manifest);
  const actualManifestSha = await sha256Hex(canonicalManifestBytes);
  if (actualManifestSha !== relRec.manifestSha256) {
    throw new Error(`Stored manifest SHA-256 tampering detected for release '${targetReleaseId}'.`);
  }
  await verifyDetachedSignature(canonicalManifestBytes, relRec.manifestSignature, {
    expectedTrustDomain: effectiveMode,
    expectedArtifactType: "manifest",
    expectedSubject: `releases/${targetReleaseId}/manifest.json`,
    trustRoots: effectiveRoots,
  });
  const verifiedManifest = await validateManifestForClient(relRec.manifest, {
    clientMode: effectiveMode,
    expectedReleaseId: targetReleaseId,
  });

  // Single-read verification-to-use: each pack is read ONCE from IndexedDB, cryptographically
  // verified against the authenticated manifest, and returned directly in memory with ZERO
  // secondary reads.
  const [core, hafs, dk, layout, mutashabihat, renderProfiles, attribution] = await Promise.all([
    loadVerifiedReleasePack<QuranCorePackV2>(verifiedManifest, "quran-core", { dbName }),
    loadVerifiedReleasePack<QuranScriptPackV2>(verifiedManifest, "quran-script-qpc-hafs", { dbName }),
    loadVerifiedReleasePack<QuranScriptPackV2>(verifiedManifest, "quran-script-digital-khatt-v2", { dbName }),
    loadVerifiedReleasePack<MushafLayoutPackV2>(verifiedManifest, "mushaf-layout-1421h", { dbName }),
    loadVerifiedReleasePack<MutashabihatPackV2>(verifiedManifest, "mutashabihat", { dbName }),
    loadVerifiedReleasePack<RenderProfilesPackV2>(verifiedManifest, "render-profiles", { dbName }),
    loadVerifiedReleasePack<SourceAttributionPackV2>(verifiedManifest, "source-attribution", { dbName }),
  ]);

  // Derive navigation/Mutashabihat lookup indexes deterministically from the exact verified packs
  // in memory rather than trusting an unauthenticated secondary read from IndexedDB.
  const indexes = buildPreparedReleaseIndexes(targetReleaseId, core, layout, mutashabihat);

  let radioCatalog: RadioCatalogPackV2 | null = null;
  const radioMeta = verifiedManifest.packs.find((p) => p.id === "radio-catalog");
  if (radioMeta) {
    if (radioMeta.required) {
      radioCatalog = await loadVerifiedReleasePack<RadioCatalogPackV2>(verifiedManifest, "radio-catalog", { dbName });
    } else {
      radioCatalog = await loadVerifiedReleasePack<RadioCatalogPackV2>(verifiedManifest, "radio-catalog", { dbName }).catch(() => null);
    }
  }

  return {
    releaseId: targetReleaseId,
    manifest: verifiedManifest,
    core,
    hafs,
    dk,
    layout,
    mutashabihat,
    renderProfiles,
    radioCatalog,
    attribution,
    indexes,
    fontUrls: extractFontAssetUrlsFromManifest(verifiedManifest, baseUrl),
  };
}

export function createOfflineMushafDataProvider(
  options: OfflineMushafProviderOptions = {},
): ExtendedOfflineMushafProvider {
  const dbName = options.dbName ?? DEFAULT_V2_DB_NAME;
  const tabId = options.tabId ?? `reader-${Math.random().toString(36).slice(2, 10)}`;
  const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  let loadedPromise: Promise<OfflineLoadedRelease> | null = options.preloaded
    ? Promise.resolve(options.preloaded)
    : null;
  let cachedFontUrls: MushafFontAssetUrls = options.preloaded?.fontUrls ?? {
    digitalKhattV2: "",
    uthmanicHafsV22: "",
    surahHeader: "",
    juzHeader: "",
  };
  let cachedManifest: ReaderManifest | null = null;
  let cachedNavigation: ReaderNavigation | null = null;
  const pageCache = new Map<number, ReaderPageData>();
  const phraseCache = new Map<number, MutashabihatPhraseDetail | null>();
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let activeLeasedReleaseId: string | null = null;
  let releaseWebLock: (() => void) | null = null;
  let hasHeldWebLock = false;
  let disposed = false;

  const onPageUnload = () => {
    releaseWebLock?.();
    releaseWebLock = null;
    if (activeLeasedReleaseId && typeof indexedDB !== "undefined") {
      void updateClientLease(tabId, null, dbName, leaseTtlMs).catch(() => {});
    }
  };

  async function acquireLeaseWebLock(): Promise<boolean> {
    if (
      disposed ||
      typeof navigator === "undefined" ||
      typeof navigator.locks?.request !== "function"
    ) {
      return false;
    }
    if (hasHeldWebLock) return true;
    const lockName = formatClientLeaseLockName(dbName, tabId);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      void navigator.locks
        .request(lockName, { mode: "exclusive" }, () => {
          hasHeldWebLock = true;
          if (!settled) {
            settled = true;
            resolve(true);
          }
          return new Promise<void>((release) => {
            if (disposed) {
              hasHeldWebLock = false;
              release();
              return;
            }
            releaseWebLock = () => {
              hasHeldWebLock = false;
              release();
            };
          });
        })
        .catch(() => {
          hasHeldWebLock = false;
          if (!settled) {
            settled = true;
            resolve(false);
          }
        });
    });
  }

  function startLeaseHeartbeat(releaseId: string): void {
    if (disposed || typeof indexedDB === "undefined") return;
    activeLeasedReleaseId = releaseId;
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    const intervalMs = Math.max(250, Math.floor(leaseTtlMs / 3));
    heartbeatTimer = setInterval(() => {
      if (disposed || !activeLeasedReleaseId) return;
      void updateClientLease(tabId, activeLeasedReleaseId, dbName, leaseTtlMs, hasHeldWebLock).catch(
        () => {},
      );
    }, intervalMs);
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageUnload);
      window.addEventListener("beforeunload", onPageUnload);
    }
  }

  function stopLeaseHeartbeat(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    releaseWebLock?.();
    releaseWebLock = null;
    hasHeldWebLock = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", onPageUnload);
      window.removeEventListener("beforeunload", onPageUnload);
    }
    activeLeasedReleaseId = null;
  }

  async function ensureLoaded(): Promise<OfflineLoadedRelease> {
    if (!loadedPromise) {
      loadedPromise = loadPinnedReleaseFromIndexedDB({
        dbName,
        contentBaseUrl: options.contentBaseUrl,
        releaseId: options.releaseId,
        clientMode: options.clientMode,
        trustRoots: options.trustRoots,
      }).then(async (loaded) => {
        cachedFontUrls = loaded.fontUrls;
        if (!disposed && typeof indexedDB !== "undefined") {
          const locked = await acquireLeaseWebLock();
          await updateClientLease(tabId, loaded.releaseId, dbName, leaseTtlMs, locked).catch(() => {});
          startLeaseHeartbeat(loaded.releaseId);
        }
        return loaded;
      });
    }
    const loaded = await loadedPromise;
    loadedSync = loaded;
    cachedFontUrls = loaded.fontUrls;
    return loaded;
  }

  let loadedSync: OfflineLoadedRelease | null = options.preloaded ?? null;

  return {
    kind: "offline-indexeddb",

    getLeaseTabId(): string {
      return tabId;
    },

    getCachedManifest(): ReaderManifest | null {
      if (!cachedManifest && loadedSync) cachedManifest = buildReaderManifest(loadedSync);
      return cachedManifest;
    },

    getCachedNavigation(): ReaderNavigation | null {
      if (!cachedNavigation && loadedSync) cachedNavigation = buildReaderNavigation(loadedSync);
      return cachedNavigation;
    },

    getCachedPage(pageNumber: number): ReaderPageData | null {
      if (!loadedSync) return null;
      const p = Math.max(1, Math.min(loadedSync.layout.totalPages, Math.floor(pageNumber)));
      let page = pageCache.get(p);
      if (!page) {
        page = reconstructReaderPage(loadedSync, p);
        pageCache.set(p, page);
      }
      return page;
    },

    async getManifest(): Promise<ReaderManifest> {
      const loaded = await ensureLoaded();
      if (!cachedManifest) cachedManifest = buildReaderManifest(loaded);
      return cachedManifest;
    },

    async getNavigation(): Promise<ReaderNavigation> {
      const loaded = await ensureLoaded();
      if (!cachedNavigation) cachedNavigation = buildReaderNavigation(loaded);
      return cachedNavigation;
    },

    async getPage(pageNumber: number): Promise<ReaderPageData> {
      const loaded = await ensureLoaded();
      const p = Math.max(1, Math.min(loaded.layout.totalPages, Math.floor(pageNumber)));
      let page = pageCache.get(p);
      if (!page) {
        page = reconstructReaderPage(loaded, p);
        pageCache.set(p, page);
      }
      return page;
    },

    async getMutashabihatPhrase(phraseId: number): Promise<MutashabihatPhraseDetail | null> {
      const loaded = await ensureLoaded();
      if (!phraseCache.has(phraseId)) {
        phraseCache.set(phraseId, reconstructMutashabihatPhrase(loaded, phraseId));
      }
      return phraseCache.get(phraseId) ?? null;
    },

    getFontAssetUrls(): MushafFontAssetUrls {
      return cachedFontUrls;
    },

    async getPinnedReleaseId(): Promise<string> {
      return (await ensureLoaded()).releaseId;
    },

    async getRawManifestV2(): Promise<ManifestV2> {
      return (await ensureLoaded()).manifest;
    },

    async getRadioCatalog(): Promise<RadioCatalogPackV2 | null> {
      return (await ensureLoaded()).radioCatalog;
    },

    async getSourceAttribution(): Promise<SourceAttributionPackV2> {
      return (await ensureLoaded()).attribution;
    },

    async getMutashabihatPack(): Promise<MutashabihatPackV2 | null> {
      return (await ensureLoaded()).mutashabihat;
    },

    async getMutashabihatPhraseSummaries(): Promise<MutashabihatPhraseSummary[]> {
      const loaded = await ensureLoaded();
      const mut = loaded.mutashabihat;
      if (!mut || !mut.phrases.length) return [];
      if (!cachedNavigation) cachedNavigation = buildReaderNavigation(loaded);
      const surahNames = new Map(
        loaded.core.surahs.map((s) => [s.n, s.nameArabic]),
      );
      return mut.phrases.map((p) => {
        const srcAyah = loaded.core.ayahs[p.srcAyahIdx - 1];
        const surahNumber = srcAyah ? srcAyah[0] : 1;
        const numberInSurah = srcAyah ? srcAyah[1] : 1;
        const sourceVerseKey = `${surahNumber}:${numberInSurah}`;
        const sourcePage = cachedNavigation!.ayahToPage[sourceVerseKey] ?? 1;
        const distinctAyahs = new Set(p.occs.map((o) => o[1]));
        return {
          phraseId: p.id,
          sourceVerseKey,
          sourcePage,
          surahNumber,
          surahName: surahNames.get(surahNumber) ?? `سورة ${surahNumber}`,
          occurrencesCount: p.occs.length,
          ayahsCount: distinctAyahs.size,
          isApproved: p.isApproved,
        };
      });
    },

    async dispose(): Promise<void> {
      disposed = true;
      stopLeaseHeartbeat();
      if (typeof indexedDB !== "undefined") {
        await updateClientLease(tabId, null, dbName, leaseTtlMs).catch(() => {});
      }
    },
  };
}
