// Explicit opt-in. Two station hosts and two recording hosts, serial playback,
// same stored URL, no files saved, no credentials, no retries or alternate media.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = new URL(process.env.PREVIEW_ORIGIN).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
assert.equal(process.env.CHECK_PUBLIC_MEDIA, "1");
const get = async (path) => (await fetch(origin + path)).json();
const manifest = await get("/content/manifest.json");
assert.equal(manifest.source, "local-snapshot");
const book = await get("/content/" + manifest.sha256 + ".json");
const catalog = await get("/local-media/catalog.json");
const browser = await chromium.launch();
try {
  for (const [mode, map, hosts] of [
    [
      "live",
      Object.entries(catalog.stations).map(([id, v]) => [id, v.url]),
      ["qurango.net", "backup.qurango.net"],
    ],
    [
      "recording",
      Object.entries(catalog.audio),
      ["cdn.alquran.cloud", "cdn.islamic.network"],
    ],
  ]) {
    for (const host of hosts) {
      const sample = map.find(
        ([, url]) => url && new URL(url).hostname === host,
      );
      if (!sample) {
        console.log(
          JSON.stringify({
            mode,
            host,
            status: "UNRUN",
            reason: "no stored URL",
          }),
        );
        continue;
      }
      const [id, url] = sample;
      const evidence = {
        mode,
        id,
        host,
        network: [],
        errors: [],
        bytesObserved: 0,
        advanced: false,
      };
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      // Abort other origins, including off-list redirects.
      await ctx.route("**/*", (r) => {
        const dest = new URL(r.request().url());
        if (
          dest.origin === origin ||
          (dest.protocol === "https:" &&
            dest.hostname === host &&
            r.request().resourceType() === "media")
        )
          return r.continue();
        return r.abort();
      });
      const client = await ctx.newCDPSession(page);
      const media = new Set();
      await client.send("Network.enable");
      client.on("Network.requestWillBeSent", (r) => {
        if (new URL(r.request.url).hostname === host) {
          media.add(r.requestId);
          if (r.redirectResponse)
            evidence.network.push({ redirect: r.redirectResponse.status });
        }
      });
      client.on("Network.responseReceived", (r) => {
        if (media.has(r.requestId))
          evidence.network.push({
            code: r.response.status,
            type: r.response.mimeType,
            protocol: r.response.protocol,
          });
      });
      client.on("Network.loadingFailed", (r) => {
        if (media.has(r.requestId)) evidence.errors.push(r.errorText);
      });
      client.on("Network.dataReceived", (r) => {
        if (media.has(r.requestId)) {
          evidence.bytesObserved += r.dataLength;
          if (evidence.bytesObserved > 384 * 1024)
            void client.send("Page.stopLoading").catch(() => {});
        }
      });
      try {
        const station = book.stations.find((s) => s.id === Number(id));
        await page.goto(
          origin +
            (mode === "live"
              ? "/radio/" + encodeURIComponent(station.slug) + "/"
              : "/"),
        );
        await page
          .locator("#status[data-ready=true]")
          .waitFor({ state: "attached", timeout: 90000 });
        if (mode === "live")
          await page.locator(".detail-play-btn:enabled").click();
        else
          await page.evaluate((url) => {
            const a = document.querySelector("audio");
            a.src = url;
            void a.play().catch(() => {});
          }, url);
        await page.waitForFunction(
          () => {
            const a = document.querySelector("audio");
            return a.error || (!a.paused && a.currentTime > 0.18);
          },
          null,
          { timeout: 11000 },
        );
        Object.assign(
          evidence,
          await page.evaluate(() => {
            const a = document.querySelector("audio");
            return {
              advanced: !a.paused && a.currentTime > 0.18,
              position: a.currentTime,
              mediaError: a.error?.code,
              phase: document.querySelector("#bottom-player")?.dataset.phase,
            };
          }),
        );
        if (evidence.advanced && mode === "live") {
          await page.evaluate(
            () => (window.sampleAudio = document.querySelector("audio")),
          );
          await page
            .locator(".primary-navigation a[href='/verses/search/']")
            .click();
          evidence.continuedOnSearch = await page.evaluate(
            () =>
              window.sampleAudio === document.querySelector("audio") &&
              !window.sampleAudio.paused,
          );
        }
      } catch (e) {
        evidence.errors.push(e.message.split("\n")[0]);
      } finally {
        await ctx.close();
      }
      console.log(
        JSON.stringify({
          ...evidence,
          status: evidence.advanced ? "PASS" : "FAIL",
        }),
      );
    }
  }
} finally {
  await browser.close();
}
