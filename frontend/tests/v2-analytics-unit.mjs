/**
 * Phase 6E.2: the event catalog, the listening meter, the build configuration and what a finished site may
 * contain. No browser and no network. The website itself is tested in v2-analytics-e2e.mjs.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { analyticsConfig, PRODUCTION_ORIGINS, PRODUCTION_WEB_ID } from "../scripts/analytics-config.mjs";
import { FRAME_PATHS, frameFiles } from "../scripts/analytics-frame.mjs";
import { verifyProductSite } from "../scripts/v2-product-site.mjs";
import { EVENTS, lengthBucket, offlineBucket, resultsBucket, routeLabel, ROUTES, turnsBucket, waitBucket, wireParams } from "../src/lib/analytics/events.ts";
import { ListeningMeter } from "../src/lib/analytics/listening.ts";
import { SEARCH_TERMS, searchTerm } from "../src/lib/analytics/search-terms.ts";
import { normalizeUthmaniFolded as normalize } from "../src/lib/v2/search.ts";
import { assertBuilt, buildSite, cleanCheckout, packageAndroid, syntheticEnv } from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { buildSyntheticRepo, makeEd25519Key, rejects } from "./support/synthetic-release.mjs";

const read = (file) => fs.readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const SCENARIOS = JSON.parse(read("fixtures/listening.json"));
const line = (name, params) => [name, ...Object.keys(params).sort().map((key) => `${key}=${params[key]}`)].join(" ");

describe("event catalog", () => {
  const entries = Object.entries(EVENTS);

  test("names and sizes follow the GA4 rules for websites and apps", () => {
    // Reserved for websites and for apps: https://support.google.com/analytics/answer/13316687. `page_view`
    // is reserved as an automatic event, and documented to be sent by hand when the automatic one is off.
    const reserved = `ad_activeview ad_click ad_exposure ad_impression ad_query ad_reward adunit_exposure app_clear_data app_exception app_install
      app_remove app_store_refund app_store_subscription_cancel app_store_subscription_renew app_update app_upgrade click dynamic_link_app_open
      dynamic_link_app_update dynamic_link_first_open error file_download firebase_campaign firebase_in_app_message_action
      firebase_in_app_message_dismiss firebase_in_app_message_impression first_open first_visit form_start form_submit in_app_purchase
      notification_dismiss notification_foreground notification_open notification_receive notification_send os_update scroll session_start
      user_engagement view_complete video_progress video_start view_search_results`.split(/\s+/);
    const names = [...entries.map(([name]) => name), ...new Set(entries.flatMap(([, params]) => Object.keys(params)))];
    for (const name of names) {
      assert.match(name, /^[a-z][a-z0-9_]{0,39}$/);
      assert.doesNotMatch(name, /^(?:firebase_|google_|ga_|gtag|query_id|_)/);
      assert.ok(!reserved.includes(name), name);
      assert.ok(!["currency", "session_id", "user_id", "uid", "sid", "cid", "customer_id"].includes(name), name);
    }
    for (const [, params] of entries) assert.ok(Object.keys(params).length <= 5);
    assert.ok(new Set(entries.flatMap(([, params]) => Object.keys(params))).size <= 35, "custom dimensions and metrics");
  });

  test("a value is on a short list, a bounded number or the label of one, and never text", () => {
    for (const [name, params] of entries) {
      for (const [key, spec] of Object.entries(params)) {
        assert.ok(["choice", "number", "label"].includes(spec.kind), `${name}.${key}`);
        for (const value of spec.values ?? []) assert.match(value, /^[a-z0-9_/]{1,40}$/, `${name}.${key}`);
      }
    }
    for (const label of Object.values(ROUTES)) assert.match(label, /^\/[a-z/]*$/);
  });

  test("anything else is dropped as a whole", () => {
    const good = { match_mode: "contains", match_style: "default", search_scope: "text", results: "1", quran_term: "unlisted" };
    assert.deepEqual(wireParams("quran_search", good), good);
    for (const bad of [
      { ...good, search_term: "الرحمن" }, { ...good, results: "الرحمن" }, { ...good, results: 0 }, { match_mode: "contains" }, { ...good, match_mode: ["contains"] },
      { ...good, quran_term: "الرحمن" }, { ...good, quran_term: "ahmad" }, { ...good, quran_term: "a@example.org" }, { ...good, results: "0" },
    ]) assert.equal(wireParams("quran_search", bad), null);
    assert.equal(wireParams("no_such_event", {}), null);
    assert.equal(wireParams("constructor", {}), null);
    assert.deepEqual(wireParams("radio_open", { station_id: 30 }), { station_id: "station_30" });
    for (const id of ["30", -1, 1.5, NaN, 2 ** 40, null, undefined]) assert.equal(wireParams("radio_open", { station_id: id }), null);
    const opened = { surah_id: 2, ayah_number: 286, selection: "first" };
    assert.deepEqual(wireParams("search_result_open", opened), { surah_id: "surah_002", ayah_number: "ayah_286", selection: "first" });
    for (const bad of [{ surah_id: 0 }, { surah_id: 115 }, { ayah_number: 0 }, { ayah_number: 287 }, { ayah_number: "2:255" }, { page: 42 }]) {
      assert.equal(wireParams("search_result_open", { ...opened, ...bad }), null);
    }
    assert.equal(wireParams("quran_search_empty", { match_mode: "contains", query_length: "6_15", quran_term: "unlisted" }), null, "a failed search says no more");
    assert.equal(wireParams("radio_listen", { station_id: 1, listen_seconds: 3601, background_seconds: 0, listen_end: "paused" }), null);
  });

  test("addresses become fixed names", () => {
    assert.equal(routeLabel("/radio/[slug]"), "/radio/station/");
    for (const id of [null, undefined, "/verses/mushaf/#page=5&ayah=2:255", "constructor"]) assert.equal(routeLabel(id), "/other/");
    const pages = fs.readdirSync(path.resolve(import.meta.dirname, "../src/routes"), { recursive: true })
      .filter((file) => path.basename(file) === "+page.svelte").map((file) => "/" + path.dirname(file).replace(/^\.$/, ""));
    assert.deepEqual(pages.sort(), Object.keys(ROUTES).sort(), "every page has a name");
  });

  test("steps begin and end where their names say", () => {
    assert.deepEqual([999, 1000, 2999, 3000, 9999, 10000].map(waitBucket), ["under_1s", "1_3s", "1_3s", "3_10s", "3_10s", "over_10s"]);
    assert.deepEqual([59_999, 60_000, 3_600_000].map(offlineBucket), ["under_1m", "1_10m", "over_60m"]);
    assert.deepEqual([0, 1, 2, 5, 6, 20, 21].map(turnsBucket), ["0", "1", "2_5", "2_5", "6_20", "6_20", "over_20"]);
    assert.deepEqual([1, 2, 10, 11, 50, 51, 200, 201].map(resultsBucket), ["1", "2_10", "2_10", "11_50", "11_50", "51_200", "51_200", "over_200"]);
    assert.deepEqual([0, 1, 5, 6, 15, 16, 40, 41].map(lengthBucket), ["0", "1_5", "1_5", "6_15", "6_15", "16_40", "16_40", "over_40"]);
  });

  test("the documentation describes exactly these events and values", () => {
    const doc = read("../../docs/v2/phase6e2-unified-analytics.md");
    const rows = [...doc.matchAll(/^\| `([a-z_]+)` \|(.*)$/gm)].filter(([, name]) => name in EVENTS);
    assert.deepEqual(rows.map(([, name]) => name).sort(), Object.keys(EVENTS).sort());
    for (const [, name, row] of rows) {
      const cell = row.split("|")[1];
      const documented = [...cell.matchAll(/`([a-z_]+)`(?:: ([^;]+))?/g)].map(([, key, values]) => [key, values?.trim()]);
      const expected = Object.entries(EVENTS[name]).map(([key, spec]) => [key,
        spec.kind === "label" ? undefined : spec.kind === "number" ? `0–${spec.max}` : key === "route" ? "a fixed page name" : key === "quran_term" ? "a name of the list in §6, unlisted, no_text" : spec.values.join(", ")]);
      assert.deepEqual(documented, expected, name);
    }
    const terms = [...doc.matchAll(/^\| `([a-z_]+)` \| ([\u0600-\u06ff ،]+) \|$/gm)].map(([, name, forms]) => [name, forms.split("، ")]);
    assert.deepEqual(Object.fromEntries(terms), SEARCH_TERMS, "the list of search terms");
    const blueprint = read("../../docs/v2/phase6e2-ga4-blueprint.md");
    const kinds = (wanted) => [...new Set(entries.flatMap(([, params]) => Object.entries(params)).filter(([key, spec]) => key !== "route" && (spec.kind === "number") === wanted).map(([key]) => key))].sort();
    const listed = (heading) => [...blueprint.split(heading)[1].split("\n## ")[0].matchAll(/^\| `([a-z_]+)` \|/gm)].map(([, key]) => key).sort();
    assert.deepEqual(listed("## B. "), kinds(false), "custom dimensions");
    assert.deepEqual(listed("## C. "), kinds(true), "custom metrics");
  });
});

describe("search terms", () => {
  const term = (typed) => searchTerm(typed, normalize);

  test("a listed search is known in every spelling of the search, and only as a whole", () => {
    for (const typed of ["الصبر", " الصَّبْرِ ", "الصـــبر"]) assert.equal(term(typed), "patience", typed);
    for (const typed of ["قرآن", "قران", "القُرْءَان".replace("ءَا", "آ")]) assert.equal(term(typed), "quran", typed);
    for (const typed of ["إن الله مع الصابرين", "ان  الله مع الصابرين", "إِنَّ ٱللَّهَ مَعَ ٱلصَّابِرِينَ"]) assert.equal(term(typed), "phrase_with_the_patient", typed);
    assert.equal(term("صلاه"), "prayer");
    assert.equal(term("ٱلْهُدَىٰ"), "guidance");
    for (const typed of ["", "   "]) assert.equal(term(typed), "no_text");
  });

  test("everything else is unlisted, above all names and personal details", () => {
    for (const typed of [
      "محمد", "مريم", "يوسف", "إبراهيم", "نور", "هدى", "إيمان", "آية", "رحمة", "رمضان", "دعاء", "الصبر محمد", "الصبر 01001234567",
      "أحمد محمد علي", "01001234567", "٠١٠٠١٢٣٤٥٦٧", "someone@example.org", "https://example.org/?q=الصبر", "patience", "unlisted ", "constructor", "__proto__",
      "طلاق", "مرض", "الموت", "ص", "الصب",
    ]) assert.equal(term(typed), "unlisted", typed);
  });

  test("names of the list are few, short and distinct, and no text stands for two", () => {
    const names = Object.keys(SEARCH_TERMS);
    assert.ok(names.length <= 100);
    for (const name of names) assert.match(name, /^[a-z][a-z_]{0,39}$/);
    const forms = Object.values(SEARCH_TERMS).flat().map(normalize);
    assert.equal(new Set(forms).size, forms.length);
  });

  test("every listed text stands in the verified Quran text", { skip: !process.env.P5_PUBLISHED_REPO && "needs the private release" }, () => {
    const packs = path.join(process.env.P5_PUBLISHED_REPO, "packs");
    const pack = JSON.parse(fs.readFileSync(path.join(packs, fs.readdirSync(packs).find((f) => /^quran-search\.\w+\.json$/.test(f))), "utf8"));
    const verses = [...pack.legacyCompat.plain, ...pack.uthmaniNoTashkeel].map(normalize);
    assert.equal(verses.length, 2 * 6236);
    for (const [name, forms] of Object.entries(SEARCH_TERMS)) {
      for (const form of forms) assert.ok(verses.some((verse) => verse.includes(normalize(form))), `${name}: ${form}`);
    }
  });
});

describe("listening time", () => {
  for (const { name, steps, events } of SCENARIOS) {
    test(name, () => {
      const seen = [];
      const meter = new ListeningMeter((event, params) => {
        assert.ok(wireParams(event, params), `${event} is in the catalog`);
        seen.push(line(event, params));
      });
      for (const [at, call, station, phase, error] of steps) {
        if (call === "update") meter.update({ station, phase, error }, at);
        else meter[call](at);
      }
      assert.deepEqual(seen, events);
    });
  }

  test("the meter of the Android app gives the same answers", () => {
    const dir = createDisposableDir("fathaker-meter-");
    try {
      const main = path.resolve(import.meta.dirname, "../android/app/src");
      execFileSync("javac", ["-d", dir, path.join(main, "main/java/com/fathaker/app/ListeningMeter.java"), path.resolve(import.meta.dirname, "support/ListeningScenarios.java")], { stdio: "pipe" });
      const input = SCENARIOS.map(({ steps }) => steps.map((step) => step.map((part) => part ?? "-").join("\t")).join("\n")).join("\n\n");
      const output = execFileSync("java", ["-cp", dir, "com.fathaker.app.ListeningScenarios"], { input, encoding: "utf8" });
      assert.deepEqual(output.split("=\n").slice(0, -1).map((part) => part.trim().split("\n").filter(Boolean)), SCENARIOS.map(({ events }) => events));
    } finally {
      removeDisposableDir(dir);
    }
  });

  test("audio that stands still is not heard, whatever the clock says", () => {
    const seen = [];
    const meter = new ListeningMeter((event, params) => seen.push(line(event, params)));
    meter.update({ station: 1, phase: "playing" }, 0, 0);
    meter.tick(15_000, 15);
    meter.tick(3_600_000, 16); // the computer slept for an hour
    meter.update({ station: 1, phase: "paused" }, 3_620_000, 0); // the source was released before the pause was reported
    assert.equal(seen.at(-1), "radio_listen background_seconds=0 listen_end=paused listen_seconds=36 station_id=1");
  });
});

describe("build configuration", () => {
  const staging = { FATHAKER_ANALYTICS: "staging", FATHAKER_ANALYTICS_TARGET: "web", FATHAKER_ANALYTICS_ID: "G-STAGING01", FATHAKER_ANALYTICS_ORIGIN: "https://staging.example.org" };

  test("off is the default, and each environment has its own target", () => {
    assert.equal(analyticsConfig({}, "production"), null);
    assert.equal(analyticsConfig({ FATHAKER_ANALYTICS: "off" }, "private_development"), null);
    assert.deepEqual(analyticsConfig({ FATHAKER_ANALYTICS: "debug" }, "private_development"), { environment: "debug" });
    assert.deepEqual(analyticsConfig(staging, "production"), { environment: "staging", target: "web", id: "G-STAGING01", origins: ["https://staging.example.org"] });
    const live = { FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web" };
    assert.deepEqual(analyticsConfig(live, "production"), { environment: "production", target: "web", id: "G-6NHQ4PT7XH", origins: PRODUCTION_ORIGINS });
    assert.deepEqual(analyticsConfig({ ...live, FATHAKER_ANALYTICS_TARGET: "android" }, "production"), { environment: "production", target: "android" });
  });

  test("missing, unknown and contradictory settings are refused", () => {
    const cases = [
      [{ ...staging, FATHAKER_ANALYTICS: "" }, "production", /no meaning/],
      [{ ...staging, FATHAKER_ANALYTICS: "live" }, "production", /must be off/],
      [{ ...staging, FATHAKER_ANALYTICS: "debug" }, "private_development", /no meaning/],
      [{ FATHAKER_ANALYTICS: "debug" }, "production", /private development builds/],
      [{ ...staging, FATHAKER_ANALYTICS_TARGET: "" }, "production", /web or android/],
      [{ ...staging, FATHAKER_ANALYTICS_TARGET: "android" }, "production", /no meaning/],
      [{ ...staging, FATHAKER_ANALYTICS_ID: "" }, "production", /measurement ID/],
      [{ ...staging, FATHAKER_ANALYTICS_ID: "UA-123-1" }, "production", /measurement ID/],
      [{ ...staging, FATHAKER_ANALYTICS_ID: PRODUCTION_WEB_ID }, "production", /must not report to the live property/],
      [{ ...staging, FATHAKER_ANALYTICS_ORIGIN: "" }, "production", /exact https origin/],
      [{ ...staging, FATHAKER_ANALYTICS_ORIGIN: "https://*" }, "production", /exact https origin/],
      [{ ...staging, FATHAKER_ANALYTICS_ORIGIN: "https://staging.example.org/" }, "production", /exact https origin/],
      [{ ...staging, FATHAKER_ANALYTICS_ORIGIN: "http://127.0.0.1:4200" }, "production", /exact https origin/],
      [{ ...staging, FATHAKER_ANALYTICS_ORIGIN: "https://fathaker.com" }, "production", /live website/],
      [{ FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web" }, "private_development", /private development build/],
      [{ FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web", FATHAKER_ANALYTICS_ID: "G-STAGING01" }, "production", /live property is/],
      [{ FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web", FATHAKER_ANALYTICS_ORIGIN: "https://x.org" }, "production", /no meaning/],
    ];
    for (const [env, mode, why] of cases) assert.throws(() => analyticsConfig(env, mode), (err) => /^ANALYTICS_CONFIG_INVALID/.test(err.message) && why.test(err.message), JSON.stringify(env));
  });

  test("the frame of the live website stays silent anywhere else", () => {
    const config = analyticsConfig({ FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web" }, "production");
    const start = (origin, framed = true) => {
      const added = [];
      const window = { frameElement: null };
      window.parent = framed ? {} : window;
      const document = { documentElement: { style: {} }, head: { append: (tag) => added.push(tag.src) }, createElement: () => ({}) };
      runInNewContext(frameFiles(config)[FRAME_PATHS[1]], { window, document, location: { origin } });
      return added;
    };
    assert.deepEqual(start("https://fathaker.com"), ["https://www.googletagmanager.com/gtag/js?id=G-6NHQ4PT7XH"]);
    for (const origin of ["http://127.0.0.1:4200", "https://staging.fathaker.com", "https://localhost", "null"]) assert.deepEqual(start(origin), []);
    assert.deepEqual(start("https://fathaker.com", false), [], "opened by itself");
  });
});

describe("finished sites", { concurrency: 4 }, () => {
  let tmp, roots, repos, frontend;
  const sites = {};
  const WEB = { FATHAKER_ANALYTICS: "staging", FATHAKER_ANALYTICS_TARGET: "web", FATHAKER_ANALYTICS_ID: "G-STAGING01", FATHAKER_ANALYTICS_ORIGIN: "https://staging.example.org" };
  before(async () => {
    tmp = createDisposableDir("fathaker-analytics-");
    frontend = cleanCheckout(tmp);
    const privateKey = makeEd25519Key("syn-private-k1", "private_development");
    const publicKey = makeEd25519Key("syn-prod-k9");
    roots = [privateKey.trustRoot, publicKey.trustRoot];
    repos = {
      private_development: buildSyntheticRepo(tmp, { trustDomain: "private_development", publicationMode: "private_development", channelName: "private-dev", signingKeys: [privateKey] }).repoDir,
      production: buildSyntheticRepo(tmp, { signingKeys: [publicKey] }).repoDir,
    };
    const build = async (name, mode, env) => {
      sites[name] = path.join(tmp, name);
      const result = assertBuilt(await buildSite(cleanCheckout(tmp), { out: sites[name], repo: repos[mode], mode, roots, env }));
      return result;
    };
    await Promise.all([
      build("off", "private_development", {}),
      build("staging", "private_development", WEB),
      build("live", "production", { FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web" }),
      build("app", "private_development", { FATHAKER_ANALYTICS: "staging", FATHAKER_ANALYTICS_TARGET: "android" }),
      build("debug", "private_development", { FATHAKER_ANALYTICS: "debug" }),
    ]);
  });
  after(() => removeDisposableDir(tmp));

  const names = (site, needle) => fs.readdirSync(site, { recursive: true }).filter((f) => fs.statSync(path.join(site, f)).isFile() && fs.readFileSync(path.join(site, f)).includes(needle)).sort();
  const policy = (site) => /http-equiv="content-security-policy" content="([^"]+)"/i.exec(fs.readFileSync(path.join(site, "index.html"), "utf8"))[1];
  const verify = (site) => verifyProductSite(site, { allowRemoteContent: true, overrideTrustRoots: roots, syntheticPackagingTest: true });

  test("only a website build names Google, only in the frame, and only the public one the live property", () => {
    for (const name of ["off", "app", "debug"]) {
      assert.deepEqual([names(sites[name], "googletagmanager"), names(sites[name], "G-6NHQ4PT7XH"), names(sites[name], "G-STAGING01")], [[], [], []], name);
      assert.ok(!fs.existsSync(path.join(sites[name], "analytics")));
    }
    assert.deepEqual(names(sites.staging, "googletagmanager"), ["analytics/frame.html", "analytics/frame.js"]);
    assert.deepEqual(names(sites.staging, "G-6NHQ4PT7XH"), []);
    const live = names(sites.live, "G-6NHQ4PT7XH");
    assert.ok(live.includes("analytics/frame.js") && live.every((f) => !/^(?:content-v2|radio|verses)\//.test(f)));
  });

  test("the policy of the app's own pages is the same with and without analytics", () => {
    const strip = (text) => text.replace(/'sha256-[^']+'/g, "HASH");
    for (const name of ["staging", "app", "debug"]) assert.equal(strip(policy(sites[name])), strip(policy(sites.off)));
    assert.doesNotMatch(policy(sites.staging), /google|unsafe-eval/);
    const frame = fs.readFileSync(path.join(sites.staging, "analytics/frame.html"), "utf8");
    assert.match(frame, /default-src 'none'; script-src 'self' https:\/\/www\.googletagmanager\.com;/);
    assert.doesNotMatch(frame, /unsafe|\*\.google\.com|doubleclick/);
  });

  test("a site is refused when its frame or its bundle does not fit its record", async () => {
    const changed = (site, change) => {
      const copy = path.join(fs.mkdtempSync(path.join(tmp, "copy-")), "site");
      fs.cpSync(site, copy, { recursive: true });
      change(copy);
      return copy;
    };
    await verify(sites.staging);
    const add = (rel, text) => (copy) => (fs.mkdirSync(path.dirname(path.join(copy, rel)), { recursive: true }), fs.appendFileSync(path.join(copy, rel), text));
    await rejects(verify(changed(sites.off, add("analytics/frame.js", "x"))), "ANALYTICS_MISMATCH", /frame\.js/);
    await rejects(verify(changed(sites.staging, add("analytics/frame.js", "x"))), "ANALYTICS_MISMATCH", /frame\.js/);
    await rejects(verify(changed(sites.off, add("index.html", "https://www.googletagmanager.com/gtag/js"))), "ANALYTICS_LEAK", /index\.html/);
    await rejects(verify(changed(sites.staging, add("index.html", "G-6NHQ4PT7XH"))), "ANALYTICS_LEAK", /live property/);
  });

  test("an app is not packaged from a website build, and says which analytics it has", async () => {
    const env = { ...syntheticEnv(roots) };
    const web = await packageAndroid(frontend, tmp, sites.staging, env);
    assert.notEqual(web.status, 0);
    assert.match(web.stderr, /ANALYTICS_TARGET_CONFLICT/);
    assert.equal(web.containerRuns, 0);
    const debug = await packageAndroid(frontend, tmp, sites.debug, env);
    assert.equal(debug.status, 0, debug.stderr);
    assert.match(debug.stdout, /SITE_VERIFIED .* analytics=debug /);
  });

  test("a private build cannot be made to report to the live property", async () => {
    const out = path.join(tmp, "refused");
    const result = await buildSite(frontend, { out, repo: repos.private_development, mode: "private_development", roots, env: { ...WEB, FATHAKER_ANALYTICS_ID: PRODUCTION_WEB_ID } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ANALYTICS_CONFIG_INVALID/);
    assert.ok(!fs.existsSync(out));
  });
});
