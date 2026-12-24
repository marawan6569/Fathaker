/**
 * Phase 6E.2: which of the visitor's choices counts when tabs compete, clocks are set back, messages come late and
 * parts of the browser fail. With the real module in simulated tabs, see support/consent-tabs.mjs. No browser.
 *
 * CONSENT_MATRIX=<file> writes down the table of the first test. CONSENT_ROUNDS=<n> plays more random rounds, and
 * CONSENT_STEPS=<n> longer sequences, also with several faults at once.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, test } from "node:test";
import { Browser, HOUR, PARTS } from "./support/consent-tabs.mjs";

const ROUNDS = Number(process.env.CONSENT_ROUNDS ?? 4000);
const STEPS = Number(process.env.CONSENT_STEPS ?? 3);
const subsets = (parts) => parts.reduce((all, part) => [...all, ...all.map((set) => [...set, part])], [[]]);
const CLOCKS = { "right": 0, "an hour behind": -HOUR, "an hour ahead": HOUR };
/** The first tab has allowed it. */
function allowed(tabs = 1) {
  const browser = new Browser();
  const [first] = Array.from({ length: tabs }, () => browser.open());
  first.agree();
  browser.settle();
  everybodySends(browser);
  return browser;
}
const sending = (browser) => browser.tabs.map((tab) => tab.enter());
const everybodySends = (browser, why) => assert.ok(sending(browser).every(Boolean), why);
const nobodySends = (browser, why) => assert.ok(!sending(browser).some(Boolean), why);
/** Only the visitor's click writes a grant. */
const noGrantRestored = ({ changes }) => assert.deepEqual(changes.filter(({ value, clicking }) => value?.startsWith("granted") && !clicking), []);

