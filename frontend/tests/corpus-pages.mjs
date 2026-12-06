// Opt-in on the loopback private preview. Compare all rendered pages against the export.
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
const origin = new URL(process.env.PREVIEW_ORIGIN).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
const manifest = await (await fetch(origin + "/content/manifest.json")).json();
assert.equal(manifest.source, "local-snapshot");
const book = await (
  await fetch(origin + "/content/" + manifest.sha256 + ".json")
).json();
const oracle = JSON.parse(fs.readFileSync(process.env.ORACLE_FILE));
const browser = await chromium.launch({
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
try {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto(origin + "/verses/mushaf/");
  await p
    .locator("#status[data-ready=true]")
    .waitFor({ state: "attached", timeout: 90000 });
  await ctx.setOffline(true);
  const counts = await p.evaluate(async (verses) => {
    const wait = () => new Promise((r) => requestAnimationFrame(r));
    let total = 0,
      headings = 0;
    for (let i = 1; i <= 604; i++) {
      const rows = verses.filter((v) => v.page === i);
      const input = document.querySelector("#page-input");
      input.value = i;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      const started = performance.now();
      while (!document.getElementById(rows[0].verse_pk)) {
        if (performance.now() - started > 3000)
          throw Error("Navigation timeout on " + i);
        await wait();
      }
      const elements = [...document.querySelectorAll(".mushaf-verse-text")];
      if (
        elements.length !== rows.length ||
        elements.some(
          (e, j) =>
            e.id !== rows[j].verse_pk ||
            Number(e.dataset.verse) !== rows[j].id ||
            e.textContent !== rows[j].verse,
        )
      )
        throw Error("Verse mismatch on " + i);
      const banners = document.querySelectorAll(
        ".mushaf-surah-name-banner",
      ).length;
      if (banners !== rows.filter((v) => v.number_in_surah === 1).length)
        throw Error("Heading mismatch on " + i);
      total += elements.length;
      headings += banners;
    }
    return { pages: 604, verses: total, surahHeadings: headings };
  }, book.verses);
  await p.goto(origin + "/verses/search/");
  await p.locator("#search-text").fill("م");
  await p.locator("#search-btn").click();
  await p.waitForFunction(
    () => Number(document.querySelector("#results")?.dataset.count) > 0,
  );
  const w = p.workers()[0];
  // Use a new worker instance so results are checked via the public message boundary.
  const count = await p.evaluate(
    async ({ url, cases }) => {
      const worker = new Worker(url, { type: "module" });
      try {
        for (const [seq, { query, ids }] of cases.entries()) {
          const result = await new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => resolve(data);
            worker.onerror = (e) => reject(Error(e.message));
            worker.postMessage({ seq, query });
          });
          if (
            result.seq !== seq ||
            result.ids.length !== ids.length ||
            result.ids.some((v, i) => v !== ids[i])
          )
            throw Error("Offline oracle " + seq);
        }
        return cases.length;
      } finally {
        worker.terminate();
      }
    },
    { url: w.url(), cases: oracle },
  );
  console.log(JSON.stringify({ ...counts, offlineOrderedComparisons: count }));
} finally {
  await browser.close();
}
