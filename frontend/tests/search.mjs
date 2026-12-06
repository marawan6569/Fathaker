import test from "node:test";
import assert from "node:assert/strict";
import corpus from "../../shared/contracts/v1/neutral.json" with { type: "json" };
import { find } from "../src/lib/search.ts";
test("ordered stable database keys across both original representations", () => {
  for (const [text, mode, expected] of [
    ["مكتب", "contains", [17, 42]],
    ["مكتب", "prefix", [17]],
    ["مكتب", "suffix", [42]],
    ["مَكْتَب", "contains", [17]],
    ["", "contains", []],
  ])
    assert.deepEqual(
      find(corpus, { text, mode }).map((r) => r.id),
      expected,
    );
});

import { checkReferences } from "../src/lib/integrity.ts";
test("reject missing references and duplicate verse IDs before activation", () => {
  checkReferences(corpus);
  const broken = structuredClone(corpus);
  broken.verses[0].surah_id = 999;
  assert.throws(() => checkReferences(broken));
  assert.throws(() =>
    checkReferences({
      ...corpus,
      verses: [corpus.verses[0], corpus.verses[0]],
    }),
  );
});

import { highlights } from "../src/lib/highlight.ts";
test("safe literal and aligned highlights retain every display code point", () => {
  for (const [display, plain, q, kinds] of [
    ["باب باب", "باب باب", "باب", ["exact", "exact"]],
    ["بَابٌ بَابٌ", "باب باب", "باب", ["normalized", "normalized"]],
    ["بَابٌ", "شيء", "باب", []],
    ["بَابٌ", "باب", "ب", []],
    ["باب طويل", "باب طويل", "باب طويل", ["exact"]],
    ["بَابٌ", "باب", "بَابٌ", ["exact"]],
  ]) {
    const spans = highlights(display, plain, q);
    assert.equal(spans.map((s) => s.text).join(""), display);
    assert.deepEqual(
      spans.filter((s) => s.kind).map((s) => s.kind),
      kinds,
    );
  }
});
