/**
 * Phase 6E.2: the event catalog, what of a search may be reported, the stored choice, the meters, the build configuration and what a finished site may
 * contain. No browser and no network. The website itself is tested in v2-analytics-e2e.mjs.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { analyticsConfig, PRODUCTION_ORIGINS, PRODUCTION_WEB_ID } from "../scripts/analytics-config.mjs";
import { FRAME_PATHS, frameFiles } from "../scripts/analytics-frame.mjs";
import { readCatalog, withCatalog } from "../scripts/android-catalog.mjs";
import { verifyProductSite } from "../scripts/v2-product-site.mjs";
import * as choice from "../src/lib/analytics/consent.ts";
import { CONTEXT, EVENTS, offlineBucket, resultsBucket, routeLabel, ROUTES, turnsBucket, waitBucket, wireParams } from "../src/lib/analytics/events.ts";
import { ListeningMeter } from "../src/lib/analytics/listening.ts";
import { ReadingMeter } from "../src/lib/analytics/reading.ts";
import { searchTerm } from "../src/lib/analytics/search-term.ts";
import { webAdapter } from "../src/lib/analytics/web.ts";
import { assertBuilt, buildSite, cleanCheckout, packageAndroid, syntheticEnv } from "./support/disposable-build.mjs";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { TYPED } from "./support/search-phrases.mjs";
import { buildSyntheticRepo, makeEd25519Key, rejects } from "./support/synthetic-release.mjs";

const read = (file) => fs.readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const SCENARIOS = JSON.parse(read("fixtures/listening.json"));
const HERE = { route: "/verses/search/", app_mode: "browser" };
const line = (name, params) => [name, ...Object.keys(params).sort().map((key) => `${key}=${params[key]}`)].join(" ");

/** Compiles classes of the app together with a small program, by default one of `support/`, and runs it. */
function java(program, classes, input, sources = [`${program}.java`]) {
  const dir = createDisposableDir("fathaker-java-");
  try {
    const main = path.resolve(import.meta.dirname, "../android/app/src/main/java/com/fathaker/app");
    execFileSync("javac", ["-encoding", "UTF-8", "-d", dir, ...classes.map((name) => path.join(main, `${name}.java`)), ...sources.map((file) => path.resolve(import.meta.dirname, "support", file))], { stdio: "pipe" });
    return execFileSync("java", ["-Dfile.encoding=UTF-8", "-cp", dir, `com.fathaker.app.${program}`], { input, encoding: "utf8" });
  } finally {
    removeDisposableDir(dir);
  }
}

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
    for (const [, params] of entries) assert.ok(Object.keys({ ...params, ...CONTEXT }).length + 5 <= 25, "with what the page adds, a GA4 event holds 25");
    assert.ok(new Set(entries.flatMap(([, params]) => Object.keys(params))).size <= 35, "custom dimensions and metrics");
  });

  test("a value is on a short list, a bounded number or the label of one; only a search has text", () => {
    for (const [name, params] of [...entries, ["*", CONTEXT]]) {
      for (const [key, spec] of Object.entries(params)) {
        assert.ok(["choice", "number", "label"].includes(spec.kind) || `${name}.${key}` === "search.search_term", `${name}.${key}`);
        for (const value of spec.values ?? []) assert.match(value, /^[a-z0-9_/]{1,40}$/, `${name}.${key}`);
      }
    }
    for (const label of Object.values(ROUTES)) assert.match(label, /^\/[a-z/]*$/);
  });

  const good = { search_term: "الصبر", term_status: "sent", results: "0", match_mode: "contains", match_style: "default", search_scope: "text", search_step: "first" };
  const { search_term, ...bare } = good;
  /** [event, parameters, what is sent or null] for the website and for the app. */
  const WIRE = [
    ["search", good, good],
    ["search", { ...bare, term_status: "withheld" }, { ...bare, term_status: "withheld" }],
    ["search", bare, null],
    ["search", { ...good, term_status: "withheld" }, null],
    ...["someone@example.org", "example.org", "01001234567", "1 2 3 4 5", "a_b", "https://x", "س".repeat(101), "", 7].map((text) => ["search", { ...good, search_term: text }, null]),
    ["search", { ...good, results: 0 }, null],
    ["search", { ...good, page: "2" }, null],
    ["no_such_event", {}, null],
    ["constructor", {}, null],
    ["*", {}, null],
    ["page_view", {}, {}],
    ["radio_open", { station_id: 30 }, { station_id: "station_30" }],
    ["radio_open", { station_id: 2147483647 }, { station_id: "station_2147483647" }],
    ...[-1, 1.5, 2147483648, null, "30"].map((id) => ["radio_open", { station_id: id }, null]),
    ["search_result_open", { surah_id: 2, ayah_number: 286, selection: "first" }, { surah_id: "surah_002", ayah_number: "ayah_286", selection: "first" }],
    ...[{ surah_id: 0 }, { surah_id: 115 }, { ayah_number: 287 }, { ayah_number: "2:255" }, { page: 42 }].map((bad) => ["search_result_open", { surah_id: 2, ayah_number: 1, selection: "first", ...bad }, null]),
    ["radio_listen", { station_id: 1, listen_seconds: 3601, background_seconds: 0, listen_end: "paused" }, null],
  ];

  test("anything else is dropped as a whole", () => {
    for (const [name, params, sent] of WIRE) {
      assert.deepEqual(wireParams(name, params, HERE), sent && { ...sent, ...HERE }, `${name} ${JSON.stringify(params)}`);
    }
    assert.equal(wireParams("page_view", {}, { ...HERE, route: "/verses/search/?q=x" }), null);
    assert.equal(wireParams("page_view", {}, { app_mode: "browser" }), null);
  });

  test("the Android app holds the same list and checks it in the same way", () => {
    assert.equal(readCatalog(), withCatalog(readCatalog()), "run node scripts/android-catalog.mjs");
    assert.equal(+/CONSENT_CONTRACT = (\d+)/.exec(read("../android/app/src/main/java/com/fathaker/app/Analytics.java"))[1], choice.CONSENT_CONTRACT);
    const cases = WIRE.filter(([, params]) => Object.values(params).every((value) => value !== null && value !== 1.5));
    const lines = cases.map(([name, params]) => [name, ...Object.entries({ ...params, ...HERE }).flatMap(([key, value]) => [key, (typeof value === "number" ? "#" : "") + value])].join("\t"));
    const seen = java("CatalogCases", ["AnalyticsCatalog"], lines.join("\n")).split("\n").slice(0, -1);
    assert.deepEqual(seen, cases.map(([, , sent]) => (sent ? line("sent", { ...sent, ...HERE }) : "null")));
    // What the page has already labelled passes as it is, and only in that form.
    const labels = [["station_30", true], ["station_030", false], ["surah_30", false], ["station_2147483648", false]];
    const again = java("CatalogCases", ["AnalyticsCatalog"], labels.map(([label]) => `radio_open\tstation_id\t${label}\troute\t/\tapp_mode\tandroid`).join("\n"));
    assert.deepEqual(again.split("\n").slice(0, -1).map((text) => text !== "null"), labels.map(([, ok]) => ok));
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
    assert.deepEqual([0, 1, 2, 10, 11, 50, 51, 200, 201].map(resultsBucket), ["0", "1", "2_10", "2_10", "11_50", "11_50", "51_200", "51_200", "over_200"]);
  });

  test("the documentation describes exactly these events and values", () => {
    const doc = read("../../docs/v2/phase6e2-unified-analytics.md");
    const rows = [...doc.matchAll(/^\| `([a-z_]+)` \|(.*)$/gm)].filter(([, name]) => name in EVENTS);
    assert.deepEqual(rows.map(([, name]) => name).sort(), Object.keys(EVENTS).sort());
    for (const [, name, row] of rows) {
      const cell = row.split("|")[1];
      const documented = [...cell.matchAll(/`([a-z_]+)`(?:: ([^;]+))?/g)].map(([, key, values]) => [key, values?.trim()]);
      const expected = Object.entries(EVENTS[name]).map(([key, spec]) => [key,
        spec.kind === "label" || spec.kind === "term" ? undefined : spec.kind === "number" ? `0–${spec.max}` : spec.values.join(", ")]);
      assert.deepEqual(documented, expected, name);
    }
    const blueprint = read("../../docs/v2/phase6e2-ga4-blueprint.md");
    const kinds = (wanted) => [...new Set([...entries.map(([, params]) => params), CONTEXT].flatMap(Object.entries).filter(([key, spec]) => key !== "search_term" && (spec.kind === "number") === wanted).map(([key]) => key))].sort();
    const listed = (heading) => [...blueprint.split(heading)[1].split("\n## ")[0].matchAll(/^\| `([a-z_]+)` \|/gm)].map(([, key]) => key).sort();
    assert.deepEqual(listed("## B. "), kinds(false), "custom dimensions");
    assert.deepEqual(listed("## C. "), kinds(true), "custom metrics");
  });
});

