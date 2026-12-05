import references from "../../../shared/contracts/v1/references.json" with { type: "json" };
import type { Library } from "./contracts.generated";

export function checkReferences(library: Library) {
  const rows: Record<string, { id: number }[]> = library;
  const ids = new Map<string, Set<number>>();
  for (const [name, entries] of Object.entries(rows)) {
    const keys = new Set(entries.map((row) => row.id));
    if (keys.size !== entries.length) throw Error("معرف مكرر");
    ids.set(name, keys);
  }
  for (const [name, fields] of Object.entries(references)) {
    for (const [field, target] of Object.entries(fields)) {
      const keys = ids.get(target)!;
      for (const row of rows[name]) {
        if (!keys.has((row as Record<string, number>)[field]))
          throw Error("مرجع غير صالح");
      }
    }
  }
  if (
    new Set(library.verses.map((v) => v.verse_pk)).size !==
      library.verses.length ||
    library.verses.some(
      (row, i) =>
        i > 0 && row.number_in_quran <= library.verses[i - 1].number_in_quran,
    )
  )
    throw Error("ترتيب السجلات غير صالح");
}
