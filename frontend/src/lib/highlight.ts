// Only paint complete words. The original result can also match inside a word.
export function highlights(display: string, plain: string, query: string) {
  if (!query) return [{ text: display, kind: "" }];
  const omitMarks = (text: string) => text.replace(/\p{M}/gu, "");
  const aligned = omitMarks(display) === plain;
  const ranges: {start:number; end:number; kind:string}[] = [];
  const words = [...display.matchAll(/\S+/gu)];
  const boundaries = new Set(words.map(w => w.index + w[0].length));
  for (const word of words) {
    const start = word.index;
    const end = start + query.length;
    if (boundaries.has(end) && display.startsWith(query, start)) {
      ranges.push({start,end,kind:"exact"});
    } else if (aligned && omitMarks(query) === query) {
      // A removed mark maps to the preceding display grapheme. Only accept
      // a projected end at a complete display word, including trailing marks.
      let end = start;
      for (const unit of display.slice(start)) {
        end += unit.length;
        if (!boundaries.has(end)) continue;
        const prefix = omitMarks(display.slice(start,end));
        if (prefix === query) ranges.push({start,end,kind:"normalized"});
        if (prefix.length >= query.length || !query.startsWith(prefix)) break;
      }
    }
  }
  const parts = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start < cursor) continue;
    if (r.start > cursor) parts.push({text:display.slice(cursor,r.start),kind:""});
    parts.push({text:display.slice(r.start,r.end),kind:r.kind});
    cursor=r.end;
  }
  if (cursor < display.length) parts.push({text:display.slice(cursor),kind:""});
  return parts;
}
