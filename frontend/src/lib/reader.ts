import type { Catalog, Verse } from "./catalog";
import { play } from "./playback";
export const digits = (n: number) =>
  String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[+d]);
export function listen(book: Catalog, verses: Verse[]) {
  const tracks = verses.flatMap((v) => {
    const url = book.firstAudio.get(v.id);
    return url
      ? [
          {
            url,
            key: "verse-" + v.id,
            title:
              book.surahs.get(v.surah_id) +
              " · آية " +
              digits(v.number_in_surah),
          },
        ]
      : [];
  });
  play(tracks);
}
export function segments(book: Catalog, v: Verse, show: boolean) {
  if (!show) return [{ text: v.verse, phrase: undefined }];
  const spans = book.data.occurrences
    .filter((o) => o.verse_id === v.id && book.confirmed.has(o.id))
    .sort((a, b) => b.word_to - b.word_from - (a.word_to - a.word_from));
  const groups: { text: string; phrase: number | undefined }[] = [];
  for (const [i, word] of v.verse.split(" ").entries()) {
    const id = spans.find(
      (s) => s.word_from <= i + 1 && s.word_to >= i + 1,
    )?.phrase_id;
    const last = groups.at(-1);
    if (last && last.phrase === id) last.text += " " + word;
    else groups.push({ text: (i ? " " : "") + word, phrase: id });
  }
  return groups;
}

export function verseLink(v:Verse){return "/verses/mushaf/#page="+v.page+"&ayah="+v.verse_pk;}