describe("the text of a search", () => {
  const status = (typed, found = 0) => searchTerm(typed, found).term_status;

  test("ordinary searches are reported, found or not, listed nowhere", () => {
    for (const typed of [
      "الرحمن", "محمد", "موسى", "عيسى", "إبراهيم", "رزق", "نور", "هدى", "إيمان", "الصبر", "الطلاق", "الشفاء", "الموت", "الرحمة", "أحمد", "زينب", "سارة", "ali",
      "آيات الصبر", "دعاء إبراهيم", "قصة موسى والخضر", "اللهم صل على محمد", "على كل شي قدير", "حسن الظن بالله", "جمال يوسف", "عيسى بن مريم", "أبو لهب", "إنا اعطيناك",
      "الصبــر  والصلاه", "الرحمان الرحيم", "2:255", "البقرة ٢٥٥", "ayat al kursi", "الرحمن rahman", "آية الكرسي؟", "واحد", "امي",
    ]) assert.equal(status(typed), "sent", typed);
  });

  test("it keeps its spelling and loses only marks, invisible signs, spare spaces and capitals", () => {
    const text = (typed) => searchTerm(typed, 1).search_term;
    assert.equal(text("ٱلرَّحْمَـٰنِ"), "الرحمن");
    assert.equal(text("  الصَّلَوٰةَ   \u200fوَالزكاه "), "الصلوة والزكاه");
    assert.equal(text("شَىْءٍ"), "شىء");
    assert.equal(text("سورة ٢"), "سورة 2");
    assert.equal(text("Rahman"), "rahman");
    assert.notEqual(text("الرحمة"), text("الرحمه"));
  });

  test("contact details, codes, links and numbers are held back in every disguise, whatever was found", () => {
    for (const typed of [
      "sara@example.org", "sara＠example．org", "s a r a @ x", "@sara", "https://example.org/x", "www.example.org", "example.org", "example。org/x?q=1", "a/b", "C:\\x",
      "01001234567", "٠١٠٠١٢٣٤٥٦٧", "۰۱۰۰۱۲۳۴۵۶۷", "010 0123 4567", "0.1.0.0.1", "0\u200b1\u200b0\u200b0\u200b1", "+20 100", "１２３４", "1990", "صفر واحد صفر صفر واحد اثنين",
      "%D8%A7%D9%84", "%2540", "&#1575;", "abc123", "aGVsbG8gd29ybGQ", "eyJhbGciOi", "token=abc", "sk_live_x", "الصبر SECRET610", "a1b2", "xkcdqwertyuiopasdfghjkl", "{x}", "<b>",
    ]) for (const found of [0, 3]) assert.equal(status(typed, found), "withheld", `${typed} ${found}`);
  });

  // Every name, address and secret here is invented.
  const IDENTIFYING = {
    "a postal address": [
      "Zelvia Quillcrest, 17 Canary Lane, Testville", "zelvia quillcrest 17 canary lane", "17 Canary Lane, Testville, CA", "17 canary rd", "canary lane testville", "flat 4 canary house",
      "P O Box 12", "zip code 12", "my address is canary", "عنوان المنزل 12 طريق الكناري مدينة التجربة", "عنوان المنزل ١٢ طريق الكناري مدينة التجربة", "الطريق ١٢ بناية الكناري مدينة التجربة",
      "شارع الكناري", "٧ شارع الكناري", "شقة 5 الدور 3", "عمارة ١٢", "بيت رقم ۷", "عنواني مدينة التجربة", "فيلا الكناري مدينة التجربة", "ص ب ١٢", "الرمز البريدي ١٢", "منزل ١٢، مدينة التجربة",
    ],
    "a secret with its name": [
      "كلمة مرور كناري بنفسجي", "كلمة المرور: كناري", "كلمةالمرور كناري", "كلمه السر كناري", "کلمه مرور کناری", "وكلمة  المرور – كناري".replace("–", "-"), "كَلِمَةُ مُرُورٍ كناري", "الباسورد كناري", "باس وورد كناري",
      "رمز التحقق 12 34", "رمز التحقق ١٢ ٣٤", "رمز التحقق ۱۲-۳۴", "رمز التحقق واحد اثنان ثلاثة", "الرقم السري 12 34", "رقمي السري كناري", "الرمز ١٢ ٣٤", "كود التفعيل كناري", "رقم ١٢ ٣٤", "رقم الحساب ١٢ ٣٤",
      "password blue canary", "passwordcanary", "pass word canary", "p a s s w o r d canary", "pass\u3164word canary", "PIN: 12 34", "verification code 12 34", "otp 12 34", "Bearer cobaltcanary", "user name canary",
    ],
    "a number in groups or another script": ["1 2 3 4", "12-3-4", "98 765", "९ ८", "\u0430bc xyz"],
    "a name, alone or with a way to reach it": [
      "أحمد محمود", "أحمد، محمود", "أحمد محمود ١٧ طريق الكناري", "أحمد موبايل", "بناية أحمد", "هاتف 12 34",
      "Zelvia Quillcrest", "Quillcrest, Zelvia", "Zelvia Q. Quillcrest", "Zelvia J. Q. Quillcrest", "Zelvia-Quillcrest", "Zelvia. Quillcrest", "ZELVIA QUILLCREST", "Zelvia O'Quill", "Zelvia Al-Quillcrest",
    ],
    "a number with its street and place": [
      "17 canary circle, testville, ca", "17 canary cir", "17 canary gardens, testville", "17 canary holm, testville", "testville; 17 canary holm", "17 canary holm - testville",
      "١٧ ش الكناري، الزهور، مدينة التجربة", "١٧ ش. الكناري", "١٧ ش: الكناري", "ش الكناري ١٧", "ق ٣ ش ١٢ م ٥", "١٧ ط الكناري", "ش. الكناري", "ش الكناري، الزهور", "حي الزهور ش الكناري",
      "ميدان الكناري ١٧، الزهور", "ميدان الكناري ١٧", "عمارة الزهور ١٢", "١٢ الزهور، عمارة الكناري", "فيلا الكناري رقم ١٧", "شقة الكناري ٥", "بلوك الزهور ٣ مدينة التجربة",
    ],
    "a number that is called a code": ["رمز المصادقة ٣٤ ٥٦", "رمز المصادقه: 34-56", "كود المصادقة 34", "المصادقة 34 56", "للتحقق 34 56", "الرمز المؤقت ٣٤ ٥٦", "٣٤ ٥٦ الرمز", "رمز التوثيق كناري", "الرقم الشخصي ٣٤ ٥٦", "my code is 34 56"],
  };
  for (const [what, all] of Object.entries(IDENTIFYING)) {
    test(`${what} is held back, whatever was found`, () => {
      for (const typed of all) for (const found of [0, 3]) assert.deepEqual(searchTerm(typed, found), { term_status: "withheld" }, `${typed} ${found}`);
    });
  }

  test("no decision depends on which spaces or digits are typed, or on how many spaces", () => {
    const spaces = ["  ", "     ", "\u00a0", "\u202f", "\u2009", "\u2007", "\u3000", "\t", "\n", "\u00a0 ", " \u200b", "\u200f \u200e", " \u2060"];
    const digits = (text, zero) => text.replace(/[0-9٠-٩]/g, (digit) => String.fromCharCode(zero + (digit.charCodeAt(0) & 15)));
    const texts = [...Object.values(IDENTIFYING).flat(), ...TYPED.map(([typed]) => typed), "البقرة ٢٥٥", "الصبر والصلاة", "sura 2 255", "الحمد لله رب العالمين"];
    for (const text of texts) for (const found of [0, 3]) {
      const wanted = searchTerm(text, found);
      for (const space of spaces) assert.deepEqual(searchTerm(` ${text} `.replaceAll(" ", space), found), wanted, JSON.stringify([text, space, found]));
      for (const zero of [0x30, 0x660, 0x6f0, 0xff10]) assert.deepEqual(searchTerm(digits(text, zero), found), wanted, `${text} ${zero}`);
    }
  });

  test("the searches of the browser and Android tests are decided in the same way with and without a result", () => {
    for (const [typed, , term] of TYPED) for (const found of [0, 3]) {
      assert.deepEqual(searchTerm(typed, found), term === undefined ? { term_status: "withheld" } : { search_term: term, term_status: "sent" }, `${typed} ${found}`);
    }
  });

  test("a reference to the Quran is no address, no code and no name, however it is written", () => {
    for (const typed of [
      "سورة 2، آية 255", "آية رقم 255", "رقم السورة 2 رقم الآية 255", "الآية 255 من سورة البقرة", "البقرة 5 و 6", "2 ق 5", "50 ق والقرآن المجيد", "38 ص", "ص 5", "جزء 30، سورة النبأ", "البقرة، 255", "سورة البقرة - آية 5",
      "Al-Baqarah 255", "Al-Baqarah, Ayah 255", "Al-'Asr", "Al-'Asr 3", "Aal-Imran 5", "An-Nisa", "Ya-Sin", "Ta-Ha", "Surah Al-Kahf, Ayah 10", "Musa and Isa",
      "the heights 46", "walk humbly 25:63", "two gardens 55", "secret of surah 18", "18 a journey", "18 الكهف، موسى", "7 سماوات، الأرض", "للتحقق من الآية 5",
      "شكر", "ش كر", "ما ش الله", "كل ش يء", "كل ش،يء", "الصبر، الصلاة", "التحقق", "رمزا",
      "عنوان السورة ١٨", "آية ٤٢ بعدت عليهم الشقة",
    ]) for (const found of [0, 3]) assert.equal(status(typed, found), "sent", `${typed} ${found}`);
  });

  test("the words of an address, a secret or a name are ordinary words as well", () => {
    for (const typed of [
      "كلمة", "كلمة طيبة", "كلمة سواء", "السر وأخفى", "يعلم السر", "كلمة السر", "رمزا", "الطريق", "بيت العنكبوت", "البيت العتيق", "بيت الله الحرام", "المدينة المنورة", "أهل القرية", "دار السلام", "الحي القيوم",
      "2 255 الحي القيوم", "الشارع الحكيم", "عنوان السورة", "البقرة 2 255", "العنكبوت 29:41", "سورة 18 آية 10", "صفحة 604", "أحمد", "مريم", "هدى", "نور على نور", "دينا قيما", "يا عيسى ابن مريم", "إبراهيم وإسماعيل",
      "ك ه ي ع ص", "الرحماان", "بر الوالدين", "أصحاب الكهف", "Surah Al Baqarah", "the straight way", "password",
    ]) for (const found of [0, 3]) assert.equal(status(typed, found), "sent", `${typed} ${found}`);
    for (const typed of ["عمارة المسجد الحرام", "سورة التوبة آية ١٩ عمارة المسجد الحرام", "موسى نورا", "بعدت عليهم الشقة"]) assert.equal(status(typed, 1), "sent", typed);
  });

  test("full names and personal stories are held back if the Quran does not have the words", () => {
    for (const typed of [
      "أحمد محمد علي", "سارة أحمد", "محمد علي", "محمد إبراهيم", "عبد الله محمد", "عبدالرحمن السيد", "خالد الفقي", "أبو محمد", "فلان بن فلان", "Jane Doe", "ahmed samir",
      "اسمي منى", "اسمي منى وأسكن في القاهرة", "زوجي مريض ماذا أفعل", "رقم تليفوني", "كلمة السر الباسورد", "my password", "sara gmail com",
      "كلمة طويلة جدا فيها أكثر من ثمانية كلمات بدون أي نتيجة",
    ]) {
      assert.equal(status(typed), "withheld", typed);
      assert.deepEqual(Object.keys(searchTerm(typed, 0)), ["term_status"], "and nothing of it is kept");
    }
    assert.equal(status("عيسى ابن مريم", 5), "sent");
    assert.equal(status("إن الذين آمنوا وعملوا الصالحات وأقاموا الصلاة وآتوا الزكاة لهم أجرهم", 1), "sent");
  });

  test("no text, marks alone and too much text have their own answer, and nothing is cut", () => {
    assert.deepEqual([status(""), status("  "), status("\u064b\u0650"), status("؟"), status("س".repeat(100), 1), status("ا".repeat(101), 1)], ["no_text", "no_text", "withheld", "sent", "withheld", "too_long"]);
    const long = Array(20).fill("كلمة").join(" ");
    assert.equal(long.length, 99);
    assert.equal(searchTerm(long, 1).search_term, long);
    assert.equal(status(long + " ثم", 1), "too_long");
  });

  test("what is far too long for a term is not even looked at", () => {
    assert.equal(status("الصبر" + "\u064e".repeat(1000)), "sent");
    assert.equal(status("الصبر" + "\u064e".repeat(2000)), "too_long", "although little would be left of it");
    let read = 0;
    const { normalize } = String.prototype;
    String.prototype.normalize = function (form) { read = Math.max(read, this.length); return normalize.call(this, form); };
    try {
      assert.equal(status("\ufdfa ".repeat(500_000), 3), "too_long");
    } finally {
      String.prototype.normalize = normalize;
    }
    assert.ok(read > 0 && read <= 2000, `${read} characters were read`);
  });
});