describe("the order of choices", () => {
  test("a withdrawal ends every earlier grant, whatever fails in its tab and whatever its clock says", () => {
    const table = [];
    for (const faults of subsets(PARTS)) for (const [clock, ahead] of Object.entries(CLOCKS)) {
      for (const since of ["from its start", "since the grant"]) for (const messages of ["in time", "late", "never"]) {
        const about = `${faults.join(", ") || "nothing"} fails ${since}, clock ${clock}, messages ${messages}`;
        const browser = allowed();
        const [a] = browser.tabs;
        const broken = [...faults, ...(messages === "never" ? ["messages"] : [])];
        const b = browser.open(since === "from its start" ? broken : [], ahead);
        broken.forEach((fault) => b.faults.add(fault));

        b.refuse();
        assert.equal(b.enter(), false, `${about}: at once in its own tab`);
        assert.equal(b.answer, "denied", about);
        const held = browser.cookie || !browser.stored?.startsWith("granted");
        if (!held) assert.equal(b.problem, "denial", `${about}: it says that this may not last`);
        if (held && !faults.some((fault) => fault.startsWith("read"))) assert.equal(b.problem, null, about);
        a.receive("storage", "cookie");
        if (messages !== "late") a.receive("message");
        if (held || messages === "in time") assert.equal(a.enter(), false, `${about}: in the other tab`);
        browser.settle();
        const lasts = held || messages !== "never";
        assert.equal(a.enter(), !lasts, about);
        browser.settle();
        if (lasts) nobodySends(browser, about);
        if (browser.stored?.startsWith("denied") && !faults.includes("read storage")) assert.equal(b.problem, null, `${about}: also if another tab stored it`);
        noGrantRestored(browser);

        browser.tabs.length = 0; // The next start, when everything works.
        const c = browser.open();
        assert.equal(c.enter(), !lasts, `${about}: after a restart`);
        table.push([faults, clock, since, messages, held ? "holds, stored by its own tab" : lasts ? "holds, stored by the other tab" : "ends with its tab, which says so"]);
        c.agree();
        browser.open();
        browser.settle();
        everybodySends(browser, `${about}: and it can be allowed again`);
      }
    }
    for (const [faults, , , messages, result] of table) {
      const nowhere = messages === "never" && faults.includes("write storage") && faults.includes("write cookies");
      assert.equal(result.startsWith("ends"), nowhere, "only if it can be neither stored nor told");
    }
    if (process.env.CONSENT_MATRIX) {
      const lines = table.map(([faults, clock, since, messages, result]) => `| ${faults.join(", ") || "nothing"} | ${since} | ${clock} | ${messages} | ${result} |`);
      fs.writeFileSync(process.env.CONSENT_MATRIX, ["| Fails in the withdrawing tab | Fails | Its clock | Its messages | The withdrawal |", "|---|---|---|---|---|", ...lines, ""].join("\n"));
    }
  });

  test("a grant counts everywhere if it can be read back, and nowhere if not", () => {
    for (const faults of subsets(PARTS)) for (const [clock, ahead] of Object.entries(CLOCKS)) {
      const about = `${faults.join(", ") || "nothing"} fails, clock ${clock}`;
      const browser = allowed(2);
      browser.tabs[0].refuse();
      browser.settle();
      const b = browser.open([], ahead);
      faults.forEach((fault) => b.faults.add(fault));
      b.agree();
      const accepted = !faults.some((fault) => fault !== "write cookies"); // which are only needed to end a refusal that is there
      assert.deepEqual([b.answer === "granted", b.problem], accepted ? [true, null] : [false, "grant"], about);
      browser.settle();
      (accepted ? everybodySends : nobodySends)(browser, about);
      browser.settle();
      browser.tabs.length = 0;
      assert.equal(browser.open().enter(), accepted, `${about}: after a restart`);
    }
  });

  test("a grant counts although other tabs first see only a part of it, in whatever order it arrives", () => {
    // The refusal before it could not be stored, or not be read back, so that there is a cookie as well.
    const WAYS = ["storage", "cookie", "message"];
    const orders = WAYS.flatMap((first) => WAYS.filter((way) => way !== first).map((second) => [first, second, WAYS.find((way) => way !== first && way !== second)]));
    for (const fault of ["read storage", "write storage"]) for (const looks of [false, true]) for (const known of ["the refusal", "the cookie of it", "nothing of it"]) for (const order of orders) {
      const about = `cannot ${fault}, ${order.join(", then ")}, ${looks ? "with" : "without"} an event after each, the other tab knows ${known}`;
      const browser = allowed(3);
      const [a, b, c] = browser.tabs;
      b.faults.add(fault);
      b.refuse();
      assert.ok(browser.cookie, about);
      a.receive();
      if (known === "the refusal") c.receive();
      if (known === "the cookie of it") c.receive("cookie");
      b.close();
      a.agree();
      assert.equal(a.answer, "granted", about);
      for (const way of order) {
        c.receive(way);
        if (looks) c.enter();
      }
      browser.settle();
      everybodySends(browser, about);
      noGrantRestored(browser);
      browser.settle();
      everybodySends({ tabs: [browser.open()] }, `${about}: after a restart`);
    }
  });

  test("a grant that was refused does not come back when the cookie of the refusal is lost", () => {
    const browser = allowed(2);
    const [a, b] = browser.tabs;
    b.faults.add("write storage").add("messages");
    b.refuse();
    b.close();
    a.receive("cookie");
    nobodySends(browser);
    a.cookie = browser.cookie = false;
    assert.match(browser.stored, /^granted/);
    nobodySends(browser, "the page remembers it");
  });

  test("what only the cookie tells is written down a moment after the start, unless the page cannot see what it would replace", () => {
    for (const fault of [null, "read storage"]) {
      const browser = allowed();
      const [tab] = browser.tabs;
      tab.faults.add("write storage");
      tab.refuse();
      tab.close();
      const grant = browser.stored;
      const next = browser.open(fault ? [fault] : []);
      assert.deepEqual([next.answer, browser.stored], ["denied", grant], "not at once");
      browser.settle();
      assert.equal(browser.stored, fault ? grant : grant.replace("granted", "denied"));
      nobodySends(browser);
    }
  });

  test("a message counts by the choice it is about, not by when it arrives", () => {
    // An earlier refusal, which could not be stored, reaches the tab after a later grant.
    for (const known of [false, true]) {
      const browser = allowed(2);
      const [a, b] = browser.tabs;
      b.faults.add("write storage").add("write cookies");
      b.refuse();
      if (known) a.refuse();
      a.agree();
      browser.settle();
      everybodySends(browser, "the later grant holds");
    }
    // An earlier grant after a later refusal, and two refusals in the wrong order.
    const browser = allowed(2);
    const [a, b] = browser.tabs;
    b.agree(); a.refuse(); b.receive("storage"); b.agree(); b.refuse();
    a.waiting.reverse(); b.waiting.reverse();
    browser.settle();
    nobodySends(browser);
    noGrantRestored(browser);
  });

  test("of two choices of the same moment the refusal counts", () => {
    for (const [first, second] of [["agree", "refuse"], ["refuse", "agree"]]) for (const way of ["storage", "message"]) {
      const browser = allowed(2);
      const [a, b] = browser.tabs;
      const { now } = browser;
      a[first]();
      browser.now = now;
      b[second]();
      for (const tab of browser.tabs) tab.receive(way);
      browser.settle();
      nobodySends(browser, `${first}, then ${second}, ${way} first`);
      browser.settle();
      nobodySends({ tabs: [browser.open()] }, "after a restart");
    }
  });

  test("a stored refusal counts whatever its revision says, and the next grant is later than all", () => {
    for (const text of ["denied", "denied:5", "denied:1800000000500"]) {
      const browser = allowed(2);
      const [a, b] = browser.tabs;
      browser.now += HOUR;
      a.agree();
      browser.now -= HOUR;
      browser.settle();
      b.receive(); // Now something writes a refusal that knows nothing of this.
      browser.stored = text;
      for (const tab of browser.tabs) tab.cache = text;
      nobodySends(browser, text);
      assert.deepEqual([browser.stored, b.answer], [text, "denied"]);
      browser.open().agree();
      browser.settle();
      everybodySends(browser, text);
    }
  });

  test("a refusal that a tab repeats does not end a later grant that it only cannot see yet", () => {
    const browser = allowed(2);
    const [a, b] = browser.tabs;
    a.refuse();
    a.agree();
    b.receive("message"); // The storage still looks to it as before both.
    b.enter();
    browser.settle();
    everybodySends(browser);
    assert.ok(browser.changes.every(({ by }) => by === a), "nor does it write anything");
  });

  test("without faults the last click counts in every tab, also after the clock was set back", () => {
    const browser = allowed(3);
    for (let i = 0; i < 40; i++) {
      browser.now += i % 7 === 0 ? -HOUR : 400;
      const agrees = i % 3 !== 0;
      browser.tabs[i % 3][agrees ? "agree" : "refuse"]();
      browser.settle();
      (agrees ? everybodySends : nobodySends)(browser, `click ${i}`);
    }
    noGrantRestored(browser);
  });

  /**
   * Whatever can happen in two tabs and in those opened later, one step after the other, while something fails in the
   * second. At human speed: when somebody clicks, what was clicked before has arrived in that tab, and the cookies, which
   * are not sent but looked up, everywhere.
   */
  const ACTIONS = [
    ...[0, 1].flatMap((tab) => ["refuse", "agree"].map((what) => [what, tab])),
    ...[0, 1, 2, 3].flatMap((tab) => ["storage", "cookie", "message", "enter"].map((what) => [what, tab])),
    ["close", 1], ["open", null], ["open", "storage"], ["open", "cookie"],
  ];
  /** Undefined if the last step cannot happen then. `last` is null if there is nothing to expect. */
  const play = (faults, steps) => {
    const browser = allowed(2);
    const tabs = [...browser.tabs];
    faults.forEach((fault) => tabs[1].faults.add(fault));
    let last = "granted";
    for (const [what, at] of steps) {
      const tab = tabs[at];
      if (what === "open" ? tabs.length === 4 : !browser.tabs.includes(tab)) return;
      if (what === "open") tabs.push(browser.open([], 0, at));
      else if (what === "enter") tab.enter();
      else if (what === "close") {
        tab.receive("storage", "cookie");
        tab.close();
      } else if (what === "refuse" || what === "agree") {
        for (const each of browser.tabs) each.receive("cookie");
        tab.receive();
        tab[what]();
        if (what === "refuse") last = tab.problem === "denial" && faults.includes("messages") ? null : "denied";
        else if (tab.answer === "granted" && !tab.problem) last = "granted";
        else if (last === "granted") last = null; // The attempt has ended the grant that was there.
      } else if (tab.waiting.some(({ way }) => way === what)) tab.receive(what);
      else return;
    }
    return { browser, broken: tabs[1], last };
  };
  for (const faults of subsets([...PARTS, "messages"])) {
    if (faults.length > 1 && !process.env.CONSENT_STEPS) continue;
    test(`${STEPS} steps in any order, ${faults.join(", ") || "nothing"} fails: the last click counts in every tab`, () => {
      const wrong = [];
      let played = 0;
      const walk = (before) => {
        for (const action of ACTIONS) {
          const steps = [...before, action];
          const state = play(faults, steps);
          if (!state) continue;
          const { browser, broken, last } = state;
          for (let i = 0; i < 2; i++) { browser.settle(); sending(browser); }
          browser.settle();
          browser.open(); // the next start
          const sent = sending({ tabs: browser.tabs.filter((tab) => tab !== broken || last === "denied" || !faults.length) });
          if (last && !sent.every((one) => one === (last === "granted"))) wrong.push(`${last}: ${steps.map((step) => step.join(" ")).join("; ")}`);
          played++;
          if (steps.length < STEPS) walk(steps);
        }
      };
      walk([]);
      assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} of ${played}`);
      assert.ok(played > 300, String(played));
    });
  }

  /** Small and repeatable, so that a failure names the round to play again. */
  const dice = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };

  /**
   * `faults`: parts fail and work again. `jumps`: clocks are changed. `arrives`: what is stored has reached a tab before
   * somebody can change to it and choose there. Only a message may take longer. Otherwise nothing arrives in time.
   */
  const WORLDS = {
    "everything works, but clocks jump": { faults: false, jumps: true, arrives: true },
    "parts fail and clocks jump": { faults: true, jumps: true, arrives: true },
    "parts fail and nothing arrives in time": { faults: true, jumps: false, arrives: false },
  };
  for (const [world, { faults, jumps, arrives }] of Object.entries(WORLDS)) {
    test(`${ROUNDS} random rounds in which ${world}: no withdrawal is ever undone`, () => {
      const count = { denied: 0, granted: 0, notAccepted: 0, silentTabs: 0 };
      const actions = ["agree", "refuse", "enter", "enter", "storage", "cookie", "message", "later", "open", "open unseen", "close"];
      if (faults) actions.push("refuse", "fault", "fault", "repair");
      if (jumps) actions.push("clock");
      for (let seed = 1; seed <= ROUNDS; seed++) {
        const random = dice(seed);
        const pick = (list) => list[Math.floor(random() * list.length)];
        const browser = new Browser();
        const log = [];
        const round = (what) => `round ${seed}: ${log.join("; ")}: ${what}`;
        let clicks = 0;
        let allowed = 0; // the last click that allowed it and was accepted
        let last = "denied"; // Nobody has agreed yet, which is the same here.
        let blind = false;
        browser.open(); browser.open();
        for (let step = 0; step < 24; step++) {
          const at = Math.floor(random() * browser.tabs.length);
          const tab = browser.tabs[at];
          const what = pick(actions);
          log.push(`${at} ${what}`);
          browser.now += Math.floor(random() * 3000);
          if (what === "agree" || what === "refuse") {
            if (arrives) tab.receive("storage", "cookie");
            if (what === "agree") {
              tab.agree();
              if (tab.answer === "granted" && tab.problem === null) [last, allowed] = ["granted", ++clicks];
              else count.notAccepted++;
            } else if (!tab.faults.has("read storage") || (arrives && !blind)) {
              // Who sees nothing dates the refusal far ahead. Two of those can only be told apart by the clock.
              blind ||= tab.faults.has("read storage");
              tab.refuse();
              tab.refused = ++clicks;
              last = "denied";
              assert.equal(tab.enter(), false, round("it ends at once"));
              assert.notEqual(tab.problem, "grant", round("what is said is about this choice"));
              // If nothing arrives in time, an earlier refusal that is still to be seen there may be all it knows.
              tab.stuck = !arrives && ["write storage", "write cookies", "messages"].every((part) => tab.faults.has(part));
            }
          } else if (what === "enter") {
            if (tab.enter()) assert.ok(!(tab.refused > allowed), round("nobody has allowed it since it was refused here"));
          } else if (["storage", "cookie", "message"].includes(what)) tab.receive(what);
          else if (what === "later") {
            if (arrives) tab.receive("storage", "cookie");
            tab.later();
          }
          else if (what === "fault") tab.faults.add(pick([...PARTS, "messages"]));
          else if (what === "repair") tab.repair();
          else if (what.startsWith("open")) {
            const unseen = what === "open unseen" ? pick(["storage", "cookie"]) : null;
            if (browser.tabs.length < 4) browser.open(faults && random() < 0.3 ? [pick(PARTS)] : [], 0, unseen);
          } else if (what === "close") {
            tab.receive("storage", "cookie");
            tab.later();
            // One that has said that its refusal may not last, or cannot know that, has to stay.
            if (browser.tabs.length > 1 && !tab.warned && !tab.stuck) tab.close();
          } else if (random() < 0.5) browser.now -= Math.floor(random() * 2 * HOUR);
          else tab.ahead = pick(Object.values(CLOCKS));
          if (tab.problem !== "grant") tab.warned = tab.problem === "denial"; // an attempt to agree that failed changes nothing
        }

        for (const tab of browser.tabs) tab.repair();
        for (let i = 0; i < 2; i++) { browser.settle(); sending(browser); }
        browser.settle();
        browser.open();
        const sent = sending(browser);
        if (last === "denied") assert.ok(!sent.some(Boolean), round("the withdrawal holds"));
        if (!faults) assert.ok(sent.every((one) => one === (last === "granted")), round("every tab follows the last click"));
        count[last]++;
        if (last === "granted") count.silentTabs += sent.filter((one) => !one).length;

        const [tab] = browser.tabs;
        tab.agree();
        browser.settle();
        assert.ok(tab.enter() && browser.open().enter(), round("it can be allowed again"));
        if (!faults) everybodySends(browser, round("it can be allowed again everywhere"));
        tab.refuse();
        browser.settle();
        browser.open();
        nobodySends(browser, round("and be ended again"));
        noGrantRestored(browser);
      }
      assert.ok(count.denied > ROUNDS / 4 && count.granted > ROUNDS / 10, JSON.stringify(count));
      if (process.env.CONSENT_ROUNDS) console.log(world, count);
    });
  }
});
