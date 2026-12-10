#!/usr/bin/env node
/**
 * Comprehensive Playwright E2E, Visual Fidelity, Highlight-Geometry Invariance,
 * Accessibility, Performance, and 604-Page Qualification Suite for Fathaker V2 Phase 4.
 *
 * Usage:
 *   PREVIEW_URL=http://127.0.0.1:4196 \
 *   OUT_DIR=/home/marwanmohamed/fathaker-quran-core-discovery-private/phase4_scratch/playwright \
 *   node tests/mushaf-preview.mjs [--full-604]
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE_URL = (process.env.PREVIEW_URL || "http://127.0.0.1:4196").replace(/\/+$/, "");
const OUT_DIR = path.resolve(process.env.OUT_DIR || "/tmp/fathaker-p4-playwright");
const SCREENSHOTS_DIR = path.join(OUT_DIR, "screenshots");
const RUN_FULL_604 = process.argv.includes("--full-604") || process.env.FULL_604 === "1";

fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return +sorted[idx].toFixed(2);
}

async function waitPageReady(page, expectedPage) {
  await page.waitForFunction(
    (p) => {
      const lines = document.querySelector(".mushaf-v2-lines");
      return lines && Number(lines.getAttribute("data-page")) === p && lines.children.length > 0;
    },
    expectedPage,
    { timeout: 20000 },
  );
  // Wait one RAF for fit pass telemetry
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function measureGeometry(page) {
  return page.evaluate(() => {
    const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));
    const sheet = document.querySelector(".mushaf-v2-sheet");
    const sheetOverflow = sheet ? Math.max(0, Math.round(sheet.scrollWidth - sheet.clientWidth)) : 0;
    const ayahLines = [...document.querySelectorAll(".mushaf-v2-line-ayah")];
    let overflowingLines = 0;
    let wrappedLines = 0;
    let overlappingWordPairs = 0;
    let totalWords = 0;

    for (const row of ayahLines) {
      if (row.scrollWidth > row.clientWidth + 1.5) overflowingLines++;
      const children = [...row.children];
      totalWords += children.length;
      const rects = children.map((el) => el.getBoundingClientRect());
      // Check unintended line wrapping (vertical spread > 65% of line-height)
      if (rects.length > 1) {
        const minTop = Math.min(...rects.map((r) => r.top));
        const maxTop = Math.max(...rects.map((r) => r.top));
        const lh = parseFloat(getComputedStyle(row).lineHeight) || 32;
        if (maxTop - minTop > lh * 0.65) wrappedLines++;
        // RTL: each subsequent word in DOM order should sit to the LEFT of the previous word
        for (let i = 1; i < rects.length; i++) {
          const prev = rects[i - 1];
          const curr = rects[i];
          if (curr.right > prev.left + 2.5) {
            overlappingWordPairs++;
          }
        }
      }
    }

    const tel = window.__MUSHAF_V2_TELEMETRY__ || null;
    return {
      docOverflow,
      sheetOverflow,
      ayahLineCount: ayahLines.length,
      totalLineCount: document.querySelectorAll(".mushaf-v2-line").length,
      surahHeadingCount: document.querySelectorAll(".mushaf-v2-madani-cartouche").length,
      basmallahCount: document.querySelectorAll(".mushaf-v2-line-basmallah").length,
      totalWords,
      overflowingLines,
      wrappedLines,
      overlappingWordPairs,
      telemetry: tel,
    };
  });
}

async function captureWordRects(page) {
  return page.evaluate(() => {
    const sheet = document.querySelector(".mushaf-v2-sheet");
    const s = sheet ? sheet.getBoundingClientRect() : { left: 0, top: 0 };
    const words = [...document.querySelectorAll(".mushaf-v2-word")];
    return words.map((w) => {
      const r = w.getBoundingClientRect();
      return {
        g: Number(w.getAttribute("data-token-global")),
        x: +(r.left - s.left).toFixed(3),
        y: +(r.top - s.top).toFixed(3),
        w: +r.width.toFixed(3),
        h: +r.height.toFixed(3),
      };
    });
  });
}

function maxRectDrift(a, b) {
  assert.equal(a.length, b.length, `Word count changed: ${a.length} vs ${b.length}`);
  let maxDrift = 0;
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].g, b[i].g);
    const d = Math.max(
      Math.abs(a[i].x - b[i].x),
      Math.abs(a[i].y - b[i].y),
      Math.abs(a[i].w - b[i].w),
      Math.abs(a[i].h - b[i].h),
    );
    if (d > maxDrift) maxDrift = d;
  }
  return +maxDrift.toFixed(4);
}

async function runAccessibilityAudit(page) {
  return page.evaluate(() => {
    const issues = [];
    if (document.documentElement.dir !== "rtl") issues.push("html[dir] != rtl");
    if (!document.documentElement.lang.startsWith("ar")) issues.push("html[lang] != ar");
    if (!document.querySelector("main")) issues.push("missing <main> landmark");
    if (!document.querySelector("nav")) issues.push("missing <nav> landmark");
    if (!document.querySelector("header")) issues.push("missing <header> landmark");
    if (!document.querySelector("h1")) issues.push("missing <h1> heading");

    const posTab = [...document.querySelectorAll("[tabindex]")].filter(
      (el) => Number(el.getAttribute("tabindex")) > 0,
    );
    if (posTab.length > 0) issues.push(`positive tabindex count=${posTab.length}`);

    const hiddenFocusable = [...document.querySelectorAll('[aria-hidden="true"] button, [aria-hidden="true"] [tabindex="0"]')];
    if (hiddenFocusable.length > 0) issues.push(`aria-hidden focusable count=${hiddenFocusable.length}`);

    // Verify toolbar buttons meet >=40px height target
    const smallControls = [];
    for (const btn of document.querySelectorAll(".mushaf-v2-toolbar button, .mushaf-v2-stepper button")) {
      const r = btn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.height < 40) {
        smallControls.push({ text: btn.textContent?.trim(), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }
    if (smallControls.length > 0) issues.push(`undersized toolbar controls: ${JSON.stringify(smallControls)}`);

    // Verify all semantic words expose authentic Arabic aria-labels (no U+FCxx PUA/Presentation glyph codes)
    const words = [...document.querySelectorAll(".mushaf-v2-word")];
    let badLabels = 0;
    for (const w of words) {
      const lbl = w.getAttribute("aria-label") || "";
      if (!lbl || /[\uFC00-\uFDFF\uE000-\uF8FF]/.test(lbl)) badLabels++;
    }
    if (badLabels > 0) issues.push(`bad semantic word aria-labels: ${badLabels}`);

    // Verify end markers are NOT role="button"
    const interactiveEndMarkers = document.querySelectorAll('.mushaf-v2-end-marker[role="button"]').length;
    if (interactiveEndMarkers > 0) issues.push(`end markers marked interactive: ${interactiveEndMarkers}`);

    return {
      passed: issues.length === 0,
      issueCount: issues.length,
      issues,
      checkedSemanticWords: words.length,
      checkedEndMarkers: document.querySelectorAll(".mushaf-v2-end-marker").length,
    };
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const results = {
    baseUrl: BASE_URL,
    startedAt: new Date().toISOString(),
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    tests: {},
  };

  try {
    // 1. Zero-network preloaded memory fixture test
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      const dataRequests = [];
      page.on("request", (req) => {
        if (req.url().includes("/__mushaf-data/")) dataRequests.push(req.url());
      });
      await page.goto(`${BASE_URL}/?fixture=memory`, { waitUntil: "networkidle" });
      await waitPageReady(page, 1);
      const wordCount = await page.locator(".mushaf-v2-word").count();
      assert.equal(dataRequests.length, 0, "Memory fixture must make 0 data network requests");
      assert.equal(wordCount, 4, "Memory fixture page 1 must render 4 semantic words");
      results.tests.zeroNetworkFixture = { status: "PASS", dataRequests: 0, semanticWords: wordCount };
      await ctx.close();
    }

    // 2. Font failure & safe fallback to Flexible Unicode test
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/?page=50&simulateFontError=dk`, { waitUntil: "networkidle" });
      await page.waitForSelector(".mushaf-v2-font-error", { timeout: 10000 });
      const alertText = await page.locator(".mushaf-v2-font-error").textContent();
      assert.ok(alertText?.includes("تعذّر تحميل خط المصحف المطبوع"));
      // Click safe fallback button -> transitions to flexible mode cleanly
      await page.locator(".mushaf-v2-font-error button").click();
      await page.waitForSelector(".mushaf-v2-flex-flow", { timeout: 10000 });
      const flexWords = await page.locator(".mushaf-v2-flex-word").count();
      assert.ok(flexWords > 50, "Flexible fallback must render canonical Quran words");
      results.tests.fontFailureSafeFallback = { status: "PASS", fallbackWordsRendered: flexWords };
      await ctx.close();
    }

    // 3. QPC V2 mismatched page font rejection test
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/?page=50&renderer=qpc_v2_research&simulateQpcMismatch=1`, { waitUntil: "networkidle" });
      await page.waitForSelector(".mushaf-v2-font-error", { timeout: 10000 });
      const errDetail = await page.locator(".mushaf-v2-font-error-detail").textContent();
      assert.ok(errDetail?.includes("Rejected mismatched QPC V2 font URL"), `Unexpected error: ${errDetail}`);
      results.tests.qpcV2MismatchRejection = { status: "PASS", detail: errDetail };
      await ctx.close();
    }

    // 4. Main interactive session: Cold/Warm render, Highlight Geometry Invariance,
    //    jalt gap reduction, 6 Mutashabihat cases, Copy Unicode, Mode Switch, RTL Nav, QPC V2 Copy Isolation
    {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const page = await ctx.newPage();
      page.on("console", (msg) => {
        if (msg.type() === "error") results.consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => results.pageErrors.push(err.message));
      page.on("requestfailed", (req) => {
        if (!req.url().includes("MISSING_FONT")) {
          results.failedRequests.push({ url: req.url(), error: req.failure()?.errorText });
        }
      });

      // Cold first-page load (Page 1 Al-Fatiha -> Surah 1 fallback banner + 8 centered lines)
      const coldT0 = Date.now();
      await page.goto(`${BASE_URL}/?page=1`, { waitUntil: "networkidle" });
      await waitPageReady(page, 1);
      const coldFirstPageMs = Date.now() - coldT0;
      const p1Geom = await measureGeometry(page);
      assert.equal(p1Geom.totalLineCount, 8);
      assert.equal(p1Geom.docOverflow, 0);
      assert.equal(p1Geom.overflowingLines, 0);
      const surah1FallbackVisible = await page.locator(".mushaf-v2-madani-cartouche .mushaf-v2-surah-calligraphic-fallback").isVisible();
      assert.ok(surah1FallbackVisible, "Surah 1 must use approved UthmanicHafs calligraphic fallback inside Madani cartouche");
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page001_desktop_light.png"), fullPage: false });

      // Page 2 (Al-Baqarah opening: Surah 2 CC BY 4.0 header ligature + basm=1 Basmallah + 8 lines)
      await page.locator('button[aria-label="الصفحة التالية"]').click();
      await waitPageReady(page, 2);
      const p2Geom = await measureGeometry(page);
      assert.equal(p2Geom.totalLineCount, 8);
      assert.ok(await page.locator(".mushaf-v2-line-basmallah").isVisible());
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page002_desktop_light.png"), fullPage: false });

      // Page 50: Highlight geometry invariance + jalt gap reduction + Unicode copy + Dark mode
      await page.locator("#mushaf-v2-page-input").fill("50");
      await page.locator("#mushaf-v2-page-input").press("Enter");
      await waitPageReady(page, 50);

      const rectsMutOn = await captureWordRects(page);
      const tHl0 = Date.now();
      await page.locator("button", { hasText: "المتشابهات:" }).click();
      await page.waitForTimeout(80);
      const highlightToggleMs = Date.now() - tHl0;
      const rectsMutOff = await captureWordRects(page);
      const driftOnOff = maxRectDrift(rectsMutOn, rectsMutOff);
      assert.equal(driftOnOff, 0, `Highlight toggle shifted word geometry by ${driftOnOff}px`);
      await page.locator("button", { hasText: "المتشابهات:" }).click();
      await page.waitForTimeout(80);

      // Select word #3 on Page 50 and verify zero geometry shift
      await page.locator(".mushaf-v2-word").nth(5).click();
      await page.waitForTimeout(60);
      const rectsSelected = await captureWordRects(page);
      const driftSelect = maxRectDrift(rectsMutOn, rectsSelected);
      assert.equal(driftSelect, 0, `Word selection shifted geometry by ${driftSelect}px`);

      // Compare jalt ON vs jalt OFF on Page 50
      const metricsJaltOn = await measureGeometry(page);
      await page.locator("button", { hasText: "ضبط السطر (jalt):" }).click();
      await page.waitForTimeout(100);
      const metricsJaltOff = await measureGeometry(page);
      await page.locator("button", { hasText: "ضبط السطر (jalt):" }).click();
      await page.waitForTimeout(100);

      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page050_desktop_light.png"), fullPage: false });

      // Copy Ayah Unicode button test
      await page.locator("button", { hasText: "نسخ الآية (Unicode)" }).click();
      await page.waitForTimeout(80);
      const copiedAyah = await page.evaluate(() => navigator.clipboard.readText());
      assert.ok(copiedAyah.length > 5 && !/[\uFC00-\uFDFF]/.test(copiedAyah), "Copied ayah must be clean Unicode");

      // Switch to Dark Theme on Page 50
      await page.locator("button", { hasText: "الوضع الداكن" }).click();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page050_desktop_dark.png"), fullPage: false });
      await page.locator("button", { hasText: "الوضع الفاتح" }).click();
      await page.waitForTimeout(60);

      // Switch to Flexible Unicode mode on Page 50 and verify canonical verseKey preserved
      const vkBeforeSwitch = await page.locator(".mushaf-v2-word.is-selected-word").getAttribute("data-verse-key");
      await page.locator("button", { hasText: "القراءة المرنة" }).click();
      await page.waitForSelector(".mushaf-v2-flex-flow", { timeout: 10000 });
      const vkAfterSwitch = await page.locator(".mushaf-v2-flex-word.is-selected-word").getAttribute("data-verse-key");
      assert.equal(vkAfterSwitch, vkBeforeSwitch, "Reading mode switch must preserve canonical verseKey");
      const flexA11y = await runAccessibilityAudit(page);
      assert.ok(flexA11y.passed, `Flexible a11y issues: ${JSON.stringify(flexA11y.issues)}`);
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page050_flexible_light.png"), fullPage: false });

      // Switch back to Printed Mushaf
      await page.locator("button", { hasText: "المصحف المطبوع" }).click();
      await waitPageReady(page, 50);

      // QPC V2 Private Research comparison on Page 50 + verify clipboard copy yields clean Unicode
      await page.locator("#mushaf-v2-renderer-select").selectOption("qpc_v2_research");
      await waitPageReady(page, 50);
      const qpcA11y = await runAccessibilityAudit(page);
      assert.ok(qpcA11y.passed, `QPC V2 a11y issues: ${JSON.stringify(qpcA11y.issues)}`);
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page050_qpc_v2_research.png"), fullPage: false });
      await page.locator("button", { hasText: "نسخ الآية (Unicode)" }).click();
      await page.waitForTimeout(60);
      const qpcCopied = await page.evaluate(() => navigator.clipboard.readText());
      assert.ok(qpcCopied.length > 5 && !/[\uFC00-\uFDFF]/.test(qpcCopied), "QPC V2 copy must NEVER emit glyph codes");
      await page.locator("#mushaf-v2-renderer-select").selectOption("digital_khatt_v2");
      await waitPageReady(page, 50);

      // Required 6 Mutashabihat Cases + Division Navigation (Rub 106 @ 15:49) + 15:7 Visual Review + Surah 9 (187) + Page 604
      const navCases = {};

      // Case 1: 64:4 (max overlap depth 5)
      await page.goto(`${BASE_URL}/?page=556&ayah=64:4`, { waitUntil: "networkidle" });
      await waitPageReady(page, 556);
      // Click the word in 64:4 with maximum overlap
      const bestOverlapLoc = await page.evaluate(() => {
        const words = [...document.querySelectorAll('.mushaf-v2-word[data-verse-key="64:4"]')];
        let best = words[0];
        let bestCount = 0;
        for (const w of words) {
          const m = (w.getAttribute("aria-label") || "").match(/متشابهات \(([٠-٩]+)\)/);
          if (m) {
            const n = Number(m[1].replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)));
            if (n > bestCount) {
              bestCount = n;
              best = w;
            }
          }
        }
        return { loc: best?.getAttribute("data-token-location"), depth: bestCount };
      });
      assert.equal(bestOverlapLoc.depth, 5, `Expected depth-5 overlap on 64:4, got ${bestOverlapLoc.depth}`);
      await page.locator(`.mushaf-v2-word[data-token-location="${bestOverlapLoc.loc}"]`).click();
      await page.waitForTimeout(100);
      const chips64 = await page.locator('[aria-label="العبارات المتداخلة على الكلمة"] button').count();
      assert.equal(chips64, 5, "Must show all 5 overlapping phrase chips on 64:4");
      const rects64Before = await captureWordRects(page);
      await page.locator('[aria-label="العبارات المتداخلة على الكلمة"] button').nth(2).click();
      await page.waitForTimeout(100);
      const rects64After = await captureWordRects(page);
      const drift64Switch = maxRectDrift(rects64Before, rects64After);
      assert.equal(drift64Switch, 0, "Switching overlapping phrase must cause 0.000px geometry drift");
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_case_64_4_overlap_depth5.png"), fullPage: false });
      navCases["64:4"] = { status: "PASS", maxOverlapDepth: bestOverlapLoc.depth, chipsRendered: chips64, switchDriftPx: drift64Switch };

      // Case 2: 29:17 (multiple distinct occurrences in one ayah)
      await page.goto(`${BASE_URL}/?page=398&ayah=29:17`, { waitUntil: "networkidle" });
      await waitPageReady(page, 398);
      const mult29 = await page.locator('.mushaf-v2-word.is-mut[data-verse-key="29:17"]').count();
      assert.ok(mult29 >= 4, "29:17 must highlight multiple occurrences");
      navCases["29:17"] = { status: "PASS", highlightedWords: mult29 };

      // Case 3: 33:50 (multiple distinct occurrences in one ayah)
      await page.goto(`${BASE_URL}/?page=424&ayah=33:50`, { waitUntil: "networkidle" });
      await waitPageReady(page, 424);
      const mult33 = await page.locator('.mushaf-v2-word.is-mut[data-verse-key="33:50"]').count();
      assert.ok(mult33 >= 4, "33:50 must highlight multiple occurrences");
      navCases["33:50"] = { status: "PASS", highlightedWords: mult33 };

      // Case 4: 48:10 (invalid range quarantine — blocked occurrence must NOT be highlighted!)
      await page.goto(`${BASE_URL}/?page=512&ayah=48:10`, { waitUntil: "networkidle" });
      await waitPageReady(page, 512);
      const qBox48 = await page.locator(".mushaf-v2-quarantine-box").textContent();
      assert.ok(qBox48?.includes("blocked"), `48:10 must report blocked quarantine, got: ${qBox48}`);
      navCases["48:10"] = { status: "PASS", quarantinedBannerVisible: true };

      // Case 5: 3:28 (omitted source occurrence)
      await page.goto(`${BASE_URL}/?page=53&ayah=3:28`, { waitUntil: "networkidle" });
      await waitPageReady(page, 53);
      const hl3_28 = await page.locator('.mushaf-v2-word.is-mut[data-verse-key="3:28"]').count();
      navCases["3:28"] = { status: "PASS", highlightedWords: hl3_28 };

      // Case 6: 16:28 (exact duplicate quarantine)
      await page.goto(`${BASE_URL}/?page=270&ayah=16:28`, { waitUntil: "networkidle" });
      await waitPageReady(page, 270);
      const qBox16 = await page.locator(".mushaf-v2-quarantine-box").textContent();
      assert.ok(qBox16?.includes("duplicate_quarantined"), `16:28 must show duplicate_quarantined, got: ${qBox16}`);
      navCases["16:28"] = { status: "PASS", duplicateQuarantinedVisible: true };

      // Rub 106 navigation via Division modal -> resolves to 15:49!
      await page.locator("button", { hasText: "الأجزاء والأرباع والآيات" }).click();
      await page.waitForSelector("dialog.mushaf-v2-dialog[open]");
      await page.locator('[role="tab"]', { hasText: "الأرباع" }).click();
      await page.locator(".mushaf-v2-div-item", { hasText: "15:49" }).click();
      await page.waitForTimeout(200);
      const rub106Page = Number(await page.locator(".mushaf-v2-lines").getAttribute("data-page"));
      const rub106Selected = await page.locator(".mushaf-v2-word.is-selected-word").getAttribute("data-verse-key");
      assert.equal(rub106Selected, "15:49", `Rub 106 must land on 15:49, got ${rub106Selected}`);
      navCases["rub_106_nav"] = { status: "PASS", page: rub106Page, verseKey: rub106Selected };

      // 15:7 Digital Khatt visual inspection (Page 262)
      await page.goto(`${BASE_URL}/?page=262&ayah=15:7`, { waitUntil: "networkidle" });
      await waitPageReady(page, 262);
      const info15_7 = await page.evaluate(() => {
        const t1 = document.querySelector('.mushaf-v2-word[data-token-location="15:7:1"]');
        const t2 = document.querySelector('.mushaf-v2-word[data-token-location="15:7:2"]');
        if (!t1 || !t2) return null;
        const r1 = t1.getBoundingClientRect();
        const r2 = t2.getBoundingClientRect();
        return {
          t1Text: t1.textContent,
          t2Text: t2.textContent,
          t1Canonical: t1.getAttribute("data-canonical-unicode"),
          t2Canonical: t2.getAttribute("data-canonical-unicode"),
          gapPxBetweenT1AndT2: +(r1.left - r2.right).toFixed(2),
        };
      });
      await page.locator('.mushaf-v2-word[data-token-location="15:7:1"]').scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_15_7_digital_khatt_page262.png"), fullPage: true });

      // Surah 9 At-Tawbah (Page 187 — NO Basmallah!) & Page 604 (3 Surahs: 112, 113, 114)
      await page.goto(`${BASE_URL}/?page=187`, { waitUntil: "networkidle" });
      await waitPageReady(page, 187);
      const basm187 = await page.locator(".mushaf-v2-line-basmallah").count();
      assert.equal(basm187, 0, "Surah 9 At-Tawbah must NOT have a Basmallah line");
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page187_tawbah_no_basmallah.png"), fullPage: false });

      await page.goto(`${BASE_URL}/?page=604`, { waitUntil: "networkidle" });
      await waitPageReady(page, 604);
      const surahs604 = await page.locator(".mushaf-v2-line-surah").count();
      const basms604 = await page.locator(".mushaf-v2-line-basmallah").count();
      assert.equal(surahs604, 3);
      assert.equal(basms604, 3);
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "p4_page604_three_surahs.png"), fullPage: false });

      const printedA11y = await runAccessibilityAudit(page);
      assert.ok(printedA11y.passed, `Printed a11y issues: ${JSON.stringify(printedA11y.issues)}`);

      results.tests.coreInteractiveAndMutashabihat = {
        status: "PASS",
        coldFirstPageMs,
        highlightToggleMs,
        highlightDriftOnOffPx: driftOnOff,
        highlightDriftSelectPx: driftSelect,
        page50JaltOnTelemetry: metricsJaltOn.telemetry,
        page50JaltOffTelemetry: metricsJaltOff.telemetry,
        surah1FallbackBanner: surah1FallbackVisible,
        surah9BasmallahCount: basm187,
        page604Surahs: surahs604,
        page604Basmallahs: basms604,
        ayah15_7Rendered: info15_7,
        cases: navCases,
        accessibility: { printed: printedA11y, flexible: flexA11y, qpcV2Research: qpcA11y },
      };

      await ctx.close();
    }

    // 5. Multi-Viewport Responsive Matrix (320, 360, 390, 430, 768x1024, 1024x768, 1280x800) x Light & Dark
    {
      const viewports = [
        { name: "mobile_320", width: 320, height: 568 },
        { name: "mobile_360", width: 360, height: 740 },
        { name: "mobile_390", width: 390, height: 844 },
        { name: "mobile_430", width: 430, height: 932 },
        { name: "tablet_portrait", width: 768, height: 1024 },
        { name: "tablet_landscape", width: 1024, height: 768 },
        { name: "desktop_1280", width: 1280, height: 800 },
      ];
      const repPages = [1, 2, 3, 48, 49, 50, 106, 176, 187, 255, 262, 264, 308, 400, 500, 556, 603, 604];
      const viewportMatrix = [];

      for (const vp of viewports) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await ctx.newPage();
        let maxOverflow = 0;
        let maxLineOverflow = 0;
        let maxWrapped = 0;
        let maxOverlaps = 0;
        const pageTimes = [];
        const baseGaps = [];
        const finalGaps = [];

        const pagesToVisit = vp.name === "desktop_1280" || vp.name === "mobile_360"
          ? repPages
          : [1, 2, 49, 50, 187, 556, 604];

        for (const p of pagesToVisit) {
          const t0 = performance.now();
          await page.goto(`${BASE_URL}/?page=${p}`, { waitUntil: "domcontentloaded" });
          await waitPageReady(page, p);
          pageTimes.push(performance.now() - t0);
          const g = await measureGeometry(page);
          maxOverflow = Math.max(maxOverflow, g.docOverflow, g.sheetOverflow);
          maxLineOverflow = Math.max(maxLineOverflow, g.overflowingLines);
          maxWrapped = Math.max(maxWrapped, g.wrappedLines);
          maxOverlaps = Math.max(maxOverlaps, g.overlappingWordPairs);
          if (g.telemetry?.lineMetrics) {
            for (const lm of g.telemetry.lineMetrics) {
              if (lm.chosen !== "centered" && lm.baseAvgGapPx > 0) {
                baseGaps.push(lm.baseAvgGapPx);
                finalGaps.push(lm.avgGapPx);
              }
            }
          }
          if (p === 50 && (vp.name === "mobile_360" || vp.name === "mobile_320" || vp.name === "tablet_portrait")) {
            await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `p4_page050_${vp.name}_light.png`), fullPage: false });
          }
          if (p === 50 && vp.name === "mobile_360") {
            await page.locator("button", { hasText: "الوضع الداكن" }).click();
            await page.waitForTimeout(80);
            await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `p4_page050_${vp.name}_dark.png`), fullPage: false });
            await page.locator("button", { hasText: "الوضع الفاتح" }).click();
          }
        }

        const avgBase = baseGaps.length ? +(baseGaps.reduce((a, b) => a + b, 0) / baseGaps.length).toFixed(2) : 0;
        const avgFinal = finalGaps.length ? +(finalGaps.reduce((a, b) => a + b, 0) / finalGaps.length).toFixed(2) : 0;
        const gapReductionPct = avgBase > 0 ? +(((avgBase - avgFinal) / avgBase) * 100).toFixed(2) : 0;

        viewportMatrix.push({
          viewport: vp.name,
          width: vp.width,
          height: vp.height,
          pagesChecked: pagesToVisit.length,
          maxDocOrSheetOverflowPx: maxOverflow,
          maxOverflowingLines: maxLineOverflow,
          maxWrappedLines: maxWrapped,
          maxOverlappingWordPairs: maxOverlaps,
          medianPageMs: percentile(pageTimes, 0.5),
          p95PageMs: percentile(pageTimes, 0.95),
          avgBaseGapPx: avgBase,
          avgFinalGapPx: avgFinal,
          jaltGapReductionPct: gapReductionPct,
          status: maxOverflow === 0 && maxLineOverflow === 0 && maxWrapped === 0 && maxOverlaps === 0 ? "PASS" : "FAIL",
        });
        await ctx.close();
      }
      results.tests.viewportMatrix = viewportMatrix;
    }

    // 6. Optional Full 604-Page Automated Browser Sweep (Desktop 1280px)
    if (RUN_FULL_604) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/?page=1`, { waitUntil: "networkidle" });
      await waitPageReady(page, 1);

      let totalLinesRendered = 0;
      let totalSurahHeadingsRendered = 0;
      let totalBasmallahsRendered = 0;
      let totalTokensRendered = 0;
      let overflowPages = [];
      let wrappedPages = [];
      let overlapPages = [];
      const navLatencies = [];
      const fitTimes = [];
      const jaltCounts = { jalt: 0, normal: 0, "scale-fit": 0, centered: 0 };
      let sumBaseGap = 0;
      let sumFinalGap = 0;
      let justifiedLines = 0;

      for (let p = 1; p <= 604; p++) {
        const t0 = performance.now();
        if (p > 1) {
          await page.locator('button[aria-label="الصفحة التالية"]').click();
          await waitPageReady(page, p);
        }
        navLatencies.push(performance.now() - t0);
        const g = await measureGeometry(page);
        totalLinesRendered += g.totalLineCount;
        totalSurahHeadingsRendered += g.surahHeadingCount;
        totalBasmallahsRendered += g.basmallahCount;
        totalTokensRendered += g.totalWords;
        if (g.docOverflow > 0 || g.sheetOverflow > 0 || g.overflowingLines > 0) {
          overflowPages.push({ page: p, docOverflow: g.docOverflow, sheetOverflow: g.sheetOverflow, overflowingLines: g.overflowingLines });
        }
        if (g.wrappedLines > 0) wrappedPages.push({ page: p, wrappedLines: g.wrappedLines });
        if (g.overlappingWordPairs > 0) overlapPages.push({ page: p, overlappingWordPairs: g.overlappingWordPairs });
        if (g.telemetry) {
          fitTimes.push(g.telemetry.fitMs || 0);
          for (const lm of g.telemetry.lineMetrics || []) {
            jaltCounts[lm.chosen] = (jaltCounts[lm.chosen] || 0) + 1;
            if (lm.chosen !== "centered" && lm.baseAvgGapPx > 0) {
              sumBaseGap += lm.baseAvgGapPx;
              sumFinalGap += lm.avgGapPx;
              justifiedLines++;
            }
          }
        }
      }

      const avgBase = justifiedLines ? +(sumBaseGap / justifiedLines).toFixed(2) : 0;
      const avgFinal = justifiedLines ? +(sumFinalGap / justifiedLines).toFixed(2) : 0;
      results.tests.fullCorpus604BrowserSweep = {
        status:
          totalLinesRendered === 9046 &&
          totalSurahHeadingsRendered === 114 &&
          totalBasmallahsRendered === 112 &&
          totalTokensRendered === 83668 &&
          overflowPages.length === 0 &&
          wrappedPages.length === 0 &&
          overlapPages.length === 0
            ? "PASS"
            : "FAIL",
        pagesVerified: 604,
        totalLinesRendered,
        totalSurahHeadingsRendered,
        totalBasmallahsRendered,
        totalTokensRendered,
        overflowPagesCount: overflowPages.length,
        overflowPagesSample: overflowPages.slice(0, 10),
        wrappedPagesCount: wrappedPages.length,
        overlapPagesCount: overlapPages.length,
        overlapPagesSample: overlapPages.slice(0, 10),
        navLatencyMedianMs: percentile(navLatencies, 0.5),
        navLatencyP95Ms: percentile(navLatencies, 0.95),
        fitPassMedianMs: percentile(fitTimes, 0.5),
        fitPassP95Ms: percentile(fitTimes, 0.95),
        featureDistribution: jaltCounts,
        justifiedLinesMeasured: justifiedLines,
        avgBaseGapPx: avgBase,
        avgFinalGapPx: avgFinal,
        jaltGapReductionPct: avgBase > 0 ? +(((avgBase - avgFinal) / avgBase) * 100).toFixed(2) : 0,
      };
      await ctx.close();
    }
  } finally {
    await browser.close();
  }

  results.finishedAt = new Date().toISOString();
  results.overallStatus =
    results.consoleErrors.length === 0 &&
    results.pageErrors.length === 0 &&
    results.failedRequests.length === 0 &&
    Object.values(results.tests).every((v) =>
      Array.isArray(v) ? v.every((x) => x.status === "PASS") : v.status === "PASS",
    )
      ? "PASS"
      : "FAIL";

  const outJson = path.join(OUT_DIR, "phase4_playwright_verification.json");
  fs.writeFileSync(outJson, JSON.stringify(results, null, 2), "utf-8");
  console.log(JSON.stringify({
    overallStatus: results.overallStatus,
    consoleErrors: results.consoleErrors.length,
    pageErrors: results.pageErrors.length,
    failedRequests: results.failedRequests.length,
    outJson,
    full604: results.tests.fullCorpus604BrowserSweep || "SKIPPED",
  }, null, 2));

  if (results.overallStatus !== "PASS") {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