test("a refusal removes the two cookies of this environment and no other; without an answer none is touched", () => {
  const removed = [];
  const addEventListener = () => {};
  globalThis.window = { addEventListener };
  globalThis.document = { addEventListener, hasFocus: () => true, visibilityState: "visible", set cookie(text) { removed.push(text); } };
  const removedBy = (config) => {
    const adapter = webAdapter(config);
    adapter.setConsent(null, false);
    assert.deepEqual(removed, []);
    adapter.setConsent("denied", true);
    return removed.splice(0);
  };
  const live = analyticsConfig({ FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web" }, "production");
  assert.deepEqual(removedBy(live), ["", ";domain=fathaker.com"].map((at) => `_ga=;path=/;max-age=0${at}`).concat(["", ";domain=fathaker.com"].map((at) => `_ga_${PRODUCTION_WEB_ID.slice(2)}=;path=/;max-age=0${at}`)));
  assert.deepEqual(removedBy({ id: "G-TEST1", cookies: { prefix: "fathaker_staging", domain: "none" } }), ["fathaker_staging_ga=;path=/;max-age=0", "fathaker_staging_ga_TEST1=;path=/;max-age=0"]);
  delete globalThis.window;
  delete globalThis.document;
});

describe("the stored choice", () => {
  /** A browser of which any part can be broken. */
  let broken, kept, cookie;
  beforeEach(() => {
    [broken, kept, cookie] = [new Set(), new Map(), ""];
    const part = (name, work) => (...args) => {
      if (broken.has(name)) throw new DOMException("no", "QuotaExceededError");
      return work(...args);
    };
    globalThis.localStorage = {
      getItem: part("get", (key) => kept.get(key) ?? null),
      setItem: part("set", (key, value) => void kept.set(key, value)),
      removeItem: part("remove", (key) => void kept.delete(key)),
    };
    globalThis.location = { protocol: "https:" };
    globalThis.document = {
      get cookie() { return part("read cookie", () => cookie)(); },
      set cookie(text) { part("cookie", () => (cookie = text.includes("max-age=0") ? "" : text.split(";")[0]))(); },
    };
  });
  afterEach(() => { for (const name of ["localStorage", "location", "document"]) delete globalThis[name]; });

  const [granted, denied] = ["granted", "denied"].map((answer) => (revision) => ({ answer, revision }));
  const { readDecision, saveDecision: save, UNANSWERED } = choice;
  const now = () => (({ answer, revision }) => ({ answer, revision }))(readDecision());

  test("a new choice is later than all that are known, whatever the clock says", () => {
    const ahead = Date.now() + 1e9;
    assert.deepEqual(choice.decide("denied", ahead), denied(ahead + 1), "although the clock was put back");
    assert.ok(Math.abs(choice.decide("granted", UNANSWERED.revision).revision - Date.now()) < 1000);
    assert.equal(save(denied(ahead + 1)), true);
    assert.deepEqual(now(), denied(ahead + 1));
  });

  test("a refusal of which nobody knows when it was given is stored as older than any choice", () => {
    assert.equal(save(denied(UNANSWERED.revision)), true);
    assert.equal(kept.get(choice.CONSENT_KEY), "denied:0");
    assert.deepEqual(now(), denied(0));
  });

  test("how late a grant is dated is known also where it does not count", () => {
    save(granted(5));
    broken.add("read cookie"); // there may be a refusal in it
    assert.deepEqual(readDecision(), { answer: null, revision: 5, certain: false, blind: false, undated: false });
    broken.add("get");
    assert.deepEqual(readDecision(), { ...UNANSWERED, certain: false, blind: true, undated: false });
    broken.clear();
    assert.deepEqual(readDecision(), { ...granted(5), certain: true, blind: false, undated: false });
    cookie = "fathaker-analytics-refused=1";
    assert.deepEqual(readDecision(), { ...denied(5), certain: true, blind: false, undated: true });
    kept.set(choice.CONSENT_KEY, "denied:6");
    assert.deepEqual(readDecision(), { ...denied(6), certain: true, blind: false, undated: false });
  });

  test("a grant counts only if it can be read back", () => {
    assert.deepEqual(now(), UNANSWERED);
    assert.equal(save(granted(5)), true);
    assert.deepEqual(now(), granted(5));
    kept.clear();
    broken.add("set");
    assert.equal(save(granted(6)), false);
    assert.deepEqual(now(), UNANSWERED);
    broken.add("get");
    assert.deepEqual([save(granted(7)), now()], [false, UNANSWERED]);
    for (const part of ["read cookie", "get"]) { // it was written, but nobody can tell
      broken.clear(); kept.clear();
      broken.add(part);
      assert.equal(save(granted(8)), false, part);
      broken.clear();
      assert.deepEqual(now(), UNANSWERED, "and does not turn up later");
    }
  });

  test("a grant that cannot be stored leaves an earlier refusal alone", () => {
    save(granted(5));
    for (const part of ["set", "remove"]) broken.add(part);
    save(denied(6));
    assert.deepEqual([save(granted(7)), now().answer], [false, "denied"], "which only a cookie holds");
    broken.clear(); kept.clear(); cookie = "";
    save(denied(6));
    broken.add("set");
    assert.deepEqual([save(granted(7)), now()], [false, denied(6)]);
  });

  test("a refusal replaces the grant, or removes it, or outranks it", () => {
    for (const [faults, next] of [
      [[], denied(6)], [["set"], UNANSWERED], [["set", "remove"], denied(5)], [["set", "remove", "get"], denied(5)], [["get"], denied(6)],
      [["cookie"], denied(6)], [["read cookie"], denied(6)], [["cookie", "read cookie"], denied(6)],
    ]) {
      broken.clear(); kept.clear(); cookie = "";
      save(granted(5));
      for (const fault of faults) broken.add(fault);
      assert.equal(save(denied(6)), true, faults.join());
      if (!faults.includes("get")) assert.deepEqual(now(), next, faults.join());
      broken.clear(); // the next start, with a storage that works again
      assert.deepEqual(now(), next, faults.join());
      assert.equal(save(granted(7)), true, "and it can be allowed again");
      assert.deepEqual([now(), cookie], [granted(7), ""]);
    }
  });

  test("a refusal made now sets the cookie again, because a grant in another tab may just be removing it", () => {
    save(granted(5));
    for (const part of ["set", "remove"]) broken.add(part);
    let written = 0;
    const { get, set } = Object.getOwnPropertyDescriptor(document, "cookie");
    Object.defineProperty(document, "cookie", { get, set: (text) => { written++; set(text); } });
    for (const [chosen, wanted] of [[true, 1], [false, 1], [true, 2]]) {
      assert.equal(save(denied(6), chosen), true);
      assert.equal(written, wanted, "and one that is only repeated relies on it");
    }
  });

  test("the cookie, which the server sees, says no more than that there was a refusal", () => {
    save(granted(5));
    for (const part of ["set", "remove"]) broken.add(part);
    save(denied(1766530000123));
    assert.equal(cookie, "fathaker-analytics-refused=1");
  });

  test("a refusal that nothing can hold is not called stored", () => {
    save(granted(5));
    for (const fault of ["set", "remove", "cookie"]) broken.add(fault);
    assert.equal(save(denied(6)), false);
    broken.delete("cookie");
    broken.add("read cookie");
    assert.equal(save(denied(6)), false);
  });

  test("what an earlier version stored is older than any new choice, and anything else is no answer", () => {
    kept.set(choice.CONSENT_KEY, "granted");
    assert.deepEqual(now(), granted(0));
    cookie = "fathaker-analytics-refused=1";
    assert.deepEqual(now(), denied(0));
    cookie = "";
    for (const text of ["granted:", "granted:x", "granted:-1", "granted:1e9", "granted:99999999999999999999", "yes", "", " granted"]) {
      kept.set(choice.CONSENT_KEY, text);
      assert.deepEqual(now(), UNANSWERED, text);
    }
  });

  test("answers to earlier questions are removed and never read", () => {
    for (const key of ["fathaker-analytics-consent", "fathaker-analytics-consent-2"]) kept.set(key, "granted");
    assert.deepEqual(now(), UNANSWERED);
    choice.forgetObsoleteAnswers();
    assert.equal(kept.size, 0);
  });
});

test("in the Android app nothing exists before the page has said that it is allowed", () => {
  const CASES = [
    ["a new user agrees", "start; page unanswered; view; radio; page chosen; view; stored?", "(not allowed); created; on; (allowed); route_view /radio/; grant"],
    ["a start with a stored grant", "stored; start; front; view; radio; page granted; view; radio; page granted", "created; on; (allowed); route_view /radio/; radio_request /radio/; (allowed)"],
    ["away and back", "stored; start; front; page granted; view; back; front; view", "created; on; (allowed); route_view /radio/; screen_view /radio/"],
    ["only the radio runs, then the page opens", "stored; start; radio; radio; page granted; radio", "created; on; (allowed); radio_request /"],
    ["a refusal that could not be stored here", "start; page unanswered; page chosen; disk fails; page refused; view; radio; stored?; start; front; radio; view; page refused; disk works; start; radio; page refused; stored?",
      "(not allowed); created; on; (allowed); off; (not allowed, not saved); grant; (not allowed, not saved); (not allowed); reset"],
    ["neither side could store the refusal, and the page is loaded again", "stored; start; page granted; disk fails; page refused; page granted; view", "created; on; (allowed); off; (not allowed, not saved); off; (not allowed, not saved)"],
    ["only the page has lost the refusal", "stored; start; page granted; page refused; start; page granted; view", "created; on; (allowed); off; (not allowed); (not allowed)"],
    ["a grant that cannot be stored", "start; page unanswered; disk fails; page chosen; view", "(not allowed); (not allowed, not saved)"],
    ["an answer to an earlier question: Firebase still has its identifier, so it is reset before a new one counts", "stored earlier contract; start; radio; page granted; view; stored?; page chosen; view; start; page granted; view",
      "(not allowed); reset; created; off; on; (allowed); route_view /radio/; created; on; (allowed); route_view /radio/"],
    ["Firebase has heard of the refusal, so it is not reset again", "stored; start; page granted; page refused; stored?; start; page refused; page chosen; view", "created; on; (allowed); off; (not allowed); nothing; (not allowed); created; on; (allowed); route_view /radio/"],
    ["a page that asks something else", "start; page chosen other contract; view", "(not allowed)"],
    ["refused and allowed again", "stored; start; page granted; page refused; view; page chosen; view", "created; on; (allowed); off; (not allowed); on; (allowed); route_view /radio/"],
  ];
  const doubles = fs.readdirSync(path.resolve(import.meta.dirname, "support/android")).map((file) => `android/${file}`);
  const seen = java("ConsentCases", ["Analytics", "AnalyticsCatalog"], CASES.map(([, steps]) => steps).join("\n"), doubles).split("\n");
  CASES.forEach(([name, , wanted], i) => assert.equal(seen[i], wanted, name));
});

describe("reading time", () => {
  const MINUTE = 60_000;
  const read = (...steps) => {
    const seen = [];
    const meter = new ReadingMeter((reading) => {
      assert.ok(wireParams("mushaf_reading", reading, HERE));
      seen.push([reading.reading_seconds, reading.page_turns, reading.reading_mode]);
    }, "printed");
    for (const [at, call, ...args] of steps) meter[call](...args, at);
    return seen;
  };
  for (const [name, steps, wanted] of [
    ["two short looks are no reading", [[0, "touch"], [3000, "end"], [10_000, "touch"], [13_000, "end"]], []],
    ["a short look is not added to the next stretch", [[0, "touch"], [4000, "turn"], [4900, "end"], [10_000, "touch"], [15_000, "end"]], [[5, "0", "printed"]]],
    ["each stretch is reported by itself", [[0, "touch"], [6000, "end"], [9000, "touch"], [9500, "turn"], [16_000, "end"]], [[6, "0", "printed"], [7, "1", "printed"]]],
    ["a change of the mode divides", [[0, "touch"], [8000, "changeMode", "flexible"], [11_000, "changeMode", "printed"], [17_000, "end"]], [[8, "0", "printed"], [6, "0", "printed"]]],
    ["five minutes after the last touch it ends", [[0, "touch"], [MINUTE, "touch"], [3 * MINUTE, "tick"], [7 * MINUTE, "tick"], [20 * MINUTE, "end"]], [[360, "0", "printed"]]],
    ["after a rest a new one begins", [[0, "touch"], [60 * MINUTE, "turn"], [60 * MINUTE + 5000, "end"]], [[300, "0", "printed"], [5, "1", "printed"]]],
    ["what was before the consent is left out", [[0, "touch"], [9000, "turn"], [10_000, "forget"], [14_000, "end"], [20_000, "touch"], [30_000, "forget"], [36_000, "end"]], [[6, "0", "printed"]]],
    ["nothing is reported twice", [[0, "touch"], [6000, "end"], [6000, "end"], [400_000, "tick"], [900_000, "end"]], [[6, "0", "printed"]]],
    ["a hidden page does not begin to read by a new consent", [[0, "touch"], [1000, "end"], [2000, "forget"], [90_000, "end"]], []],
  ]) test(name, () => assert.deepEqual(read(...steps), wanted));

  test("four hours are the most", () => {
    const steps = Array.from({ length: 300 }, (_, i) => [i * MINUTE, "touch"]);
    assert.deepEqual(read(...steps, [300 * MINUTE, "end"]), [[14_400, "0", "printed"]]);
  });
});

describe("listening time", () => {
  for (const { name, steps, events } of SCENARIOS) {
    test(name, () => {
      const seen = [];
      const meter = new ListeningMeter((event, params) => {
        assert.ok(wireParams(event, params, HERE), `${event} is in the catalog`);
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
    const input = SCENARIOS.map(({ steps }) => steps.map((step) => step.map((part) => part ?? "-").join("\t")).join("\n")).join("\n\n");
    const output = java("ListeningScenarios", ["ListeningMeter"], input);
    assert.deepEqual(output.split("=\n").slice(0, -1).map((part) => part.trim().split("\n").filter(Boolean)), SCENARIOS.map(({ events }) => events));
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

test("a short part that began at position 0 is kept when the source is released, and a source that never moved is not heard", () => {
  const listened = (...steps) => {
    const seen = [];
    const meter = new ListeningMeter((event, params) => event === "radio_listen" && seen.push([params.listen_end, params.listen_seconds]));
    meter.update({ station: 1, phase: "playing" }, 0, 0);
    for (const [at, media, station, phase] of steps) phase ? meter.update({ station, phase }, at, media) : meter.tick(at, media);
    return seen;
  };
  assert.deepEqual(listened([5000, 0, 2, "loading"]), [["switched", 5]]);
  assert.deepEqual(listened([5000, 0, null, "paused"]), [["stopped", 5]]);
  assert.deepEqual(listened([5000, 0, 1, "error"]), [["error", 5]]);
  assert.deepEqual(listened([5000, 3.2, 1, "error"]), [["error", 3]], "a source that is still there says it exactly");
  assert.deepEqual(listened([5000, 0, 1, "loading"], [9000, 0, 1, "error"]), []);
  assert.deepEqual(listened([15_000, 0], [15_100, 0, 1, "paused"]), []);
});

describe("build configuration", () => {
  const staging = { FATHAKER_ANALYTICS: "staging", FATHAKER_ANALYTICS_TARGET: "web", FATHAKER_ANALYTICS_ID: "G-STAGING01", FATHAKER_ANALYTICS_ORIGIN: "https://staging.example.org" };

  test("off is the default, and each environment has its own target", () => {
    assert.equal(analyticsConfig({}, "production"), null);
    assert.equal(analyticsConfig({ FATHAKER_ANALYTICS: "off" }, "private_development"), null);
    assert.deepEqual(analyticsConfig({ FATHAKER_ANALYTICS: "debug" }, "private_development"), { environment: "debug" });
    assert.deepEqual(analyticsConfig(staging, "production"), { environment: "staging", target: "web", id: "G-STAGING01", origins: ["https://staging.example.org"], cookies: { prefix: "fathaker_staging", domain: "none" } });
    const live = { FATHAKER_ANALYTICS: "production", FATHAKER_ANALYTICS_TARGET: "web" };
    assert.deepEqual(analyticsConfig(live, "production"), { environment: "production", target: "web", id: "G-6NHQ4PT7XH", origins: PRODUCTION_ORIGINS, cookies: { prefix: "", domain: "fathaker.com" } });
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
      ...["https://fathaker.com", "https://staging.fathaker.com"].map((origin) => [{ ...staging, FATHAKER_ANALYTICS_ORIGIN: origin }, "production", /live website/]),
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
