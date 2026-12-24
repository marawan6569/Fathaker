/**
 * Phase 6E.2: what the search page shows belongs to one search, however late, in whatever order or wrongly its worker
 * answers. The answers come from the real search. The page itself is tested in v2-search-e2e.mjs.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { get } from "svelte/store";
import { BATCH, SearchSession } from "../src/lib/v2/search-session.ts";
import { createDisposableDir, removeDisposableDir } from "./support/disposable-dir.mjs";
import { searchOracle, wideCorpus } from "./support/search-corpus.mjs";
import { buildSyntheticRepo, makeEd25519Key } from "./support/synthetic-release.mjs";

describe("the search that is shown", () => {
  let tmp, oracle;
  before(() => {
    tmp = createDisposableDir("fathaker-search-");
    const signingKeys = [makeEd25519Key("syn-private-k1", "private_development")];
    const { repoDir } = buildSyntheticRepo(tmp, { trustDomain: "private_development", publicationMode: "private_development", channelName: "private-dev", signingKeys, packMutator: wideCorpus });
    oracle = searchOracle(repoDir);
  });
  after(() => removeDisposableDir(tmp));

  /** A session whose worker answers when the test says so. */
  function page() {
    const asked = []; // every request, with its worker
    const workers = [];
    const session = new SearchSession(() => {
      const worker = { postMessage: (message) => asked.push({ worker, message: structuredClone(message) }), terminate: () => (worker.ended = true) };
      workers.push(worker);
      return worker;
    }, "test-db");
    const state = () => get(session.state);
    const answer = ({ worker, message: { seq, query, releaseId } }, change = {}) => {
      const { hits, total, matchMode, profileMode, algorithmVersion } = oracle.answer(query);
      worker.onmessage({ data: { kind: "result", seq, releaseId, hits, total, matchMode, profileMode, algorithmVersion, ...change } });
    };
    const fail = ({ worker, message: { seq } }, error = "not now") => worker.onmessage({ data: { kind: "error", seq, error } });
    /** Heading, total and rows are those of one search, from its beginning and without a gap. */
    const consistent = (why) => {
      const { shown } = state();
      if (!shown) return;
      const { text, offset, limit, ...options } = shown.query;
      assert.deepEqual([offset, limit], [undefined, undefined], "what is searched for has no page");
      const { total, rows } = oracle.find(text, options);
      assert.equal(shown.total, total, why);
      assert.deepEqual(shown.hits.map(({ verseKey }) => verseKey), rows.slice(0, shown.hits.length), why);
      assert.ok(shown.hits.length === total || (shown.hits.length >= BATCH && shown.hits.length % BATCH === 0), `${why}: ${shown.hits.length} of ${total}`);
    };
    return { session, asked, workers, state, answer, fail, consistent };
  }
  /** What is shown, in short. */
  const sees = ({ state, consistent }) => {
    consistent("");
    const { shown, awaited, failed } = state();
    return [shown?.query.text, shown?.hits.length, awaited?.query.text, failed?.query.text];
  };
  const words = (text) => ({ text });

  test("the next rows cannot be asked for while another search is on its way", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.answer(p.asked[0]);
    p.session.find(words("جبل"), "r1");
    p.session.more("r1");
    assert.equal(p.asked.length, 2, "nothing is asked for");
    assert.deepEqual(sees(p), ["نهر", 12, "جبل", undefined]);
    p.answer(p.asked[1]);
    assert.deepEqual(sees(p), ["جبل", 12, undefined, undefined]);
    p.session.more("r1");
    assert.deepEqual([p.asked[2].message.query.text, p.asked[2].message.query.offset, p.asked[2].message.query.limit], ["جبل", 12, 12]);
    p.answer(p.asked[2]);
    assert.deepEqual(sees(p), ["جبل", 24, undefined, undefined]);
  });

  test("a new search gives up the rows that the last one still waits for, whichever answer comes first", () => {
    for (const order of [[1, 2], [2, 1]]) {
      const p = page();
      p.session.find(words("نهر"), "r1");
      p.answer(p.asked[0]);
      p.session.more("r1");
      p.session.find(words("جبل"), "r1");
      for (const i of order) p.answer(p.asked[i]);
      assert.deepEqual(sees(p), ["جبل", 12, undefined, undefined]);
      for (const request of p.asked) p.answer(request); // everything a second time
      assert.deepEqual(sees(p), ["جبل", 12, undefined, undefined]);
    }
  });

  test("only the last of many searches is shown", () => {
    const p = page();
    for (const text of ["نهر", "جبل", "نهر", "قلم", "مصباح"]) p.session.find(words(text), "r1");
    for (const i of [3, 0, 4, 2, 1]) p.answer(p.asked[i]);
    assert.deepEqual(sees(p), ["مصباح", 12, undefined, undefined]);
  });

  test("however often the button is pressed, every row is added once, and at the end there is nothing more", () => {
    const p = page();
    const { total } = oracle.find("جسر");
    p.session.find(words("جسر"), "r1");
    p.answer(p.asked[0]);
    for (let shown = 12, asked = 1; shown < total; asked++) {
      for (let i = 0; i < 5; i++) p.session.more("r1");
      assert.equal(p.asked.length, asked + 1);
      p.answer(p.asked.at(-1));
      shown = Math.min(shown + 12, total);
      assert.deepEqual(sees(p), ["جسر", shown, undefined, undefined]);
    }
    const { length } = p.asked;
    p.session.more("r1");
    assert.equal(p.asked.length, length);
  });

  test("a search without results replaces the one before, and has no next rows", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.answer(p.asked[0]);
    p.session.find(words("غائب"), "r1");
    p.session.more("r1");
    p.answer(p.asked[1]);
    p.session.more("r1");
    assert.deepEqual([sees(p), p.state().shown.total, p.asked.length], [["غائب", 0, undefined, undefined], 0, 2]);
  });

  test("a search that fails leaves the one before as it was, and that one can go on", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.answer(p.asked[0]);
    p.session.find(words("جبل"), "r1");
    p.fail(p.asked[1]);
    assert.deepEqual([sees(p), p.state().failed.message], [["نهر", 12, undefined, "جبل"], "not now"]);
    p.session.more("r1");
    p.fail(p.asked[2], "");
    assert.deepEqual([sees(p), p.state().failed.message], [["نهر", 12, undefined, "نهر"], "تعذر تنفيذ البحث المحلي"]);
    p.session.more("r1");
    assert.equal(p.state().failed, undefined, "it is tried again");
    p.answer(p.asked[3]);
    assert.deepEqual(sees(p), ["نهر", 24, undefined, undefined]);
    p.fail(p.asked[1]); // late, and about something that nobody waits for
    assert.deepEqual(sees(p), ["نهر", 24, undefined, undefined]);
  });

  test("what was cleared does not come back", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.session.clear();
    p.answer(p.asked[0]);
    p.session.more("r1");
    assert.deepEqual([p.state(), p.asked.length, p.session.last], [{}, 1, undefined]);
    p.session.find(words("جبل"), "r1");
    p.answer(p.asked[0]);
    assert.deepEqual(sees(p), [undefined, undefined, "جبل", undefined]);
    p.answer(p.asked[1]);
    assert.deepEqual(sees(p), ["جبل", 12, undefined, undefined]);
  });

  test("rows of two releases are never put together", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.answer(p.asked[0]);
    p.session.more("r2");
    const { releaseId, query } = p.asked[1].message;
    assert.deepEqual([releaseId, query.offset, query.limit], ["r2", 0, 24], "the list is made again, and longer");
    assert.deepEqual([p.workers.length, p.workers[0].ended], [2, true]);
    p.answer(p.asked[0]);
    p.answer(p.asked[1]);
    assert.deepEqual([sees(p), p.state().shown.release], [["نهر", 24, undefined, undefined], "r2"]);
    p.session.more("r2");
    assert.deepEqual([p.asked[2].message.query.offset, p.workers.length], [24, 2]);
  });

  test("a worker that breaks down is replaced, and the search it had is not waited for", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.workers[0].onerror();
    assert.deepEqual([sees(p), p.workers[0].ended], [[undefined, undefined, undefined, "نهر"], true]);
    p.session.find(words("نهر"), "r1");
    p.workers[0].onerror(); // once more, from the one that is gone
    assert.deepEqual([sees(p), p.workers.length], [[undefined, undefined, "نهر", undefined], 2]);
    p.answer(p.asked[1]);
    assert.deepEqual(sees(p), ["نهر", 12, undefined, undefined]);
    p.workers[1].onerror(); // while nothing is awaited
    assert.deepEqual(sees(p), ["نهر", 12, undefined, undefined]);
    p.session.stop();
    assert.equal(p.workers[1].ended, true);
  });

  test("what could not be handed to the worker is not waited for", () => {
    const p = page();
    p.session.find(words("نهر"), "r1");
    p.answer(p.asked[0]);
    assert.throws(() => p.session.find({ text: "جبل", surah: () => 1 }, "r1"), /could not be cloned/);
    assert.deepEqual(sees(p), ["نهر", 12, undefined, undefined]);
    p.session.more("r1");
    p.answer(p.asked[1]);
    assert.deepEqual(sees(p), ["نهر", 24, undefined, undefined]);
  });

  test("who comes back sees the latest search with as many rows, but not one that failed beside another", () => {
    const p = page();
    const last = () => { const { query, rows } = p.session.last ?? {}; return [query?.text, rows]; };
    assert.deepEqual(last(), [undefined, undefined]);
    p.session.find(words("نهر"), "r1", 36);
    assert.deepEqual(last(), ["نهر", 36], "also while it still runs");
    p.fail(p.asked[0]);
    assert.deepEqual(last(), ["نهر", 36], "or has failed and there is no other");
    p.session.find(words("نهر"), "r1", 36);
    p.answer(p.asked[1]);
    p.session.more("r1");
    assert.deepEqual(last(), ["نهر", 36]);
    p.answer(p.asked[2]);
    assert.deepEqual(last(), ["نهر", 48]);
    p.session.find(words("جبل"), "r1");
    assert.deepEqual(last(), ["جبل", 12]);
    p.fail(p.asked[3]);
    assert.deepEqual(last(), ["نهر", 48]);
  });

  test("a search keeps its identity while it is shown, and says once that it is", () => {
    const p = page();
    const told = [];
    const [first, second] = [words("نهر"), words("نهر")];
    p.session.find(first, "r1", undefined, (shown) => told.push(shown));
    p.answer(p.asked[0]);
    p.session.more("r1");
    p.answer(p.asked[1]);
    assert.ok(told.length === 1 && told[0].query === first && told[0].total === oracle.find("نهر").total && p.state().shown.query === first);
    p.session.find(second, "r1", undefined, (shown) => told.push(shown));
    assert.equal(p.state().shown.query, first, "the same words again are another search");
    p.session.find(words("جبل"), "r1");
    p.answer(p.asked[2]);
    assert.equal(told.length, 1, "it was never shown");
  });

  test("random searches, pages, failures and answers in any order never show a mixture", () => {
    let state = 11;
    const next = (n) => (state = (state * 48271) % 2147483647) % n;
    const pick = (list) => list[next(list.length)];
    const seen = { shown: 0, pages: 0, failed: 0 };
    for (let round = 0; round < 3000; round++) {
      const p = page();
      let wanted; // the last thing that was asked for, and must be what is shown in the end
      const log = [];
      for (let step = 0; step < 14; step++) {
        const what = pick(["find", "find", "more", "more", "more", "answer", "answer", "answer", "answer", "fail", "clear", "crash"]);
        const release = next(12) ? "r1" : "r2";
        if (what === "find") {
          wanted = { text: pick(["نهر", "جبل", "قلم", "مصباح", "وحيد", "غائب"]), matchMode: pick(["contains", "contains", "prefix", "suffix"]), surah: pick([undefined, undefined, 2]) };
          p.session.find(wanted, release, pick([undefined, 24]));
        } else if (what === "more") p.session.more(release);
        else if (what === "answer" && p.asked.length) p.answer(pick(p.asked));
        else if (what === "fail" && p.asked.length) p.fail(pick(p.asked));
        else if (what === "crash" && next(4) === 0) p.workers.at(-1)?.onerror();
        else if (what === "clear" && next(4) === 0) { p.session.clear(); wanted = undefined; }
        log.push(what);
        p.consistent(`round ${round}: ${log.join(", ")}`);
        const { failed, shown } = p.state();
        if (failed && failed.query === wanted) wanted = shown?.query; // which stays
        seen.failed += Boolean(failed);
      }
      const { awaited, shown } = p.state();
      if (awaited) p.answer(p.asked.at(-1));
      p.consistent(`round ${round}`);
      assert.equal(p.state().shown?.query, wanted, `round ${round}: ${log.join(", ")}`);
      seen.shown += Boolean(shown);
      seen.pages += shown?.hits.length > 24;
    }
    assert.ok(seen.shown > 800 && seen.pages > 50 && seen.failed > 50, JSON.stringify(seen));
  });
});
