// Opt-in browser acceptance against a loopback private build. Provider requests
// are intercepted before the network and answered with the existing test tone.
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";

const origin = new URL(process.env.PREVIEW_ORIGIN ?? "http://127.0.0.1:4185")
  .origin;
if (new URL(origin).hostname !== "127.0.0.1")
  throw Error("Expected a loopback origin");
const manifest = await (await fetch(origin + "/content/manifest.json")).json();
assert.equal(manifest.source, "local-snapshot");
const book = await (
  await fetch(origin + "/content/" + manifest.sha256 + ".json")
).json();
const target = book.verses.find((v) => v.id === book.occurrences[0].verse_id);
const station = book.stations[0];
const tone = fs.readFileSync(new URL("../static/tone.wav", import.meta.url));
const browser = await chromium.launch({
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const failures = [],
  media = [];
try {
  const ctx = await browser.newContext();
  await ctx.addInitScript(
    ({ station }) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem(
          "fathaker_liked_radios",
          JSON.stringify([station.slug]),
        );
        localStorage.setItem("fathaker-reading-page", "2");
        sessionStorage.setItem("seeded", "1");
      }
    },
    { station },
  );
  await ctx.route("**/*", (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (
      request.resourceType() === "media" &&
      [
        "qurango.net",
        "backup.qurango.net",
        "cdn.islamic.network",
        "cdn.alquran.cloud",
      ].includes(url.hostname)
    ) {
      media.push(url.hostname);
      return route.fulfill({ contentType: "audio/wav", body: tone });
    }
    failures.push("Unrequested off-origin resource: " + url.hostname);
    return route.abort();
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => failures.push(e.message));
  await p.goto(origin + "/radio/");
  await p.waitForSelector("#status[data-ready=true]", {
    state: "attached",
    timeout: 60000,
  });
  await p.waitForFunction(
    (n) => document.querySelectorAll(".station-card").length === n,
    book.stations.length,
  );
  assert.equal(media.length, 0);
  await p.getByRole("button", { name: "المفضلة", exact: true }).click();
  assert.equal(await p.locator(".station-title").count(), 1);
  assert.equal(await p.locator(".station-title").textContent(), station.name);
  await p.locator(".card-like-btn").click();
  await p.waitForFunction(() => !document.querySelector(".station-card"));
  await p.getByRole("button", { name: "الكل", exact: true }).click();
  await p.getByLabel("ترتيب الإذاعات").selectOption("views");
  assert.equal(
    await p.locator(".station-title").first().textContent(),
    [...book.stations].sort((a, b) => b.views_count - a.views_count)[0].name,
  );
  await p.getByLabel("ابحث عن إذاعة أو قارئ").fill(station.name);
  await p.getByRole("link", { name: station.name, exact: true }).click();
  await p.waitForSelector(".detail-play-btn");
  assert.equal(await p.locator("h1").innerText(), station.name);
  await p.evaluate(
    () => (window.initialAudio = document.querySelector("audio")),
  );
  await p.locator(".detail-play-btn").click();
  await p.waitForFunction(() => !window.initialAudio.paused);
  // Keep the one-second local playback fixture active across navigation.
  await p.evaluate(() => (window.initialAudio.loop = true));
  await p.getByRole("link", { name: "البحث", exact: true }).click();
  assert.ok(
    await p.evaluate(
      () =>
        document.querySelector("audio") === window.initialAudio &&
        !window.initialAudio.paused,
    ),
  );
  await p.getByLabel("خيارات المشغل").click();
  await p.getByRole("button", { name: "توسيع المشغل" }).click();
  await p.getByRole("dialog").waitFor();
  await p.keyboard.press("Escape");
  await p.getByLabel("خيارات المشغل").click();
  await p.getByRole("button", { name: "إغلاق المشغل" }).click();
  await p.locator("#search-text").fill("الرحمن");
  await p.locator("#search-btn").click();
  await p.locator(".ds-result").first().waitFor();
  assert.equal(await p.locator(".ds-result").count(), 6);
  await p.getByRole("button", { name: "المزيد من النتائج" }).click();
  assert.equal(await p.locator(".ds-result").count(), 12);
  await p.locator("#search-text").fill(target.verse_without_tashkeel);
  await p.locator("#search-btn").click();
  await p
    .locator('[data-id="' + target.id + '"] .verse-mutashabihat-btn')
    .click();
  const expected = new Set(
    book.occurrences
      .filter((o) => o.verse_id === target.id)
      .map((o) => o.phrase_id),
  );
  assert.equal(await p.locator(".mutashabihat-phrase").count(), expected.size);
  const source = book.phrases.find((f) => expected.has(f.id));
  const sourceVerse = book.verses.find((v) => v.id === source.source_verse_id);
  assert.equal(
    await p.locator(".mutashabihat-source mark").first().textContent(),
    sourceVerse.verse
      .split(" ")
      .slice(source.source_word_from - 1, source.source_word_to)
      .join(" "),
  );
  await p.keyboard.press("Escape");
  await p.locator(".ds-advanced summary").click();
  await p.getByRole("button", { name: "صفحة", exact: true }).click();
  await p.getByLabel("رقم الصفحة").fill("2");
  await p.getByRole("button", { name: "بحث بالخيارات المحددة" }).click();
  await p.waitForFunction(
    () => document.querySelector("#results").dataset.seq === "3",
  );
  assert.equal(
    +(await p.locator("#results").getAttribute("data-count")),
    book.verses.filter((v) => v.page === 2).length,
  );
  const verifyCount = async (seq, count) => {
    await p.waitForFunction(
      (seq) => document.querySelector("#results").dataset.seq === String(seq),
      seq,
    );
    assert.equal(
      Number(await p.locator("#results").getAttribute("data-count")),
      count,
    );
  };
  await p.getByRole("button", { name: "نطاق الآيات", exact: true }).click();
  await p.getByLabel("من آية").fill("21");
  await p.getByLabel("إلى آية").fill("30");
  await p.getByRole("button", { name: "بحث بالخيارات المحددة" }).click();
  await verifyCount(4, 10);
  await p.getByRole("button", { name: "في سورة", exact: true }).click();
  await p.locator("#surah-select").selectOption(String(target.surah_id));
  await p.getByRole("button", { name: "بحث بالخيارات المحددة" }).click();
  await verifyCount(
    5,
    book.verses.filter((v) => v.surah_id === target.surah_id).length,
  );
  await p.locator(".ds-advanced summary").click();
  await p.locator("#search-text").fill("الرحمن");
  for (const [i, label, fn] of [
    [6, "تبدأ بـ", "startsWith"],
    [7, "تنتهي بـ", "endsWith"],
  ]) {
    await p.getByRole("button", { name: label, exact: true }).click();
    await p.locator("#search-btn").click();
    await verifyCount(
      i,
      book.verses.filter(
        (v) => v.verse[fn]("الرحمن") || v.verse_without_tashkeel[fn]("الرحمن"),
      ).length,
    );
  }
  await p.getByRole("link", { name: "المصحف", exact: true }).click();
  await p.getByRole("button", { name: "العودة للموضع المحفوظ" }).click();
  await p.waitForSelector(
    '[data-verse="' + book.verses.find((v) => v.page === 2).id + '"]',
  );
  await p.locator("#page-input").fill(String(target.page));
  await p.locator("#page-input").press("Enter");
  await p.locator("#page-input").blur();
  await p.locator('[data-verse="' + target.id + '"]').waitFor();
  await p.getByLabel("إعدادات القراءة").click();
  await p.getByRole("button", { name: "إظهار المتشابهات" }).click();
  const verse = p.locator('[data-verse="' + target.id + '"]');
  assert.equal((await verse.textContent()).trim(), target.verse);
  await verse.locator(".mutashabihat-highlight").first().click();
  await p.getByRole("dialog").waitFor();
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "حفظ الموضع" }).click();
  const theme = p.locator(".theme-toggle");
  await theme.click();
  assert.equal(await p.locator("html").getAttribute("data-theme"), "dark");
  await p.reload();
  await p.waitForFunction(
    () => document.documentElement.dataset.theme === "dark",
  );
  await p.getByRole("button", { name: "استماع للسورة" }).click();
  await p.waitForFunction(() => !document.querySelector("audio").paused);
  await p.waitForFunction(() => document.querySelector(".verse-playing"));
  const start = await p.locator(".verse-playing").getAttribute("data-verse");
  await p.waitForFunction(
    (start) =>
      document.querySelector(".verse-playing")?.getAttribute("data-verse") !==
        start && !!document.querySelector(".verse-playing"),
    start,
  );
  for (const width of [320, 390, 768, 1440]) {
    await p.setViewportSize({ width, height: 844 });
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "reader overflow " + width,
    );
  }
  assert.deepEqual(failures, []);
  console.log(
    JSON.stringify({
      stations: book.stations.length,
      phraseGroups: expected.size,
      readerPage: target.page,
      mediaHosts: [...new Set(media)],
      overflows: 0,
      browserErrors: failures,
    }),
  );
} finally {
  await browser.close();
}
