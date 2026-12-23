/** Live radio logic that needs neither a browser nor storage. The rest is in v2-radio-sync.mjs. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { radioApiBase } from "../scripts/radio-api.mjs";
import { isPrecachedSitePath } from "../scripts/v2-product-site.mjs";
import { mergeRadio, parseLiveCatalog } from "../src/lib/v2/radioLive.ts";
import { cleanPending, EMPTY_RADIO_STATE, takeBatch } from "../src/lib/v2/radioQueue.ts";
import { retryAfterMs, retryDelay } from "../src/lib/v2/radioSync.ts";

const station = (id, extra = {}) => ({
  id, name: `إذاعة ${id}`, slug: `إذاعة-${id}`, description: "", streamUrl: `https://Qurango.net/radio/${id}`, image: `radio/${id}.png`,
  thumbUrl: `https://img.test/${id}-t.webp`, artworkUrl: null, rank: id, viewsCount: 100 * id, likesCount: id, tagIds: [], ...extra,
});
const catalog = (stations, tags = []) => ({ schema: 1, revision: "0".repeat(32), stations, tags });
const parse = (data) => parseLiveCatalog(JSON.stringify(data));

test("a live catalog is used whole or not at all", () => {
  const good = catalog([station(1, { tagIds: [7] }), station(2, { image: null, streamUrl: null, thumbUrl: null })], [{ id: 7, name: "و", slug: "w" }]);
  assert.deepEqual(parse(good), good);
  assert.deepEqual(parse(catalog([])), catalog([]), "every station can be disabled");
  assert.ok(parse({ ...good, added: 1, stations: [station(1, { later: true })] }), "new fields do not break old readers");
  for (const [label, bad] of Object.entries({
    "stations missing": { schema: 1, revision: "0".repeat(32), tags: [] },
    "another schema": { ...good, schema: 2 },
    "repeated ID": catalog([station(1), station(1, { slug: "x" })]),
    "repeated slug": catalog([station(1), station(2, { slug: "إذاعة-1" })]),
    "unknown tag": catalog([station(1, { tagIds: [9] })]),
    "negative count": catalog([station(1, { viewsCount: -1 })]),
    "text count": catalog([station(1, { likesCount: "5" })]),
    "slug with a path": catalog([station(1, { slug: "../x" })]),
    "missing field": catalog([{ id: 1, name: "x" }]),
    ...Object.fromEntries(["http://a.test/x", "javascript:alert(1)", "https://user:pw@a.test/", "https://a.test/a b", "//a.test/x", "data:audio/mp3,x"]
      .map((url) => [url, catalog([station(1, { streamUrl: url })])])),
    "script as artwork": catalog([station(1, { thumbUrl: "javascript:alert(1)" })]),
    "not an object": [],
    nothing: null,
  })) assert.equal(parse(bad), null, label);
  for (const text of ["", "<!doctype html><title>404</title>", JSON.stringify(good).slice(0, -5)]) assert.equal(parseLiveCatalog(text), null);
});

const signed = {
  schema: 2, packId: "radio-catalog", catalogRevision: "r", offlineStreamNotice: "x",
  stations: [1, 2, 3].map((id) => ({ id, name: `قديم ${id}`, slug: `إذاعة-${id}`, image: `radio/${id}.png`, rank: id, viewsCount: 10 * id, likesCount: id })),
  categories: [{ id: 5, name: "تصنيف", rank: 1 }],
  stationCategories: [1, 3].map((radioId) => ({ categoryId: 5, radioId, rank: 1 })),
  tags: [{ id: 1, name: "قديم", slug: "q" }], stationTags: [{ radioId: 1, tagId: 1 }], navigation: [],
};
const media = { revision: "m", audio: { 9: "https://a.test/9.mp3" }, stations: {
  1: { url: "https://old.test/1", description: "قديم", thumb: "/local-media/1-thumb.webp", artwork: "/local-media/1-artwork.webp" },
  2: { url: "https://old.test/2", thumb: "/local-media/2-thumb.webp" },
} };

test("without live data the signed catalog is shown, with local counts added", () => {
  const { radio, media: shown } = mergeRadio(signed, media, EMPTY_RADIO_STATE);
  assert.deepEqual([radio, shown], [signed, media]);
  const offline = mergeRadio(signed, media, { ...EMPTY_RADIO_STATE, pending: { views: { 1: 5 }, likes: [1] } });
  assert.deepEqual(offline.radio.stations.map((s) => [s.viewsCount, s.likesCount]), [[15, 2], [20, 2], [30, 3]]);
  assert.equal(signed.stations[0].viewsCount, 10, "the signed pack itself is never changed");
});

test("live data adds, updates and removes stations and keeps what only the signed catalog has", () => {
  const live = catalog([
    station(1, { name: "اسم جديد", tagIds: [7] }),
    station(2, { image: "radio/other.png", streamUrl: null }),
    station(4),
  ], [{ id: 7, name: "وسم", slug: "w" }]);
  const { radio, media: shown } = mergeRadio(signed, media, {
    catalog: { data: live, checkedAt: 0 },
    counters: { 1: { views: 100, likes: 1 }, 4: { views: 400, likes: 4 } },
    pending: { views: { 1: 2, 4: 1 }, likes: [4] },
    queued: 4,
  });
  assert.deepEqual(radio.stations.map((s) => [s.id, s.name, s.viewsCount, s.likesCount]), [
    [1, "اسم جديد", 102, 1],
    [2, "إذاعة 2", 200, 2],
    [4, "إذاعة 4", 401, 5],
  ]);
  assert.deepEqual(radio.categories, signed.categories);
  assert.deepEqual(radio.stationCategories, [{ categoryId: 5, radioId: 1, rank: 1 }], "a removed station leaves its category");
  assert.deepEqual([radio.tags, radio.stationTags], [live.tags, [{ radioId: 1, tagId: 7 }]]);
  assert.deepEqual(shown.stations[1], { url: "https://Qurango.net/radio/1", description: "", thumb: "/local-media/1-thumb.webp", artwork: "/local-media/1-artwork.webp" });
  assert.deepEqual(shown.stations[2], { url: undefined, description: "", thumb: "https://img.test/2-t.webp", artwork: undefined }, "new image, so the bundled one is outdated");
  assert.equal(shown.stations[3], undefined);
  assert.equal(shown.audio, media.audio);
  const none = mergeRadio(signed, media, { ...EMPTY_RADIO_STATE, catalog: { data: catalog([]), checkedAt: 0 } });
  assert.deepEqual([none.radio.stations, none.radio.stationCategories, none.media.stations], [[], [], {}], "all disabled");
});

test("retry delays grow, stay bounded, vary and never beat Retry-After", () => {
  const steps = [1, 2, 3, 4, 10, 1000].map((n) => [retryDelay(n, null, 0), retryDelay(n, null, 1)]);
  assert.deepEqual(steps, [[1000, 2000], [2000, 4000], [4000, 8000], [8000, 16000], [450_000, 900_000], [450_000, 900_000]]);
  for (const random of [0, 0.5, 1]) assert.ok(retryDelay(1, 60_000, random) >= 60_000);
  assert.ok(retryDelay(1, 1e12, 1) <= 3_610_000, "an absurd Retry-After is capped");
  assert.deepEqual(["7", " 0 ", null, "soon", new Date(5000).toUTCString(), new Date(0).toUTCString()].map((h) => retryAfterMs(h, 1000)), [7000, 0, null, null, 4000, 0]);
});

test("damaged pending counts are left out, and the rest is sent in bounded parts", () => {
  const stored = {
    views: { 1: 5, 7: 250, 0: 1, "-3": 1, "1.5": 1, "01": 1, x: 1, __proto__x: 2, 9007199254740993: 1, 20: 0, 21: -1, 22: 1.5, 23: "4", 24: null, 25: NaN, 26: Infinity, 27: 1e9, 28: Number.MAX_SAFE_INTEGER, 29: 2 ** 53 },
    likes: [1, 1, 7, "7", 0, -1, 1.5, null, {}],
  };
  assert.deepEqual(cleanPending(stored), { views: { 1: 5, 7: 250, 27: 1e9, 28: Number.MAX_SAFE_INTEGER }, likes: [1, 7] });
  for (const nothing of [undefined, null, 5, "x", [], {}, { views: [], likes: {} }, { views: "x" }]) assert.deepEqual(cleanPending(nothing), { views: {}, likes: [] });
  assert.deepEqual(takeBatch(cleanPending(stored)), { views: { 1: 5, 7: 100, 27: 100, 28: 100 }, likes: [1, 7] });
  const many = { views: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, 1])), likes: Array.from({ length: 40 }, (_, i) => i + 1) };
  const batch = takeBatch(many);
  assert.deepEqual([Object.keys(batch.views).length, batch.likes.length], [10, 40]);
  assert.deepEqual(takeBatch(many, 1), { views: {}, likes: [1] });
  const turns = { views: { 3: 500, 5: 1, 9: 200 }, likes: [] };
  assert.deepEqual([0, 3, 5, 9, 4].map((last) => Object.keys(takeBatch(turns, 2, last).views)), [["3", "5"], ["5", "9"], ["3", "9"], ["3", "5"], ["5", "9"]]);
});

test("a build names its API exactly, and plain http only for a local private server", () => {
  for (const mode of ["production", "private_development"]) {
    assert.deepEqual([undefined, "", "off", "same-origin", "https://api.example.org", "https://api.example.org:8443"].map((v) => radioApiBase(v, mode)),
      ["", "", "", "/radio/api/", "https://api.example.org/radio/api/", "https://api.example.org:8443/radio/api/"]);
    for (const bad of ["*", "https://*", "https://a.test/", "https://a.test/path", "https://u:p@a.test", "http://a.test", "http://10.0.2.2:8000", "a.test", "//a.test", "true"]) {
      assert.throws(() => radioApiBase(bad, mode), /RADIO_API_INVALID/, `${mode} ${bad}`);
    }
  }
  assert.equal(radioApiBase("http://127.0.0.1:8000", "private_development"), "http://127.0.0.1:8000/radio/api/");
  assert.throws(() => radioApiBase("http://127.0.0.1:8000", "production"), /RADIO_API_INVALID/);
});

test("the station shell is a precached page, and only at its own path", () => {
  assert.deepEqual(["station-shell.html", "radio/station-shell.html", "other-shell.html"].map(isPrecachedSitePath), [true, false, false]);
});
