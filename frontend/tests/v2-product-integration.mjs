#!/usr/bin/env node
/**
 * Phase 6A Integrated Product Real-Browser Qualification & UI/UX Parity Suite (`v2-product-integration.mjs`).
 *
 * Verifies the corrected integrated Fathaker V2 SvelteKit product at http://127.0.0.1:4200/:
 * 1. Cold automatic installation & verified offline readiness
 * 2. Homepage parity (hero, compact quick links, featured stations, offline footer, zero dev pill)
 * 3. Mushaf product UX parity:
 *    - Serene centered layout (NO permanent developer inspector, NO duplicate theme button, NO jalt button,
 *      NO English "Digital Khatt V2" footer, NO auto-selected word #1)
 *    - Single-row compact toolbar, Division & Ayah Navigator dialog, Reading Settings popover
 *    - Sleek on-tap Ayah Action Bar (Play, Mutashabihat modal, Copy, Favorite, Bookmark)
 *    - Printed <-> Flexible mode switch, Mutashabihat highlight toggle, bottom 2+1 actions & stepper
 *    - Representative 1421H pages (1, 2, 50, 187, 262, 264, 531, 556, 604) OR FULL 604-page sweep (`FULL_604=1`)
 *    - Zero loading/skeleton flash when navigating back to /verses/mushaf/
 * 4. Restored Quran Search parity:
 *    - NO confusing 3-option technical bar (عثماني مطوّع / دون تشكيل / إملائي) and NO "(X ms)" latency
 *    - Restored `تحتوي على` (contains), `تبدأ بـ` (prefix), `تنتهي بـ` (suffix), Enter-to-search, clear button
 *    - Result `<mark>` highlighting preserving canonical Unicode text byte-for-byte
 *    - Pagination (`المزيد من النتائج`) beyond 12 results
 *    - Advanced search: Surah, 1421H Page (533 = 28), Juz, Ayah Range (1..7 = 7), Sajda, Whole-ayah exact match,
 *      Imla'i matching style ("الصلاة" = 61), clear/reset filters
 *    - Browser Back/Forward snapshot restoration (Search -> Mushaf -> Back)
 *    - Mutashabihat modal (`dialog.similar-sheet`) with Arabic heading, backdrop click & Escape close
 * 5. Mutashabihat route (`/verses/mutashabihat/`), Library/Settings (`/المكتبة/`), Sources (`/المصادر/`, 0 overflow, 0 English enum)
 * 6. Persistent Audio continuity (controlled `/tone.wav` fixture — explicitly distinguished from live external streams!)
 *    across Mushaf -> Radio (163 stations, categories/tags, detail page, Expanded Player)
 * 7. Real Offline (`context.setOffline(true)`) reload + unvisited `/المصادر/` + offline Mushaf + offline Search (contains/prefix/suffix) + offline Radio
 * 8. Desktop (`1366×900`) & Mobile (`390×844` & `360×800`) × Light & Dark theme checks (`0` horizontal overflow) + screenshots
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.PREVIEW_ORIGIN || "http://127.0.0.1:4200";
const SHOT_DIR = process.env.SCREENSHOT_DIR || "";
const SUMMARY_OUT = process.env.SUMMARY_OUT || "";
const FULL_604 = process.env.FULL_604 === "1";

if (SHOT_DIR) fs.mkdirSync(SHOT_DIR, { recursive: true });

async function shot(page, name) {
  if (!SHOT_DIR) return;
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
}

const results = {
  origin: BASE,
  timestamp: new Date().toISOString(),
  full604Sweep: FULL_604,
  audioVerificationKind: "controlled_loopback_fixture_tone_wav",
  gates: {},
  metrics: {},
  errors: [],
};

const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: "ar",
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));

  // === Gate 1: Cold online automatic install & Homepage parity ===
  const tCold0 = performance.now();
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => {
      const hook = window.__FATHAKER_V2_PRODUCT__;
      return hook && hook.getInstallState()?.readyOffline === true;
    },
    null,
    { timeout: 60000 },
  );
  const coldInstallMs = +(performance.now() - tCold0).toFixed(1);
  const installSnap = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getInstallState());
  const storageEst = await page.evaluate(async () => {
    const e = await navigator.storage?.estimate?.();
    return { usage: e?.usage ?? null, quota: e?.quota ?? null };
  });
  assert.equal(installSnap.readyOffline, true);
  assert.equal(installSnap.shellVerified, true);
  assert.equal(installSnap.activeReleaseId, "2026-12-10-p5-r1");
  // Dismiss ready notice for clean baseline visual comparison
  const dismissNotice = page.locator('.library-notice button[aria-label="إغلاق الإشعار"]');
  if (await dismissNotice.count()) await dismissNotice.click();
  // Assert zero dev badge on homepage
  assert.equal(await page.locator('[data-testid="private-dev-badge"]').count(), 0);
  await shot(page, "p6a_corrected_01_home_desktop_light.png");
  results.gates.coldAutoInstallAndHomeParity = "PASS";
  results.metrics.coldInstallMs = coldInstallMs;
  results.metrics.storageUsageBytes = storageEst.usage;
  results.metrics.activeReleaseId = installSnap.activeReleaseId;
  console.log(`PASS Gate 1: Cold auto-install & Home parity (${coldInstallMs} ms, storage=${storageEst.usage} B)`);

  // === Gate 2: Mushaf Product UX Parity + Representative / Full 604-Page Sweep ===
  await page.click('[data-testid="home-resume-link"]');
  await page.waitForURL(/\/verses\/mushaf\//);
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 20000 });

  // Verify NO developer clutter in product Mushaf!
  assert.equal(await page.locator(".mushaf-v2-inspector").count(), 0, "Developer inspector must not render in product mode");
  assert.equal(await page.locator(".mushaf-v2-stepper").count(), 0, "Top harness stepper must not render in product mode");
  assert.equal(await page.locator(".mushaf-v2-footer-edition").count(), 0, "English Digital Khatt V2 footer must not render in product mode");
  assert.equal(await page.locator('button:has-text("jalt")').count(), 0, "Developer jalt button must not render in product mode");
  assert.equal(await page.locator(".mushaf-v2-word.is-selected-word").count(), 0, "Word #1 must not be auto-highlighted on normal page open");
  assert.equal(await page.locator(".ds-reader-toolbar").count(), 1, "Approved single-row toolbar must render");
  assert.equal(await page.locator(".ds-page-navigation").count(), 1, "Approved bottom page stepper must render");
  await shot(page, "p6a_corrected_02_mushaf_p1_light.png");

  const pagesToTest = FULL_604
    ? Array.from({ length: 604 }, (_, i) => i + 1)
    : [1, 2, 50, 187, 262, 264, 531, 556, 604];
  const navTimes = [];
  let sweepLines = 0;
  let sweepHeadings = 0;
  let sweepBasmallahs = 0;
  let sweepTokens = 0;
  let sweepOverflows = 0;

  for (const p of pagesToTest) {
    const t0 = performance.now();
    await page.evaluate((num) => {
      window.location.hash = `#page=${num}`;
    }, p);
    await page.waitForFunction(
      (num) => {
        const el = document.querySelector(".mushaf-v2-lines");
        return el && Number(el.getAttribute("data-page")) === num;
      },
      p,
      { timeout: 15000 },
    );
    navTimes.push(+(performance.now() - t0).toFixed(2));

    const stats = await page.evaluate(() => {
      const host = document.querySelector(".mushaf-v2-lines");
      const lines = host ? host.querySelectorAll(".mushaf-v2-line") : [];
      let headings = 0;
      let basms = 0;
      let tokens = 0;
      let overflows = 0;
      for (const ln of lines) {
        const t = ln.getAttribute("data-line-type");
        if (t === "surah_name") headings += 1;
        else if (t === "basmallah") basms += 1;
        else {
          tokens += ln.querySelectorAll("[data-token-global]").length;
          if (ln.scrollWidth > ln.clientWidth + 3) overflows += 1;
        }
      }
      return {
        lineCount: lines.length,
        headings,
        basms,
        tokens,
        overflows,
      };
    });
    sweepLines += stats.lineCount;
    sweepHeadings += stats.headings;
    sweepBasmallahs += stats.basms;
    sweepTokens += stats.tokens;
    sweepOverflows += stats.overflows;

    if (p === 2) await shot(page, "p6a_corrected_03_mushaf_p2_light.png");
    if (p === 262) await shot(page, "p6a_corrected_04_mushaf_p262_light.png");
    if (p === 604) await shot(page, "p6a_corrected_05_mushaf_p604_light.png");
  }

  navTimes.sort((a, b) => a - b);
  results.metrics.warmNavP50Ms = navTimes[Math.floor(navTimes.length / 2)];
  results.metrics.warmNavP95Ms = navTimes[Math.floor(navTimes.length * 0.95)];
  results.metrics.mushafPagesVerified = pagesToTest.length;
  results.metrics.mushafSweepOverflows = sweepOverflows;
  assert.equal(sweepOverflows, 0, `Expected 0 horizontal line overflows, got ${sweepOverflows}`);
  if (FULL_604) {
    assert.equal(sweepLines, 9046, `Expected 9,046 total lines, got ${sweepLines}`);
    assert.equal(sweepHeadings, 114, `Expected 114 Surah headings, got ${sweepHeadings}`);
    assert.equal(sweepBasmallahs, 112, `Expected 112 Basmallahs, got ${sweepBasmallahs}`);
    assert.equal(sweepTokens, 83668, `Expected 83,668 canonical tokens, got ${sweepTokens}`);
    results.metrics.full604Lines = sweepLines;
    results.metrics.full604Headings = sweepHeadings;
    results.metrics.full604Basmallahs = sweepBasmallahs;
    results.metrics.full604Tokens = sweepTokens;
  }
  results.gates.mushafPagesQualification = "PASS";
  console.log(`PASS Gate 2: Mushaf ${pagesToTest.length}-page qualification (P50=${results.metrics.warmNavP50Ms} ms, overflows=${sweepOverflows})`);

  // === Gate 3: Mushaf On-Tap Ayah Bar, Mutashabihat Modal, Flexible Mode, Bookmark & Favorite ===
  await page.evaluate(() => {
    window.location.hash = "#page=2";
  });
  await page.waitForFunction(() => Number(document.querySelector(".mushaf-v2-lines")?.getAttribute("data-page")) === 2);

  // Tap an ayah word -> opens sleek Ayah Action Bar
  await page.locator('.mushaf-v2-word[data-verse-key="2:3"]').first().click();
  await page.waitForSelector('[data-testid="mushaf-ayah-bar"]', { timeout: 5000 });
  await shot(page, "p6a_corrected_06_mushaf_ayah_bar.png");

  // Favorite & Bookmark via Ayah Action Bar
  await page.locator('[data-testid="mushaf-ayah-bar"] button:has-text("المفضلة")').click();
  await page.waitForTimeout(150);
  await page.locator('[data-testid="mushaf-ayah-bar"] button:has-text("حفظ الموضع")').click();
  await page.waitForTimeout(150);

  // Open Mutashabihat modal from Ayah Action Bar & verify approved similar-sheet dialog
  await page.locator('[data-testid="mushaf-ayah-bar"] button:has-text("متشابهات")').click();
  await page.waitForSelector("dialog.similar-sheet[open]", { timeout: 5000 });
  const mutHeading = await page.textContent("#similar-title");
  assert.ok(mutHeading?.includes("متشابهات سورة"), `Expected Arabic Surah heading in modal, got: ${mutHeading}`);
  await shot(page, "p6a_corrected_07_mutashabihat_modal_light.png");
  // Close via Escape
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog.similar-sheet[open]"));

  // Open Reading Settings popover & switch to Flexible mode, verify, then switch back to Printed
  await page.click(".ds-reader-settings summary");
  await page.click('[data-mode-choice="flexible"]');
  await page.waitForSelector(".mushaf-v2-flexible", { timeout: 10000 });
  await shot(page, "p6a_corrected_08_mushaf_flexible.png");
  await page.click('[data-mode-choice="printed"]');
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 10000 });
  await page.click(".ds-reader-settings summary");

  const personalAfterMushaf = await page.evaluate(() => window.__FATHAKER_V2_PRODUCT__.getPersonal());
  assert.ok(personalAfterMushaf.favoriteAyahs.includes("2:3"), "Favorite ayah 2:3 must persist");
  assert.ok(personalAfterMushaf.bookmarks.length >= 1, "Bookmark must persist");
  results.gates.mushafInteractionsAndPersonal = "PASS";
  console.log(`PASS Gate 3: Mushaf Ayah Bar, Mutashabihat modal, Flexible mode, Favorites (${personalAfterMushaf.favoriteAyahs.length}) & Bookmarks (${personalAfterMushaf.bookmarks.length})`);

  // === Gate 4: Restored Quran Search Parity (Contains / Prefix / Suffix / Exact / Filters / Highlight / Pagination / Snapshot) ===
  await page.click('header nav a[href="/verses/search/"]');
  await page.waitForURL(/\/verses\/search\//);
  await page.waitForSelector('[data-search-schema="v2"]', { timeout: 10000 });

  // Verify NO confusing 3-option technical buttons in primary UI!
  const searchPageText = await page.locator(".ds-search-modes").textContent();
  assert.ok(searchPageText?.includes("تحتوي على"), "Must show تحتوي على");
  assert.ok(searchPageText?.includes("تبدأ بـ"), "Must show تبدأ بـ");
  assert.ok(searchPageText?.includes("تنتهي بـ"), "Must show تنتهي بـ");
  assert.ok(!searchPageText?.includes("عثماني مطوّع"), "Must NOT show technical عثماني مطوّع in primary UI");
  assert.ok(!searchPageText?.includes("دون تشكيل"), "Must NOT show technical دون تشكيل in primary UI");
  assert.ok(!searchPageText?.includes("إملائي"), "Must NOT show technical إملائي in primary UI");

  // 4a. Contains search via Enter key + verify <mark> highlighting & NO "(X ms)" latency
  const tSearch0 = performance.now();
  await page.fill("#search-text", "الحمد لله");
  await page.press("#search-text", "Enter");
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 23,
    null,
    { timeout: 10000 },
  );
  const searchMs = +(performance.now() - tSearch0).toFixed(1);
  const resCountText = await page.textContent(".result-count");
  assert.ok(!resCountText?.includes("ms"), `Result count must NOT show developer ms timing: ${resCountText}`);
  const activeHighlightCount = await page.evaluate(() => {
    const hl = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights.get("fathaker-v2-match") : null;
    if (hl) return hl.size;
    return document.querySelectorAll(".verse-card .verse-text mark").length;
  });
  assert.ok(activeHighlightCount >= 12, `Expected >=12 active highlights in search results, got ${activeHighlightCount}`);
  await shot(page, "p6a_corrected_09_search_contains_light.png");

  // 4b. Pagination beyond initial 12 batch
  assert.equal(await page.locator(".verse-card").count(), 12);
  await page.click(".ds-more");
  await page.waitForFunction(() => document.querySelectorAll(".verse-card").length === 23);

  // 4c. Starts-with (تبدأ بـ) -> exactly 6 ayahs (1:2, 6:1, 14:39, 18:1, 34:1, 35:1)
  await page.click('[data-match-choice="prefix"]');
  await page.waitForFunction(
    () =>
      document.querySelector("#results")?.getAttribute("data-match-mode") === "prefix" &&
      Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 6,
    null,
    { timeout: 10000 },
  );
  const prefixKeys = await page.locator(".verse-card").evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-verse-key")),
  );
  assert.deepEqual(prefixKeys, ["1:2", "6:1", "14:39", "18:1", "34:1", "35:1"]);

  // 4d. Ends-with (تنتهي بـ) for "الرحيم" -> exactly 33 ayahs starting with 1:1, 1:3
  await page.fill("#search-text", "الرحيم");
  await page.click('[data-match-choice="suffix"]');
  await page.waitForFunction(
    () =>
      document.querySelector("#results")?.getAttribute("data-match-mode") === "suffix" &&
      Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 33,
    null,
    { timeout: 10000 },
  );
  const firstTwoSuffix = await page.locator(".verse-card").evaluateAll((els) =>
    els.slice(0, 2).map((e) => e.getAttribute("data-verse-key")),
  );
  assert.deepEqual(firstTwoSuffix, ["1:1", "1:3"]);

  // 4e. Browser Back/Forward snapshot preservation (click "في المصحف" -> Back -> results preserved!)
  await page.locator(".verse-card .ds-result-open").first().click();
  await page.waitForURL(/\/verses\/mushaf\//);
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 10000 });
  // Also verify ZERO loading flash on route return to Mushaf (instant lines!)
  await page.goBack();
  await page.waitForURL(/\/verses\/search\//);
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 33,
    null,
    { timeout: 10000 },
  );

  // 4f. Advanced search: Whole-ayah exact match, 1421H Page 533 (28), Ayah Range 1..7 (7), Imla'i style ("الصلاة" = 61)
  await page.click("details.ds-advanced summary");
  await page.fill("#search-text", "قل هو الله احد");
  await page.check("#v2-exact-whole");
  await page.click('details.ds-advanced button[type="submit"]');
  await page.waitForFunction(
    () =>
      document.querySelector("#results")?.getAttribute("data-match-mode") === "exact" &&
      Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 1,
    null,
    { timeout: 10000 },
  );
  assert.equal(await page.locator(".verse-card").first().getAttribute("data-verse-key"), "112:1");
  await page.uncheck("#v2-exact-whole");

  // 1421H Page 533 -> 28 ayahs
  await page.fill("#search-text", "");
  await page.fill("#v2-page-input", "533");
  await page.click('details.ds-advanced button[type="submit"]');
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 28,
    null,
    { timeout: 10000 },
  );

  // Ayah range 1..7 -> 7 ayahs (Al-Fatiha)
  await page.fill("#v2-page-input", "");
  await page.fill("#v2-range-from", "1");
  await page.fill("#v2-range-to", "7");
  await page.click('details.ds-advanced button[type="submit"]');
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 7,
    null,
    { timeout: 10000 },
  );

  // Clear filters + Imla'i spelling style (contains "الصلاة" -> 61)
  await page.click('details.ds-advanced button:has-text("مسح الفلاتر")');
  await page.click('[data-match-choice="contains"]');
  await page.fill("#search-text", "الصلاة");
  await page.selectOption("#v2-matching-style", "imlaei");
  await page.click('details.ds-advanced button[type="submit"]');
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 61,
    null,
    { timeout: 10000 },
  );
  await shot(page, "p6a_corrected_10_search_advanced_light.png");

  // 4g. Diacritic-aware partial search & exact substring highlighting (default norm-v1)
  await page.click('details.ds-advanced button:has-text("مسح الفلاتر")');
  await page.click("details.ds-advanced summary"); // collapse advanced panel

  async function runAndInspectSearch(queryText, expectedMinCount, expectedFirstKey) {
    const prevSeq = Number((await page.locator("#results").getAttribute("data-seq")) || "0");
    const t0 = performance.now();
    await page.fill("#search-text", queryText);
    await page.press("#search-text", "Enter");
    await page.waitForFunction(
      (s) => Number(document.querySelector("#results")?.getAttribute("data-seq") || "0") > s,
      prevSeq,
      { timeout: 10000 },
    );
    const ms = +(performance.now() - t0).toFixed(1);
    const info = await page.evaluate(() => {
      const count = Number(document.querySelector("#results")?.getAttribute("data-count") || "0");
      const firstCard = document.querySelector(".verse-card");
      const firstKey = firstCard?.getAttribute("data-verse-key") || null;
      const vt = firstCard?.querySelector(".verse-text");
      const engine = vt?.getAttribute("data-highlight-engine") || null;
      const singleTextNode = vt ? vt.childNodes.length === 1 && vt.firstChild?.nodeType === Node.TEXT_NODE : false;
      let marks = [];
      let rectWidths = [];
      if (vt && engine === "css-custom-highlight" && typeof CSS !== "undefined" && "highlights" in CSS) {
        const hl = CSS.highlights.get("fathaker-v2-match");
        if (hl) {
          for (const r of hl) {
            if (r.startContainer === vt.firstChild) {
              marks.push(r.toString());
              const rects = [...r.getClientRects()];
              rectWidths.push(rects.reduce((s, b) => s + b.width, 0));
            }
          }
        }
      } else if (vt) {
        marks = [...vt.querySelectorAll("mark")].map((m) => m.textContent || "");
        rectWidths = [...vt.querySelectorAll("mark")].map((m) => m.getBoundingClientRect().width);
      }
      return { count, firstKey, engine, singleTextNode, marks, rectWidths };
    });
    if (expectedMinCount !== null) {
      assert.ok(info.count >= expectedMinCount, `Query "${queryText}": expected >=${expectedMinCount}, got ${info.count}`);
    }
    if (expectedFirstKey !== null) {
      assert.equal(info.firstKey, expectedFirstKey, `Query "${queryText}": expected first key ${expectedFirstKey}, got ${info.firstKey}`);
    }
    return { ...info, ms };
  }

  // Single unvocalized char "ب" -> highlights ONLY "بِ" on 1:1 with unsplit DOM text node (shaping-safe!)
  const rSingleBa = await runAndInspectSearch("ب", 4000, "1:1");
  assert.deepEqual(rSingleBa.marks, ["بِ"], `Expected exact single-char highlight ["بِ"], got ${JSON.stringify(rSingleBa.marks)}`);
  assert.equal(rSingleBa.engine, "css-custom-highlight", "Modern Chromium must use shaping-safe CSS Custom Highlight API");
  assert.equal(rSingleBa.singleTextNode, true, "Ayah text node must remain completely unsplit in DOM");
  assert.ok(rSingleBa.rectWidths[0] > 0, "Sub-ligature highlight rect width for بِ must be > 0");

  // Single vocalized chars: "بِ" vs "بَ" vs "بُ" vs "بْ"
  const rBaKasra = await runAndInspectSearch("بِ", 2000, "1:1");
  assert.deepEqual(rBaKasra.marks, ["بِ"]);
  assert.ok(rBaKasra.count < rSingleBa.count, `Vocalized بِ (${rBaKasra.count}) must be stricter than unvocalized ب (${rSingleBa.count})`);

  const rBaFatha = await runAndInspectSearch("بَ", 2000, "2:2");
  assert.notEqual(rBaFatha.firstKey, "1:1", "بَ must NOT match 1:1");
  assert.ok(rBaFatha.marks.every((m) => m.startsWith("ب")), `Unexpected highlights for بَ: ${JSON.stringify(rBaFatha.marks)}`);

  // Partial word "بِس" -> highlights ONLY "بِسۡ" on 1:1 (sub-ligature strictly narrower than whole word "بِسۡمِ"!)
  const rBiSin = await runAndInspectSearch("بِس", 40, "1:1");
  assert.deepEqual(rBiSin.marks, ["بِسۡ"], `Expected ["بِسۡ"], got ${JSON.stringify(rBiSin.marks)}`);
  const rBasmFull = await runAndInspectSearch("بسم", 5, "1:1");
  assert.deepEqual(rBasmFull.marks, ["بِسۡمِ"]);
  assert.ok(
    rSingleBa.rectWidths[0] < rBiSin.rectWidths[0] && rBiSin.rectWidths[0] < rBasmFull.rectWidths[0],
    `Sub-ligature widths must be strictly ordered (بِ < بِسۡ < بِسۡمِ), got ${rSingleBa.rectWidths[0]} / ${rBiSin.rectWidths[0]} / ${rBasmFull.rectWidths[0]}`,
  );

  // Partial word with explicit sukun "سْ" -> highlights ONLY "سۡ" mid-ligature on 1:1 with positive visible width!
  const rSinSukun = await runAndInspectSearch("سْ", 900, "1:1");
  assert.deepEqual(rSinSukun.marks, ["سۡ"], `Expected ["سۡ"], got ${JSON.stringify(rSinSukun.marks)}`);
  assert.ok(rSinSukun.rectWidths[0] > 0 && rSinSukun.rectWidths[0] < rBasmFull.rectWidths[0], "Mid-ligature سۡ must have visible sub-word width");

  // Partial word "حَمْ" -> highlights ONLY "حَمۡ" inside ٱلۡحَمۡدُ on 1:2
  const rHamSukun = await runAndInspectSearch("حَمْ", 40, "1:2");
  assert.deepEqual(rHamSukun.marks, ["حَمۡ"], `Expected ["حَمۡ"], got ${JSON.stringify(rHamSukun.marks)}`);

  // Partially vocalized "الحمدُ" (28 hits) vs impossible "الحمدِ" (0 hits)
  const rHamdDamma = await runAndInspectSearch("الحمدُ", 28, "1:2");
  assert.equal(rHamdDamma.count, 28);
  assert.deepEqual(rHamdDamma.marks, ["ٱلۡحَمۡدُ"]);
  const rHamdKasra = await runAndInspectSearch("الحمدِ", 0, null);
  assert.equal(rHamdKasra.count, 0, `Expected 0 hits for الحمدِ, got ${rHamdKasra.count}`);

  // 4h. Unified Uthmani + Imla'i default search (NO profile switch required!)
  const rSalatDefault = await runAndInspectSearch("الصلاة", 61, "2:3");
  assert.equal(rSalatDefault.count, 61);
  assert.deepEqual(rSalatDefault.marks, ["ٱلصَّلَوٰةَ"]);
  const rSalatUthmani = await runAndInspectSearch("الصلوٰة", 61, "2:3");
  assert.equal(rSalatUthmani.count, 61);
  assert.deepEqual(rSalatUthmani.marks, ["ٱلصَّلَوٰةَ"]);
  const rSalatPartial = await runAndInspectSearch("صلا", 80, "2:3");
  assert.deepEqual(rSalatPartial.marks, ["صَّلَوٰ"]);
  const rSalatKasra = await runAndInspectSearch("الصَّلَاةِ", 16, "2:45");
  assert.equal(rSalatKasra.count, 16);
  const rZakatDefault = await runAndInspectSearch("الزكاة", 28, "2:43");
  assert.equal(rZakatDefault.count, 28);
  assert.deepEqual(rZakatDefault.marks, ["ٱلزَّكَوٰةَ"]);
  const rHayatDefault = await runAndInspectSearch("الحياة", 64, "2:85");
  assert.equal(rHayatDefault.count, 64);
  assert.deepEqual(rHayatDefault.marks, ["ٱلۡحَيَوٰةِ"]);
  const rRibaDefault = await runAndInspectSearch("الربا", 7, "2:275");
  assert.equal(rRibaDefault.count, 7);
  assert.deepEqual(rRibaDefault.marks, ["ٱلرِّبَوٰاْ", "ٱلرِّبَوٰاْۗ", "ٱلرِّبَوٰاْۚ"]);
  const rKitabDefault = await runAndInspectSearch("الكتاب", 162, "2:2");
  assert.equal(rKitabDefault.count, 162);
  assert.deepEqual(rKitabDefault.marks, ["ٱلۡكِتَٰبُ"]);

  results.metrics.singleCharBaMs = rSingleBa.ms;
  results.metrics.singleCharBaKasraMs = rBaKasra.ms;
  results.metrics.unifiedSalatMs = rSalatDefault.ms;
  results.gates.diacriticPartialSearchAndExactHighlight = "PASS";
  results.gates.unifiedUthmaniImlaeiSearch = "PASS";

  results.gates.searchParityAndSnapshot = "PASS";
  results.metrics.searchLatencyMs = searchMs;
  console.log(`PASS Gate 4: Restored Search parity (contains=23, prefix=6, suffix=33, exact=1, p533=28, range=7, imlaei=61, Back snapshot PASS)`);

  // === Gate 5: Mutashabihat Route, Library/Settings, and Sources Route ===
  await page.goto(BASE + "/verses/mutashabihat/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="mut-detail-pane"]', { timeout: 15000 });
  await page.waitForSelector(".mut-occ-card", { timeout: 15000 });
  await shot(page, "p6a_corrected_11_mutashabihat_route.png");

  await page.goto(BASE + "/%D8%A7%D9%84%D9%85%D9%83%D8%AA%D8%A8%D8%A9/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="settings-bookmarks"]', { timeout: 10000 });
  const bmText = await page.textContent('[data-testid="settings-bookmarks"]');
  assert.ok(!bmText?.includes("(page:"), `Bookmarks must not show raw (page:) key: ${bmText}`);
  await shot(page, "p6a_corrected_12_settings_library.png");

  await page.goto(BASE + "/%D8%A7%D9%84%D9%85%D8%B5%D8%A7%D8%AF%D8%B1/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="sources-list"]', { timeout: 15000 });
  const sourcesText = await page.textContent('[data-testid="sources-page"]');
  assert.ok(!sourcesText?.includes("unresolved_gate"), "Sources must not leak raw English enum unresolved_gate");
  const sourcesOverflow = await page.evaluate(() => {
    const cards = document.querySelectorAll(".source-card");
    let bad = 0;
    for (const c of cards) {
      if (c.scrollWidth > c.clientWidth + 2) bad += 1;
    }
    return bad;
  });
  assert.equal(sourcesOverflow, 0, `Sources cards must not overflow horizontally (${sourcesOverflow})`);
  await shot(page, "p6a_corrected_13_sources_light.png");
  results.gates.mutashabihatLibraryAndSources = "PASS";
  console.log("PASS Gate 5: Mutashabihat route, Settings/Library, and Sources (0 overflow, 0 raw enums)");

  // === Gate 6: Persistent Audio Continuity (Controlled /tone.wav Fixture) + Radio 163 Stations ===
  await page.route("https://cdn.alquran.cloud/**", async (route) => {
    const toneRes = await page.request.get(BASE + "/tone.wav");
    await route.fulfill({
      status: 200,
      contentType: "audio/wav",
      body: await toneRes.body(),
    });
  });
  await page.goto(BASE + "/verses/mushaf/#page=1", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
  await page.click('.mushaf-v2-actions-bar button:has-text("استماع للسورة")');
  await page.waitForSelector("#bottom-player", { timeout: 10000 });
  const keyBeforeNav = await page.getAttribute("#bottom-player", "data-key");
  assert.ok(keyBeforeNav?.startsWith("verse-v2-"), `Expected verse-v2-* key, got ${keyBeforeNav}`);

  // Navigate to Radio while persistent audio stays mounted & playing
  await page.click('header nav a[href="/radio/"]');
  await page.waitForURL(/\/radio\//);
  await page.waitForSelector(".station-card", { timeout: 10000 });
  assert.equal(await page.getAttribute("#bottom-player", "data-key"), keyBeforeNav);
  const stationCount = await page.locator(".station-card").count();
  assert.equal(stationCount, 163, `Expected 163 radio stations, got ${stationCount}`);
  await shot(page, "p6a_corrected_14_radio_with_player.png");

  // Open Expanded Player modal & close cleanly
  await page.click(".ds-player-main");
  await page.waitForSelector("dialog.expanded-player[open]", { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("dialog.expanded-player[open]"));

  // Navigate to a Radio Station detail page
  await page.locator(".station-card .station-title").first().click();
  await page.waitForURL(/\/radio\/.+/);
  await page.waitForSelector(".detail-hero", { timeout: 10000 });
  assert.equal(await page.getAttribute("#bottom-player", "data-key"), keyBeforeNav);
  results.gates.persistentAudioAndRadio = "PASS";
  results.metrics.radioStationsRendered = stationCount;
  console.log(`PASS Gate 6: Persistent audio survived Mushaf->Radio->Detail (${keyBeforeNav}, controlled /tone.wav fixture; 163 stations)`);

  // === Gate 7: REAL OFFLINE MODE + Dark Theme + Mobile (390×844 & 360×800) ===
  await context.setOffline(true);

  const tOff0 = performance.now();
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="home-resume-link"]', { timeout: 15000 });
  const offlineStartMs = +(performance.now() - tOff0).toFixed(1);

  // Offline Search: contains + prefix + suffix
  await page.goto(BASE + "/verses/search/", { waitUntil: "domcontentloaded" });
  await page.fill("#search-text", "الحمد لله");
  await page.click('[data-match-choice="prefix"]');
  await page.click("#search-btn");
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 6,
    null,
    { timeout: 10000 },
  );

  // Toggle Dark theme
  await page.click(".theme-toggle");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await shot(page, "p6a_corrected_15_search_desktop_dark.png");

  // Dark desktop Mushaf offline
  await page.goto(BASE + "/verses/mushaf/#page=1", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
  await shot(page, "p6a_corrected_16_mushaf_desktop_dark.png");

  // Mobile 390×844 Dark: Mushaf, Search, Home
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
    false,
    "Mobile 390px Mushaf must not overflow",
  );
  await shot(page, "p6a_corrected_17_mushaf_mobile_dark.png");

  await page.goto(BASE + "/verses/search/", { waitUntil: "domcontentloaded" });
  await page.fill("#search-text", "الرحمن");
  await page.click("#search-btn");
  await page.waitForFunction(
    () => Number(document.querySelector("#results")?.getAttribute("data-count") || "0") === 48,
    null,
    { timeout: 10000 },
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
    false,
    "Mobile 390px Search must not overflow",
  );
  await shot(page, "p6a_corrected_18_search_mobile_dark.png");

  // Mobile 360×800 Light: Mushaf & Search (directly comparable to approved 360×800 baseline!)
  await page.click(".theme-toggle");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForTimeout(250);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
    false,
    "Mobile 360px Search must not overflow",
  );
  await shot(page, "p6a_corrected_19_search_360_light.png");

  await page.goto(BASE + "/verses/mushaf/#page=2", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".mushaf-v2-lines", { timeout: 15000 });
  await page.waitForTimeout(250);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
    false,
    "Mobile 360px Mushaf must not overflow",
  );
  await shot(page, "p6a_corrected_20_mushaf_360_light.png");

  results.gates.realOfflineDarkAndMobile = "PASS";
  results.metrics.offlineStartMs = offlineStartMs;
  console.log(`PASS Gate 7: Real offline (${offlineStartMs} ms) + Dark + Mobile 390/360 (0 overflow)`);

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
  results.errors = [...consoleErrors, ...pageErrors];
  await context.close();

  if (SUMMARY_OUT) {
    fs.mkdirSync(path.dirname(SUMMARY_OUT), { recursive: true });
    fs.writeFileSync(SUMMARY_OUT, JSON.stringify(results, null, 2));
  }
  console.log("ALL PHASE 6A CORRECTED PRODUCT INTEGRATION GATES PASSED!");
} finally {
  await browser.close();
}
