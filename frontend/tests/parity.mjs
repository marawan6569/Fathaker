// Run against a private static build. The test owns its loopback server and
// browser profile. Browser DNS is disabled and external media is intercepted.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";

const build = fs.realpathSync(process.env.BUILD_DIR);
const out = fs.realpathSync(process.env.EVIDENCE_DIR);
const manifest = JSON.parse(
  fs.readFileSync(path.join(build, "content/manifest.json")),
);
assert.equal(manifest.source, "local-snapshot");
const library = JSON.parse(
  fs.readFileSync(path.join(build, "content", manifest.sha256 + ".json")),
);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "fathaker-parity-"));
const target = library.verses.find(
  (v) => v.id === library.occurrences[0].verse_id,
);
const catalog = JSON.parse(
  fs.readFileSync(path.join(build, "local-media/catalog.json")),
);
const [first, second] = library.stations.filter(
  (s) => catalog.stations[s.id]?.url,
);
const unused = library.stations.at(-1);
const tone = fs.readFileSync(path.join(build, "tone.wav"));
let server,
  ctx,
  p,
  port = 0,
  failMedia = false;
const metrics = { documentErrors: [], viewports: [], steps: [] };
const done = (step) => {
  metrics.steps.push(step);
  console.log(step);
};
async function serve() {
  server = spawn(
    "python3",
    [
      "-u",
      "-m",
      "http.server",
      String(port),
      "--bind",
      "127.0.0.1",
      "--directory",
      build,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const [line] = await once(server.stdout, "data");
  port = Number(String(line).match(/port (\d+)/)[1]);
  server.stdout.resume();
}
async function stopServer() {
  if (server) {
    const closed = once(server, "exit");
    server.kill();
    await closed;
    server = undefined;
  }
}
async function open(offline = false) {
  ctx = await chromium.launchPersistentContext(profile, {
    viewport: { width: 1365, height: 900 },
    reducedMotion: "reduce",
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  await ctx.setOffline(offline);
  await ctx.route("https://**/*", (route) => {
    const r = route.request();
    if (
      r.resourceType() === "media" &&
      [
        "qurango.net",
        "backup.qurango.net",
        "cdn.alquran.cloud",
        "cdn.islamic.network",
      ].includes(new URL(r.url()).hostname)
    ) {
      return failMedia
        ? route.abort("failed")
        : route.fulfill({ contentType: "audio/wav", body: tone });
    }
    return route.abort();
  });
  p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.on("pageerror", (e) => metrics.documentErrors.push(e.message));
}
const origin = () => "http://127.0.0.1:" + port;
const go = (r) => p.goto(origin() + r);
const ready = () =>
  p
    .locator("#status[data-ready=true]")
    .waitFor({ state: "attached", timeout: 90000 });
const phase = (s) =>
  p.locator('#bottom-player[data-phase="' + s + '"]').waitFor();
const nav = (href) =>
  p
    .locator(
      '.primary-navigation a[href="' +
        href +
        '"], .mobile-navigation a[href="' +
        href +
        '"]',
    )
    .filter({ visible: true })
    .click();
const stationRoute = (s) => "/radio/" + encodeURIComponent(s.slug) + "/";
async function search() {
  await p.locator("#search-text").fill(target.verse_without_tashkeel);
  await p.locator("#search-btn").click();
  return p.locator('[data-id="' + target.id + '"]');
}
async function assertPage(n) {
  const rows = library.verses.filter((v) => v.page === n);
  await p.locator("#" + rows[0].verse_pk).waitFor({ state: "attached" });
  assert.deepEqual(
    await p.locator(".mushaf-verse-text").allTextContents(),
    rows.map((v) => v.verse),
  );
}
try {
  await serve();
  await open();
  await go("/radio/");
  await ready();
  metrics.initialResources = await p.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter(
        (r) =>
          r.name.startsWith(location.origin) &&
          !r.name.includes("/local-media/"),
      )
      .map((r) => ({
        path: new URL(r.name).pathname,
        body: r.encodedBodySize,
        transfer: r.transferSize,
      })),
  );
  assert.equal(await p.locator(".station-card").count(), 163);
  assert.equal(await p.locator(".social-icons a").count(), 5);
  await p.locator(".ds-category summary").click();
  const cat = library.categories.find((c) =>
    library.station_categories.some((r) => r.category_id === c.id),
  );
  await p
    .locator(".ds-tag-options button")
    .nth(library.categories.indexOf(cat))
    .click();
  assert.equal(
    await p.locator(".station-card").count(),
    new Set(
      library.station_categories
        .filter((r) => r.category_id === cat.id)
        .map((r) => r.radio_id),
    ).size,
  );
  await p.getByRole("button", { name: "الكل", exact: true }).click();
  const card = (s) =>
    p
      .locator(".station-card")
      .filter({ has: p.getByRole("link", { name: s.name, exact: true }) });
  await card(first).locator(".card-like-btn").click();
  await card(first).locator(".ds-primary").click();
  await phase("playing");
  await p.evaluate(() => {
    window.parityAudio = document.querySelector("audio");
    window.parityAudio.loop = true;
  });
  await card(first).getByRole("link",{name:first.name,exact:true}).click();
  await p.locator(".detail-stats").waitFor();
  await p.screenshot({animations:"disabled",path:path.join(out,"station-playing-desktop.png")});
  await p.getByLabel("خيارات المشغل").click();
  await p.getByRole("button",{name:"توسيع المشغل"}).click();
  await p.getByRole("dialog").waitFor();
  await p.screenshot({animations:"disabled",path:path.join(out,"expanded-player-desktop.png")});
  await p.keyboard.press("Escape");
  await nav("/verses/search/");
  const result = await search();
  await result.getByRole("link", { name: "في المصحف" }).click();
  await assertPage(target.page);
  assert.equal(
    await p.evaluate(() => document.activeElement.id),
    target.verse_pk,
  );
  await p.goBack();
  await result.waitFor();
  assert.equal(
    await p.locator("#search-text").inputValue(),
    target.verse_without_tashkeel,
  );
  await result.getByRole("link", { name: "في المصحف" }).click();
  await p.getByLabel("إعدادات القراءة").click();
  await p.getByLabel("حجم خط المصحف").selectOption("130");
  await p.getByRole("button", { name: "إظهار المتشابهات" }).click();
  await p.getByLabel("إعدادات القراءة").click();
  await p
    .getByRole("button", { name: "متشابهات " + target.verse_pk, exact: true })
    .click();
  await p.locator("dialog .mutashabihat-occ.current").first().waitFor();
  const related = p.locator("dialog .mutashabihat-occ:not(.current) a").first();
  const wanted = await related.getAttribute("href");
  await related.click();
  await p.waitForURL("**/" + wanted.split("/").at(-1));
  await p
    .locator("#" + wanted.slice(wanted.lastIndexOf("=") + 1))
    .waitFor({ state: "attached" });
  await p.goBack();
  await assertPage(target.page);
  await p.getByRole("button", { name: "حفظ الموضع" }).click();
  for (const [width, theme] of [
    [1365, "light"],
    [390, "light"],
    [390, "dark"],
  ]) {
    await p.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    if (theme === "dark") await p.locator(".theme-toggle").click();
    await p.locator("#" + target.verse_pk).scrollIntoViewIfNeeded();
    const geometry = await p.evaluate(() => {
      const player = document
          .querySelector("#bottom-player")
          .getBoundingClientRect(),
        nav = document
          .querySelector(".mobile-navigation")
          .getBoundingClientRect();
      return {
        width: innerWidth,
        overflow: document.documentElement.scrollWidth - innerWidth,
        playerBottom: player.bottom,
        navTop: nav.top,
      };
    });
    assert.ok(geometry.overflow <= 1);
    if (width === 390) assert.ok(geometry.playerBottom <= geometry.navTop);
    metrics.viewports.push(geometry);
    await p.screenshot({ animations:"disabled",
      path: path.join(out, "reader-player-" + width + "-" + theme + ".png"),
    });
  }
  await nav("/radio/");
  await phase("playing");
  assert.ok(
    await p.evaluate(
      () =>
        document.querySelector("audio") === window.parityAudio &&
        !window.parityAudio.paused,
    ),
  );
  assert.equal(
    await p.evaluate(() => navigator.mediaSession.metadata.title),
    first.name,
  );
  assert.equal(
    await p.evaluate(() => navigator.mediaSession.playbackState),
    "playing",
  );
  done(
    "Radio → worker search → precise ayah → similar verse → directory; same playing element and Media Session",
  );
  await card(second).locator(".ds-primary").click();
  await phase("playing");
  assert.equal(
    await p.locator("#bottom-player").getAttribute("data-key"),
    "radio-" + second.id,
  );
  await p.getByRole("button", { name: "إيقاف الصوت", exact: true }).click();
  await phase("paused");
  failMedia = true;
  await card(first).locator(".ds-primary").click();
  await phase("failed");
  await p.screenshot({ animations:"disabled",
    path: path.join(out, "radio-provider-failure-mobile-dark.png"),
  });
  failMedia = false;
  await p.getByRole("button", { name: "إعادة المحاولة" }).click();
  await phase("playing");
  await ctx.setOffline(true);
  await phase("interrupted");
  await ctx.setOffline(false);
  await p.getByRole("button", { name: "إعادة المحاولة" }).click();
  await phase("playing");
  await p.getByRole("button", { name: "إيقاف الصوت", exact: true }).click();
  await phase("paused");
  await stopServer();
  await ctx.close();
  ctx = undefined;
  await open(true);
  await go(stationRoute(unused));
  await ready();
  assert.equal(await p.locator("h1").innerText(), unused.name);
  await p.locator(".detail-play-btn").click();
  await phase("interrupted");
  await nav("/radio/");
  await p.getByRole("button", { name: "المفضلة", exact: true }).click();
  assert.equal(
    await p.locator(".station-title").first().innerText(),
    first.name,
  );
  await nav("/verses/search/");
  await (await search()).locator(".verse-mutashabihat-btn").click();
  await p.locator("dialog .mutashabihat-phrase").first().waitFor();
  await p.keyboard.press("Escape");
  await nav("/verses/mushaf/");
  await assertPage(1);
  await p.getByRole("button", { name: "العودة للموضع المحفوظ" }).click();
  await assertPage(target.page);
  await p.getByLabel("إعدادات القراءة").click();
  assert.equal(await p.getByLabel("حجم خط المصحف").inputValue(), "130");
  assert.equal(await p.locator("html").getAttribute("data-theme"), "dark");
  await go("/verses/mushaf/#page=604");
  await assertPage(604);
  await p.locator("#page-input").fill("605");
  await p.locator("#page-input").press("Tab");
  assert.equal(await p.locator("#page-input").inputValue(), "604");
  await p.locator("main").focus();
  await p.keyboard.press("ArrowRight");
  await assertPage(603);
  await p.goBack();
  await assertPage(604);
  await p.goForward();
  await assertPage(603);
  await p.locator("#mushaf-book").evaluate((el) => {
    for (const [type, x] of [
      ["touchstart", 220],
      ["touchend", 60],
    ]) {
      const touch = new Touch({
        identifier: 1,
        target: el,
        clientX: x,
        clientY: 40,
      });
      el.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          touches: type === "touchstart" ? [touch] : [],
          changedTouches: [touch],
        }),
      );
    }
  });
  await assertPage(604);
  await p.reload();
  await assertPage(604);
  await nav("/radio/");
  await card(first).locator(".ds-primary").click();
  await phase("interrupted");
  await serve();
  await ctx.setOffline(false);
  await p.getByRole("button", { name: "إعادة المحاولة" }).click();
  await phase("playing");
  done(
    "Stopped origin + blocked network + cold Chromium profile: previously unvisited station, local data, reader, theme, favorites, bookmark; reconnect and retry",
  );
  assert.deepEqual(metrics.documentErrors, []);
} catch (error) {
  if (p && !p.isClosed())
    console.error(
      await p.evaluate(() => ({
        url: location.pathname + location.hash,
        screen: document.querySelector("main")?.innerText.slice(0, 120),
        ready: document.querySelector("#status")?.textContent,
        count: document.querySelector("#results")?.getAttribute("data-count"),
        hasQuery: Boolean(document.querySelector("#search-text")?.value),
        history: history.state,
        errors: document.querySelector("dialog")?.open,
      })),
      metrics.documentErrors,
    );
  throw error;
} finally {
  await ctx?.close();
  await stopServer();
  fs.writeFileSync(
    path.join(out, "journey.json"),
    JSON.stringify(metrics, null, 2),
  );
  fs.rmSync(profile, { recursive: true, force: true });
}
