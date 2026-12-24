/**
 * What the search has to answer, computed here from the same packs that the website installs, and a corpus of
 * neutral words that is large enough to page through. Its searches have many ayahs in common, as in the Quran.
 */
import fs from "node:fs";
import path from "node:path";
import { buildPreparedReleaseIndexes } from "../../src/lib/v2/db.ts";
import { normalizeUthmaniFolded, searchV2Corpus } from "../../src/lib/v2/search.ts";

/** Every ayah of the neutral corpus has three of these. The first words are frequent, the last ones rare. */
const WORDS = ["نهر", "جبل", "قلم", "شجر", "مطر", "طريق", "جسر", "مصباح"];
const SIZE = 240;
const PAGES = 6;

/** For `packMutator` of `buildSyntheticRepo`: these ayahs, each a list of words, evenly on so many surahs and pages. */
export const corpusOf = (texts, { surahs = 1, pages = 1 } = {}) => (packs) => {
  const [perSurah, perPage] = [texts.length / surahs, texts.length / pages];
  const numbers = texts.map((_, i) => (i % perSurah) + 1);
  const tokens = texts.flatMap((words, i) => [...words, String(numbers[i]).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d])]);
  let end = 0;
  const spans = texts.map((words) => [end + 1, (end += words.length + 1)]);
  const divisions = [[1, null, 1, texts.length, texts.length]];
  const core = packs["quran-core"];
  Object.assign(core.corpus, { surahCount: surahs, ayahCount: texts.length, tokenCount: end, semanticWordCount: end - texts.length });
  core.surahs = Array.from({ length: surahs }, (_, i) => {
    const name = surahs === 1 ? core.surahs[0].nameArabic : `سورة اختبار ${i + 1}`;
    return { ...core.surahs[0], n: i + 1, nameArabic: name, nameWithoutTashkeel: name, revelationOrder: i + 1, versesCount: perSurah };
  });
  core.ayahs = texts.map((words, i) => [Math.floor(i / perSurah) + 1, numbers[i], words.length, ...spans[i], 1, 1, 1, 1, 1, null, ""]);
  core.divisions = Object.fromEntries(Object.keys(core.divisions).map((name) => [name, divisions]));
  for (const id of ["quran-script-qpc-hafs", "quran-script-digital-khatt-v2"]) Object.assign(packs[id], { tokens, tokenCount: end });
  const layout = Array.from({ length: pages }, (_, p) => [spans[p * perPage][0], spans[(p + 1) * perPage - 1][1]]).map(([a, b], p) => [p + 1, a, b, 1, 1, 1, [[1, 0, 1, a, b]]]);
  Object.assign(packs["mushaf-layout-1421h"], { totalPages: pages, totalLines: pages, coveredTokens: end, pages: layout });
  const lines = texts.map((words) => words.join(" "));
  Object.assign(packs["quran-search"], { ayahCount: texts.length, uthmaniNoTashkeel: lines, uthmaniFoldedByAlgorithm: { "norm-v1": lines.map((line) => normalizeUthmaniFolded(line)) } });
};

/** Two surahs of 120 ayahs on six pages. */
export function wideCorpus(packs) {
  let state = 7;
  const next = (n) => (state = (state * 48271) % 2147483647) % n;
  const texts = Array.from({ length: SIZE }, () => {
    const left = [...WORDS];
    return Array.from({ length: 3 }, () => left.splice(Math.min(next(left.length), next(left.length)), 1)[0]);
  });
  texts[SIZE - 1] = ["نهر", "وحيد", "جبل"]; // one search with a single result
  corpusOf(texts, { surahs: 2, pages: PAGES })(packs);
}

/** `total` and `rows`, the verse keys, of every search in the release that `channel` of this repository points to. */
export function searchOracle(repo, channel = "channels/private-dev.json") {
  const json = (file) => JSON.parse(fs.readFileSync(path.join(repo, file), "utf8"));
  const manifest = json(json(channel).manifestPath);
  const pack = (id) => json(manifest.packs.find((entry) => entry.id === id).artifacts[0].path);
  const [core, hafs, search, layout, mutashabihat] = ["quran-core", "quran-script-qpc-hafs", "quran-search", "mushaf-layout-1421h", "mutashabihat"].map(pack);
  const { releaseId } = manifest;
  const dataset = { releaseId, core, hafs, search, mutashabihat, indexes: buildPreparedReleaseIndexes(releaseId, core, layout, mutashabihat) };
  const known = new Map();
  return {
    dataset,
    /** As the worker answers it. */
    answer: (query) => searchV2Corpus(dataset, query),
    find(text, options = {}) {
      const key = JSON.stringify([text, options]);
      if (!known.has(key)) {
        const { total, hits } = searchV2Corpus(dataset, { text, ...options, offset: 0, limit: 10_000 });
        known.set(key, { total, rows: hits.map(({ verseKey }) => verseKey) });
      }
      return known.get(key);
    },
  };
}
