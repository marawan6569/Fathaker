import type { Library } from "./contracts.generated";
export type Mode = "contains" | "prefix" | "suffix";
export type Query = {
  text: string;
  mode: Mode;
  surah?: number;
  page?: number;
  range?: [number, number];
  phrase?: number;
};
export function find(library: Library, query: Query) {
  const text = query.text.trim();
  const matches = (s: string) =>
    query.mode === "prefix"
      ? s.startsWith(text)
      : query.mode === "suffix"
        ? s.endsWith(text)
        : s.includes(text);
  const phraseIds =
    query.phrase === undefined
      ? undefined
      : new Set(
          library.occurrences
            .filter((o) => o.phrase_id === query.phrase)
            .map((o) => o.verse_id),
        );
  return library.verses.filter(
    (row) =>
      (!query.surah || query.surah === row.surah_id) &&
      (!query.page || query.page === row.page) &&
      (!query.range ||
        (row.number_in_quran >= Math.min(...query.range) &&
          row.number_in_quran <= Math.max(...query.range))) &&
      (!phraseIds || phraseIds.has(row.id)) &&
      (text
        ? matches(row.verse) || matches(row.verse_without_tashkeel)
        : !!(query.surah || query.page || query.range || phraseIds)),
  );
}
