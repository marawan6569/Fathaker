import { verifyPages, verifyQueries } from "./corpus-checks.mjs";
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
  const counts = await p.evaluate(verifyPages, book.verses);
  assert.deepEqual(counts,{pages:604,verses:6236,surahHeadings:114});
  await p.goto(origin + "/verses/search/");
  await p.locator("#search-text").fill("م");
  await p.locator("#search-btn").click();
  await p.waitForFunction(
    () => Number(document.querySelector("#results")?.dataset.count) > 0,
  );
  const w = p.workers()[0];
  // Use a new worker instance so results are checked via the public message boundary.
  const count = await p.evaluate(
    verifyQueries,
    { url: w.url(), cases: oracle },
  );
  console.log(JSON.stringify({ ...counts, offlineOrderedComparisons: count }));
} finally {
  await browser.close();
}
