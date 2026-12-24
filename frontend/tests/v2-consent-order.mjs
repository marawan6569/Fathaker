/**
 * Phase 6E.2: which of the visitor's choices counts when tabs compete, clocks are set back, messages come late and
 * parts of the browser fail. With the real module in simulated tabs, see support/consent-tabs.mjs. No browser.
 *
 * CONSENT_MATRIX=<file> writes down the table of the first test. CONSENT_ROUNDS=<n> plays more random rounds, from
 * CONSENT_FIRST=<n> on, and all orders of arrival. CONSENT_STEPS=<n> plays longer sequences, also with several faults
 * at once.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, test } from "node:test";
import { Browser, HOUR, PARTS } from "./support/consent-tabs.mjs";

const ROUNDS = Number(process.env.CONSENT_ROUNDS ?? 4000);
const FIRST = Number(process.env.CONSENT_FIRST ?? 1);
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
const noGrantRestored = ({ changes }) => assert.deepEqual(changes.filter(({ value, click }) => value?.startsWith("granted") && click?.answer !== "granted"), []);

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

  test("a tab looks again when it becomes visible, and when all data of the website was deleted", () => {
    const browser = allowed(2);
    const [a, b] = browser.tabs;
    for (const part of PARTS) b.faults.add(part);
    b.refuse();
    a.close();
    b.repair();
    b.show();
    browser.settle();
    assert.match(browser.stored, /^denied/, "it can write again");
    const c = browser.open();
    c.agree();
    browser.settle();
    browser.clear();
    assert.deepEqual([b.answer, c.answer, browser.open().answer], [null, null, null], "nobody has agreed any more, and everybody is asked again");
    nobodySends(browser);
  });

  test("a tab that knows less than another is told so, and what is chosen there counts although the clock was set back", () => {
    const browser = new Browser();
    const [a, b, d] = [browser.open(), browser.open(), browser.open()];
    browser.settle();
    for (const tab of [b, d]) tab.leave();
    for (const part of PARTS) b.faults.add(part);
    a.agree();
    a.faults.add("read storage");
    a.refuse();
    a.agree(); // This fails, and with it goes what was stored.
    a.close();
    assert.deepEqual([browser.stored, browser.cookie], [null, true]);
    b.comeBack(); // It asks, but the other one still sleeps.
    b.receive();
    b.repair();
    d.comeBack(); // It asks as well, before it sees how late the refusal was dated.
    browser.settle();
    nobodySends(browser);
    browser.now -= HOUR;
    b.agree();
    browser.settle();
    everybodySends(browser);
    everybodySends({ tabs: [browser.open()] }, "after a restart");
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

  describe("a tab that cannot read what is stored refuses it", () => {
    /** Neither storage nor cookies work there, as if the browser had blocked them. Messages do. */
    const refusing = (browser, ...more) => {
      const tab = browser.open([...PARTS, ...more]);
      browser.settle();
      browser.pass(5000);
      tab.refuse();
      assert.deepEqual([tab.answer, tab.enter()], ["denied", false], "at once in its own tab");
      return tab;
    };
    const holdsAfterRestart = (browser) => nobodySends({ tabs: [browser.open()] }, "after a restart");
    const agreeing = (browser, tab) => {
      browser.pass(5000);
      tab.agree();
      browser.settle();
      assert.ok(tab.accepted);
    };
    const revisionOf = (text) => Number(/\d+$/.exec(text)[0]);
    const orders = (list) => (list.length < 2 ? [list] : list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map((rest) => [one, ...rest])));
    const BACK = { "not at all": 0, "15 seconds": 15_000, "an hour": HOUR, "it stands still": null };

    for (const [how, back] of Object.entries(BACK)) {
      test(`and again after it was allowed again, clock set back: ${how}`, () => {
        for (const recovers of ["at once", "after everything has arrived"]) {
          const browser = allowed();
          const [a] = browser.tabs;
          const still = browser.now;
          const setBack = () => (browser.now = back === null ? still : browser.now - back);
          refusing(browser).close();
          browser.settle();
          nobodySends(browser, "the first time");
          setBack();
          agreeing(browser, a);
          everybodySends(browser, "it was allowed again");
          const grant = revisionOf(browser.stored);
          setBack();
          const c = refusing(browser);
          if (recovers === "at once") c.repair();
          assert.equal(c.enter(), false, "what is stored is a grant, but from before");
          browser.settle();
          assert.match(browser.stored, /^denied/, "the other tab has stored it");
          assert.ok(revisionOf(browser.stored) > grant, "as later than the grant");
          c.repair();
          nobodySends(browser, "without loading the page again");
          browser.settle();
          assert.deepEqual([c.problem, a.answer, c.answer], [null, "denied", "denied"]);
          holdsAfterRestart(browser);
          setBack();
          agreeing(browser, c);
          everybodySends(browser, "a new choice counts again everywhere");
          noGrantRestored(browser);
        }
      });
    }

    test("ten times, each time in a new tab, and it is allowed again in a different one each time", () => {
      for (const back of Object.values(BACK)) {
        const browser = allowed();
        const still = browser.now;
        for (let i = 0; i < 10; i++) {
          browser.now = back === null ? still : browser.now - back;
          const tab = refusing(browser);
          if (i % 2) tab.repair();
          browser.settle();
          nobodySends(browser, `withdrawal ${i}`);
          tab.repair();
          browser.settle();
          nobodySends(browser, `withdrawal ${i}, after the storage works again`);
          browser.now = back === null ? still : browser.now - back;
          const [first, second] = browser.tabs;
          agreeing(browser, [first, tab, second, browser.open()][i % 4]);
          everybodySends(browser, `allowed again ${i}`);
          if (i % 3) first.close();
          else tab.close();
        }
        noGrantRestored(browser);
      }
    });

    test("several of them do, and can read again one after the other", () => {
      for (const refusers of [1, 2, 3]) for (const order of orders([0, 1, 2])) for (const hears of [true, false]) {
        const browser = allowed();
        const blocked = [0, 1, 2].map(() => browser.open(PARTS));
        browser.settle();
        if (!hears) browser.tabs[0].close(); // Then nobody sees what is stored until the first can read again.
        for (const tab of blocked.slice(0, refusers)) {
          browser.now -= 15_000;
          tab.refuse();
        }
        for (const i of order) {
          browser.settle();
          blocked[i].repair();
          nobodySends(browser, `${refusers} refuse, order ${order}, ${i} can read again`);
        }
        browser.settle();
        holdsAfterRestart(browser);
        browser.now -= HOUR;
        agreeing(browser, blocked[order[0]]);
        everybodySends(browser, `${refusers} refuse, order ${order}`);
      }
    });

    test("alone: it says that this may not last, and stores it as soon as that is possible", () => {
      for (const back of [0, 15_000, HOUR]) for (const messages of [[], ["messages"]]) {
        const browser = allowed();
        browser.tabs[0].close();
        browser.now -= back;
        const tab = refusing(browser, ...messages);
        browser.settle();
        assert.deepEqual([tab.problem, tab.enter()], ["denial", false]);
        assert.match(browser.stored, /^granted/);
        tab.repair();
        assert.equal(tab.enter(), false, "the stored grant does not come back");
        browser.settle();
        assert.match(browser.stored, /^denied/);
        assert.deepEqual([tab.problem, tab.enter()], [null, false]);
        holdsAfterRestart(browser);
        agreeing(browser, tab);
        everybodySends(browser);
      }
    });

    test("and neither storage nor messages work: it ends in that tab, which says that this may not last", () => {
      for (const closes of [true, false]) {
        const browser = allowed();
        const [a] = browser.tabs;
        const b = refusing(browser, "messages");
        browser.settle();
        assert.deepEqual([b.problem, b.enter(), a.enter()], ["denial", false, true], "nobody else can know of it");
        if (closes) { // This is what cannot be helped.
          b.close();
          assert.equal(browser.open().enter(), true);
        } else {
          for (const part of PARTS) b.faults.delete(part);
          assert.equal(b.enter(), false, "the grant that it can read now is not a new one");
          browser.settle();
          nobodySends(browser, "now the others know it from the storage");
          assert.equal(b.problem, null);
          holdsAfterRestart(browser);
        }
      }
    });

    test("and the answer to it is lost or late", () => {
      for (const [what, granted] of [["lost", false], ["late", false], ["lost", true], ["late", true]]) for (const peer of ["stays", "closes"]) {
        const about = `${what}, ${granted ? "allowed again since" : "not allowed again"}, the other tab ${peer}`;
        const browser = allowed();
        const [a] = browser.tabs;
        const c = refusing(browser);
        a.receive();
        a.later();
        assert.match(browser.stored, /^denied/, about);
        browser.now -= HOUR;
        browser.pass(5000);
        if (granted) a.agree();
        const late = c.waiting.filter(({ way }) => way === "message");
        c.waiting = c.waiting.filter(({ way }) => way !== "message");
        if (peer === "closes") a.close();
        c.repair();
        assert.equal(c.enter(), false, `${about}: it does not know yet whether that was before or after`);
        if (what === "late") c.waiting.push(...late);
        browser.settle();
        // With the tab in which it was allowed goes the only proof that this was later.
        const proof = granted && (peer === "stays" || what === "late");
        assert.equal(c.enter(), proof, about);
        browser.settle();
        (proof ? everybodySends : nobodySends)(browser, about);
        assert.equal(browser.open().enter(), proof, `${about}, after a restart`);
        agreeing(browser, c);
        everybodySends(browser, about);
      }
    });

    test("and the other tab closes before it has stored it", () => {
      for (const next of ["another tab opens", "it can read again"]) {
        const browser = allowed();
        const [a] = browser.tabs;
        const c = refusing(browser);
        a.receive();
        assert.equal(a.enter(), false);
        a.close();
        assert.match(browser.stored, /^granted/);
        assert.equal(c.problem, "denial", "so it still says that this may not last");
        c.receive(); // what the other tab still said
        if (next === "another tab opens") browser.open();
        else c.repair();
        c.enter();
        browser.settle();
        assert.match(browser.stored, /^denied/, next);
        assert.equal(c.problem, null);
        nobodySends(browser, next);
        c.close();
        holdsAfterRestart(browser);
      }
    });

    test("and that arrives late, after it was allowed again", () => {
      for (const back of [0, HOUR]) for (const [open, holds] of [[true, true], [false, false]]) {
        const browser = allowed(2);
        const [a, d] = browser.tabs;
        const c = refusing(browser);
        browser.now -= back;
        browser.pass(5000);
        a.refuse();
        browser.pass(5000);
        a.agree(); // It knows nothing of the first refusal. Now that arrives, everywhere at last.
        if (!open) c.close();
        browser.settle();
        // Asked again, the tab can say how long ago that was. If it is gone nobody can, and then the refusal counts.
        assert.deepEqual([a, d].map(({ answer }) => answer === "granted"), [holds, holds], "and that is to be seen at once");
        assert.deepEqual(sending({ tabs: [a, d] }), [holds, holds], open ? "it is older" : "nobody can know");
        browser.settle();
        assert.equal(browser.open().enter(), holds);
        if (open) c.repair();
        browser.settle();
        agreeing(browser, d);
        everybodySends(browser);
      }
    });

    test("and what is said about it arrives in any order: the last click counts", () => {
      for (const last of ["granted", "denied"]) {
        const play = () => {
          const browser = allowed(2);
          const [a, d] = browser.tabs;
          const c = refusing(browser);
          for (let i = 0; i < 2; i++) for (const tab of [a, c]) tab.receive();
          a.later();
          c.receive();
          browser.now -= HOUR;
          browser.pass(5000);
          if (last === "granted") a.agree();
          return { browser, d, c };
        };
        const ways = play().d.waiting.map(({ way }) => way);
        assert.ok(ways.filter((way) => way === "message").length > 3, String(ways));
        const inTurn = (order, way) => order.filter((i) => ways[i] === way).every((i, n, all) => !n || i > all[n - 1]);
        // Messages can overtake each other and everything else. The storage and the cookies each keep their order.
        const possible = orders([...ways.keys()]).filter((order) => inTurn(order, "storage") && inTurn(order, "cookie"));
        assert.ok(possible.length >= 120, String(possible.length));
        const each = Math.ceil((4 * possible.length) / ROUNDS); // all of them with CONSENT_ROUNDS
        for (const order of possible.filter((_, i) => i % each === 0)) {
          const { browser, d, c } = play();
          const waiting = d.waiting.splice(0);
          for (const i of order) { // One after the other, and it looks each time.
            d.waiting.push(waiting[i]);
            d.receive();
            d.enter();
          }
          c.repair();
          browser.settle();
          (last === "granted" ? everybodySends : nobodySends)(browser, `${last}: ${order}`);
        }
      }
    });

    test("while it is allowed elsewhere: in about the same moment the refusal counts, otherwise the later one", () => {
      const CASES = [[0, "agree", false], [0, "refuse", false], [100, "refuse", false], [2000, "agree", false], [2000, "refuse", true]];
      for (const [between, first, holds] of CASES) {
        for (const order of orders(["a", "c"])) for (const back of [0, HOUR]) {
          const browser = allowed();
          const tabs = { a: browser.tabs[0], c: browser.open(PARTS) };
          browser.settle();
          browser.pass(5000);
          const { passed } = browser;
          tabs[first === "agree" ? "a" : "c"][first]();
          browser.passed = passed + between;
          browser.now += between - back;
          tabs[first === "agree" ? "c" : "a"][first === "agree" ? "refuse" : "agree"]();
          for (const name of order) tabs[name].receive();
          browser.settle();
          tabs.c.repair();
          browser.settle();
          (holds ? everybodySends : nobodySends)(browser, `${first} first, ${between} ms between, ${order}`);
          assert.equal(browser.open().enter(), holds);
        }
      }
    });

    test("and only a tab that sleeps knows of that: what was allowed since then counts when it wakes up", () => {
      for (const failed of [false, true]) for (const full of [false, true]) for (const wakes of ["resume", "comeBack"]) {
        const about = `${failed ? "after an attempt to agree that failed" : "simply so"}, ${full ? "the disk is full" : "all can be stored"}, ${wakes}`;
        const browser = allowed();
        const c = browser.open(PARTS);
        if (failed) {
          c.ahead = HOUR; // So it knows a number that is higher than that of the next grant, and that no other tab knows.
          c.agree();
          assert.equal(c.accepted, false);
          c.ahead = 0;
        }
        browser.tabs[0].close();
        browser.pass(5000);
        c.refuse();
        c.leave();
        browser.pass(5000);
        const d = browser.open(); // It finds the grant from before.
        if (full) d.faults.add("write storage"); // That grant stays then, and the visitor confirms it.
        d.agree();
        assert.ok(d.accepted, about);
        browser.settle();
        c[wakes]();
        browser.settle();
        assert.ok(d.enter(), about);
        for (const tab of [c, d]) tab.repair();
        browser.settle();
        everybodySends(browser, about);
        everybodySends({ tabs: [browser.open()] }, `${about}, after a restart`);
      }
    });

    test("and it is allowed again before another tab has settled that", () => {
      const browser = allowed(2);
      const [a, d] = browser.tabs;
      const c = refusing(browser);
      for (const tab of [a, d]) tab.receive();
      c.close();
      browser.pass(100);
      a.agree();
      d.receive();
      assert.deepEqual([a.answer, d.answer], ["granted", "granted"], "without anything else having happened there");
      browser.settle();
      everybodySends(browser);
      everybodySends({ tabs: [browser.open()] }, "after a restart");
    });

    test("and the tab that would settle that cannot read any more itself", () => {
      const browser = allowed();
      const [a] = browser.tabs;
      const c = refusing(browser);
      a.receive();
      for (const part of PARTS) a.faults.add(part);
      browser.settle();
      assert.ok(!a.said.some(({ settles }) => settles?.length), "it does not know what that has to be later than");
      assert.deepEqual([a.enter(), c.enter(), c.problem], [false, false, "denial"]);
      a.repair();
      nobodySends(browser);
      browser.settle();
      assert.match(browser.stored, /^denied/);
      assert.equal(c.problem, null);
      holdsAfterRestart(browser);
    });

    test("and it is settled but cannot be stored: the warning stays, however often that is told", () => {
      const browser = allowed();
      const [a] = browser.tabs;
      for (const part of ["write storage", "write cookies"]) a.faults.add(part);
      const c = refusing(browser);
      a.receive();
      a.later();
      c.waiting = []; // The answer gets lost. Then another one that cannot read asks.
      browser.open(PARTS);
      browser.settle();
      assert.deepEqual([c.problem, a.problem], ["denial", "denial"]);
      nobodySends(browser);
      a.repair();
      a.enter();
      browser.settle();
      assert.match(browser.stored, /^denied/);
      holdsAfterRestart(browser);
    });

    test("and the tab that settles it cannot store it and is soon the only one: it does so later", () => {
      const browser = allowed();
      const [a] = browser.tabs;
      for (const part of ["write storage", "write cookies"]) a.faults.add(part);
      const c = refusing(browser);
      a.receive();
      c.close();
      a.later();
      browser.settle();
      assert.equal(a.problem, "denial");
      a.repair();
      a.enter();
      browser.settle();
      assert.match(browser.stored, /^denied/);
      assert.equal(a.problem, null);
      holdsAfterRestart(browser);
    });

    test("and a page that was in the history meanwhile asks what it has missed", () => {
      const browser = allowed(2);
      const [a, d] = browser.tabs;
      d.close();
      a.leave();
      const c = refusing(browser);
      browser.settle();
      assert.equal(c.problem, "denial", "nobody has heard of it");
      a.comeBack();
      browser.settle();
      nobodySends(browser);
      assert.match(browser.stored, /^denied/);
      assert.equal(c.problem, null);
    });

    for (const [where, wake] of [["in the history", "comeBack"], ["in the background", "resume"]]) {
      test(`and a page that slept ${where} asks again, before it does what it was about to do`, () => {
        const browser = allowed(2);
        const [a, d] = browser.tabs;
        const c = refusing(browser);
        for (const tab of [a, d, a]) tab.receive();
        d.leave(); // in the moment in which it waits for whoever knows better
        for (const tab of [a, c, a]) { tab.receive(); tab.later(); }
        assert.match(browser.stored, /^denied/);
        c.close();
        agreeing(browser, a);
        d[wake]();
        browser.settle();
        everybodySends(browser, "it was allowed again since");
        everybodySends({ tabs: [browser.open()] }, "after a restart");
      });
    }

    test("two tabs settle that in the same moment: they agree, and none corrects the other later", () => {
      for (const ahead of [[0, 0], [0, 1000], [1000, 0]]) for (const back of [0, HOUR]) {
        const browser = allowed(2);
        const [a, d] = browser.tabs;
        [a.ahead, d.ahead] = ahead; // Their clocks do not even have to be right.
        browser.now -= back;
        refusing(browser).close();
        for (const tab of [a, d, a, d]) tab.receive(); // the refusal, and what they ask each other
        const { length } = browser.changes;
        for (const tab of [a, d]) tab.later(); // before they hear of each other again
        const dated = browser.changes.slice(length).map(({ value }) => value);
        assert.match(browser.stored, /^denied/);
        assert.deepEqual(dated, [browser.stored, browser.stored], "each has stored it, with the same revision");
        for (const tab of [a, d, a, d]) tab.receive();
        d.agree(); // It is stored, and a does not see that yet.
        a.later();
        browser.settle();
        everybodySends(browser, `clocks ${ahead} ahead`);
      }
    });

    test("a tab settles that which has not heard of the last grant yet: that does not count again for a moment", () => {
      const browser = allowed(2);
      const [a, d] = browser.tabs;
      const c = browser.open(PARTS);
      browser.settle();
      browser.pass(5000);
      d.agree();
      const late = a.waiting.splice(0);
      browser.pass(5000);
      c.refuse();
      a.receive();
      a.later();
      assert.match(browser.stored, /^denied/);
      d.receive("message"); // but it does not see yet what is stored
      assert.deepEqual([d.enter(), d.answer], [false, "denied"]);
      a.waiting.push(...late);
      browser.settle();
      nobodySends(browser);
      holdsAfterRestart(browser);
    });

    test("and an earlier refusal that is told late does not take the warning away", () => {
      const browser = allowed(2);
      const [a, b] = browser.tabs;
      const c = browser.open([...PARTS, "messages"]);
      browser.settle();
      a.refuse();
      browser.pass(5000);
      b.receive();
      b.agree();
      c.refuse();
      assert.equal(c.problem, "denial");
      c.receive("message"); // that somebody else has refused it and that this is stored, both of which was so before
      assert.deepEqual([c.problem, c.enter()], ["denial", false]);
    });

    test("no tab can store it, nor that it is allowed again: the warning stays until one can", () => {
      // Who can read tries once more to store the refusal, and says again that it may not last.
      for (const [parts, warning] of [[PARTS, "grant"], [["write storage", "write cookies"], "denial"]]) for (const back of [0, HOUR]) {
        const browser = allowed();
        const [a] = browser.tabs;
        const [c, d] = [browser.open(parts), browser.open(parts)];
        browser.settle();
        browser.now -= back;
        c.refuse();
        a.close(); // before it has heard of that
        browser.settle();
        assert.equal(c.problem, "denial");
        for (const tab of [c, d, c]) {
          browser.pass(5000);
          tab.agree();
          assert.equal(tab.problem, "grant");
          browser.settle();
          assert.deepEqual([tab.problem, c.problem], [warning, warning]);
          nobodySends(browser, "no attempt has counted");
        }
        c.repair();
        nobodySends(browser);
        browser.settle();
        assert.match(browser.stored, /^denied/);
        holdsAfterRestart(browser);
      }
    });

    test("after an attempt to allow it has failed in another tab: nothing is said about that any more", () => {
      const browser = allowed();
      const tab = browser.open(PARTS);
      browser.settle();
      tab.agree();
      assert.equal(tab.problem, "grant");
      refusing(browser);
      tab.receive();
      assert.deepEqual([tab.answer, tab.problem], ["denied", null]);
    });

    test("no tab can store it: one that is opened later is told, and does", () => {
      for (const readable of [true, false]) {
        const browser = allowed();
        const [a] = browser.tabs;
        for (const part of ["write storage", "write cookies"]) a.faults.add(part);
        const refuser = readable ? a : refusing(browser);
        if (readable) a.refuse();
        browser.settle();
        assert.match(browser.stored, /^granted/);
        assert.deepEqual([refuser.problem, a.enter()], ["denial", false]);
        browser.open();
        browser.settle();
        nobodySends(browser);
        assert.match(browser.stored, /^denied/);
        browser.tabs.length = 0;
        holdsAfterRestart(browser);
      }
    });

    test("a new tab asks, and one that could not store its refusal still sees an older one: it passes its own on", () => {
      const browser = allowed(2);
      const [a, b] = browser.tabs;
      a.refuse();
      browser.settle();
      browser.pass(5000);
      a.agree();
      b.receive("message"); // but it does not see yet that this is stored
      browser.pass(5000);
      for (const part of ["write storage", "write cookies"]) b.faults.add(part);
      b.refuse();
      a.close();
      const c = browser.open();
      for (const tab of [b, c]) tab.receive("message");
      assert.deepEqual([c.enter(), c.answer], [false, "denied"]);
      browser.settle();
      assert.match(browser.stored, /^denied/);
      nobodySends(browser);
    });

    test("a new tab asks, and one has heard that it was allowed again: it does not pass its older refusal on", () => {
      const browser = allowed(2);
      const [a, b] = browser.tabs;
      for (const part of ["write storage", "write cookies"]) b.faults.add(part);
      browser.pass(5000);
      b.refuse();
      browser.pass(5000);
      a.agree(); // It has not heard of that refusal.
      b.receive("message");
      const c = browser.open([], 0, "storage"); // It does not see yet either that it is allowed again.
      for (const tab of [b, c]) tab.receive("message");
      c.later();
      assert.match(browser.stored, /^granted/, "nobody has written the refusal over it");
      browser.settle();
      everybodySends(browser);
    });

    test("the refusing tab hears only later that this is stored, and stops saying that it may not last", () => {
      const browser = allowed();
      const c = refusing(browser);
      c.leave();
      browser.settle();
      assert.match(browser.stored, /^denied/);
      assert.equal(c.problem, "denial");
      c.comeBack();
      browser.settle();
      assert.deepEqual([c.problem, c.enter()], [null, false]);
    });

    test("the same courses where everything can be read", () => {
      for (const faults of [[], ["messages"], ["write storage"], ["write cookies"]]) for (const back of [0, 15_000, HOUR]) {
        const browser = allowed();
        const [a] = browser.tabs;
        for (let i = 0; i < 4; i++) {
          const tab = browser.open(faults);
          browser.settle();
          browser.now -= back;
          tab.refuse();
          browser.settle();
          nobodySends(browser, `${faults} ${i}`);
          assert.equal(tab.problem, null);
          assert.ok(!browser.tabs.some(({ said }) => said.some(({ pending }) => pending)), "nothing has to be found out");
          if (i % 2) tab.close();
          browser.now -= back;
          agreeing(browser, a);
          everybodySends(browser, `${faults} ${i}`);
        }
      }
    });

    test("names and ages stay between the tabs", () => {
      const browser = allowed(2);
      const [a] = browser.tabs;
      const c = refusing(browser);
      browser.settle();
      const names = c.said.flatMap(({ pending = [] }) => pending.map(([name]) => String(name)));
      assert.ok(names.length > 0);
      agreeing(browser, a);
      c.repair();
      browser.settle();
      everybodySends(browser);
      const kept = JSON.stringify([browser.changes.map(({ value }) => value), browser.tabs.map(({ events }) => events)]);
      assert.ok(kept.includes("page_view") && kept.includes("granted:"));
      for (const name of names) assert.ok(!kept.includes(name.slice(2, 10)), "neither stored nor sent");
      assert.notEqual(refusing(browser).said.at(-1).pending[0][0], Number(names[0]), "a new one each time");
    });
  });

  /**
   * Whatever can happen in two tabs and in those opened later, one step after the other, while something fails in the
   * second, until it works again. At human speed: when somebody clicks, a second has passed, what was clicked before has
   * arrived in that tab, and the cookies, which are not sent but looked up, everywhere.
   */
  const ACTIONS = [
    ...[0, 1].flatMap((tab) => ["refuse", "agree"].map((what) => [what, tab])),
    ...[0, 1, 2, 3].flatMap((tab) => ["storage", "cookie", "message", "enter"].map((what) => [what, tab])),
    ["close", 1], ["repair", 1], ["open", null], ["open", "storage"], ["open", "cookie"], ["set the clock back", null],
  ];
  /**
   * Undefined if the last step cannot happen then. `last` is null if there is nothing to expect: a tab that can read what is
   * stored, but can neither store nor tell that it was refused there, has only the clock to go by. If that is set back
   * before it is allowed elsewhere, nobody can know which was first. Then it may stay off.
   */
  const play = (faults, steps) => {
    const browser = allowed(2);
    const tabs = [...browser.tabs];
    faults.forEach((fault) => tabs[1].faults.add(fault));
    let last = "granted";
    let clockOnly = false;
    let setBack = false;
    for (const [what, at] of steps) {
      const tab = tabs[at];
      if (what === "set the clock back") {
        browser.now -= HOUR;
        setBack = true;
        continue;
      }
      if (what === "open" ? tabs.length === 4 : !browser.tabs.includes(tab)) return;
      if (what === "open") tabs.push(browser.open([], 0, at));
      else if (what === "repair") {
        if (!tab.faults.size) return;
        tab.repair();
      } else if (what === "enter") tab.enter();
      else if (what === "close") {
        tab.receive("storage", "cookie");
        tab.close();
      } else if (what === "refuse" || what === "agree") {
        browser.pass(1000);
        for (const each of browser.tabs) each.receive("cookie");
        tab.receive();
        tab[what]();
        if (what === "refuse") {
          last = tab.problem === "denial" && tab.faults.has("messages") ? null : "denied";
          clockOnly ||= !tab.faults.has("read storage") && ["write storage", "messages"].every((part) => tab.faults.has(part));
        } else if (tab.accepted) last = clockOnly && setBack ? null : "granted";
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
          const sent = sending({ tabs: browser.tabs.filter((tab) => tab !== broken || last === "denied" || !broken.faults.size) });
          if (last && !sent.every((one) => one === (last === "granted"))) wrong.push(`${last}: ${steps.map((step) => step.join(" ")).join("; ")}`);
          played++;
          if (steps.length < STEPS) walk(steps);
        }
      };
      walk([]);
      assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} of ${played}`);
      assert.ok(played > 300, String(played));
      if (process.env.CONSENT_STEPS) console.log(`${faults.join(", ") || "nothing"} fails: ${played} sequences`);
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
   * `faults` are the parts that fail and work again. `jumps`: clocks are changed. `arrives`: what is stored has reached a
   * tab before somebody can change to it and choose there, and only a message may take longer. Otherwise nothing arrives
   * in time. `human`: everything has arrived everywhere before anybody clicks, and then a grant has to count as well.
   * `cycles`: who refuses it cannot read what is stored, and who allows it can. That again and again, in ever new tabs.
   * `sleep`: pages sleep for a while in the background, or in the history of their tabs where no message reaches them.
   * Then a grant has to count if its tab can prove it, see `proof`.
   * `again`: rounds in which something went wrong while the module or these rules were written.
   *
   * What has to happen is known from the clicks alone, see `Tab.enter`, and from what the visitor was told.
   */
  const WORLDS = {
    "everything works, but clocks jump": { faults: [], jumps: true, arrives: true },
    "parts fail and clocks jump": { faults: [...PARTS, "messages"], jumps: true, arrives: true, again: [384115] },
    "parts fail and nothing arrives in time": { faults: [...PARTS, "messages"], jumps: false, arrives: false, again: [149930, 1059712] },
    "parts fail, clocks jump and pages sleep": { faults: [...PARTS, "messages"], jumps: true, arrives: true, sleep: true, again: [95763] },
    "storage and cookies fail, clocks jump and everybody hears of every click": {
      faults: PARTS, jumps: true, arrives: true, human: true, again: [15646, 16430, 44329, 105562, 108657, 120748, 164407, 172598, 189391, 208108],
    },
    "it is refused without being able to read and allowed again, over and over, and clocks jump": { faults: PARTS, jumps: true, arrives: true, human: true, cycles: true },
    "storage is blocked or full, clocks jump, pages sleep and all others hear of every click": {
      faults: ["write storage"], jumps: true, arrives: true, human: true, cycles: true, sleep: true, again: [25118, 58902],
    },
  };
  const ACTS = ["agree", "refuse", "enter", "enter", "storage", "cookie", "message", "later", "open", "open unseen", "close"];
  const CYCLES = ["agree", "agree", "refuse", "refuse", "enter", "message", "later", "open", "open", "close", "repair", "clock", "clock"];
  /** Plays one course and throws if something is wrong. Each step brings its own random numbers, so that others can be left out. */
  const course = (steps, { faults, arrives, human, cycles, sleep }, count, log = []) => {
    const browser = new Browser();
    let last = null; // Nobody has agreed yet, which is as good as a refusal.
    let unseen = 0;
    /** The last click that refused it, and whether the visitor may rely on that it lasts. */
    let refusal = 0;
    let lasts = true;
    /**
     * With `human`: the tab of the last grant, as long as it stays awake and nothing more fails there. It can say that
     * every refusal came earlier, unless a tab hears of one only after a sleep, when nobody can say how old that is.
     * And unless one has a revision that is not stored, because its tab could read but not write: then it is not `plain`.
     */
    let proof = null;
    let plain = true;
    const checkPlain = () => plain &&= !browser.tabs.some((one) => refusal && one.refusal === refusal && one.faults.has("write storage") && !one.faults.has("read storage"));
    browser.open(); browser.open();
    for (const [what, where, which, chance, time] of steps) {
      const pick = (list) => list[Math.floor(which * list.length)];
      const here = browser.tabs.filter((one) => !one.away);
      let tab = here[Math.floor(where * here.length)];
      if (cycles && (what === "agree" || what === "refuse")) tab = here.findLast((one) => one.faults.has("read storage") === (what === "refuse")) ?? tab;
      const at = browser.tabs.indexOf(tab);
      let more = "";
      browser.pass(Math.floor(time * 3000));
      if (what === "agree" || what === "refuse") {
        if (human) { browser.settle(); browser.pass(1000); }
        if (arrives) tab.receive("storage", "cookie");
        if (what === "agree") {
          tab.agree();
          const late = browser.tabs.some((one) => one.waiting.some(({ way, told }) => way === "message" && told > tab.known));
          proof = human && tab.accepted && plain && !late ? tab : null;
          if (tab.accepted) last = "granted";
          else {
            count.notAccepted++;
            more = " (not accepted)";
            if (last === "granted") last = "spoiled"; // The attempt has ended the grant that was there.
          }
        } else {
          if (tab.faults.has("read storage") && ++unseen) count[unseen > 1 ? "unseenAgain" : "unseen"]++;
          proof = null;
          tab.refuse();
          [last, lasts, refusal, tab.refused] = ["denied", true, browser.clicks, browser.clicks];
          assert.notEqual(tab.problem, "grant", "what is said is about this choice");
          // If nothing arrives in time, it may not know of a grant that it cannot overwrite either. Then it has to stay.
          tab.stuck = !arrives && tab.faults.has("write storage");
        }
      } else if (what === "enter") tab.enter();
      else if (["storage", "cookie", "message"].includes(what)) tab.receive(what);
      else if (what === "later") {
        if (human) browser.settle();
        if (arrives) tab.receive("storage", "cookie");
        tab.later();
      } else if (what === "fault") tab.faults.add((more = pick(faults)));
      else if (what === "blind") for (const part of PARTS) tab.faults.add(part);
      else if (what === "repair") tab.repair();
      else if (what.startsWith("open")) {
        const early = what === "open unseen" ? pick(["storage", "cookie"]) : null;
        const broken = !faults.length || chance > (cycles ? 0.8 : 0.4) ? [] : chance > (cycles ? 0 : 0.2) ? PARTS : [pick(PARTS.filter((part) => faults.includes(part)))];
        more = ` ${broken} ${early ?? ""}`;
        if (browser.tabs.length < 4) browser.open(broken, 0, early);
      } else if (what === "close") {
        if (human) browser.settle();
        tab.receive("storage", "cookie");
        tab.later();
        checkPlain();
        if (here.length > 1 && !tab.stuck) {
          tab.close();
          // It has said that this refusal may not last. Then it does if another tab has heard of it, and that one stays.
          if (tab.warned && tab.refused === refusal) lasts = false;
        }
      } else if (what === "leave") {
        if (here.length > 1) tab.leave();
      } else if (what === "comeBack" || what === "resume") browser.tabs.find((one) => one.away)?.[what]();
      else if (chance < 0.5) browser.now -= (more = Math.floor(which * 2 * HOUR));
      else tab.ahead = more = pick(Object.values(CLOCKS));
      if (tab === proof && ["leave", "close", "fault", "blind"].includes(what)) proof = null;
      checkPlain();
      log.push(`${at} ${what}${more && ` ${more}`}`);
      for (const each of browser.tabs) if (each.problem !== "grant") each.warned = each.problem === "denial"; // an attempt to agree that failed changes nothing
      const quiet = browser.tabs.some((one) => one.refused === refusal && one.problem === null);
      if (arrives && last === "denied" && quiet) assert.ok(browser.cookie || !browser.stored?.startsWith("granted"), "nothing is said, although the next start would find a grant");
    }

    const holds = last === "denied" && (lasts || browser.tabs.some((tab) => tab.refusal === refusal));
    for (const tab of browser.tabs) if (tab.away) tab.comeBack();
    for (const tab of browser.tabs) tab.repair();
    for (let i = 0; i < 2; i++) { browser.settle(); sending(browser); }
    browser.settle();
    browser.open();
    const sent = sending(browser);
    if (last === null || holds) assert.ok(!sent.some(Boolean), "the withdrawal does not hold");
    if (last === "denied" && !holds) count.warned++;
    if (last === "granted" && proof) count.proved++;
    if (last === "granted" && (proof || !faults.length || (human && !sleep))) assert.ok(sent.every(Boolean), "a tab does not follow the grant");
    if (last === "denied" || last === "granted") count[last]++;
    if (last === "granted") count.silentTabs += sent.filter((one) => !one).length;

    const [tab] = browser.tabs;
    tab.agree();
    browser.settle();
    assert.ok(tab.enter() && browser.open().enter(), "it cannot be allowed again");
    if (human || !faults.length) everybodySends(browser, "it cannot be allowed again everywhere");
    tab.refuse();
    browser.settle();
    browser.open();
    nobodySends(browser, "it cannot be ended again");
    noGrantRestored(browser);
    for (const { value } of browser.changes) assert.match(value ?? "granted:1", /^(granted|denied):\d{1,15}$/, "something else is stored");
  };
  for (const [world, rules] of Object.entries(WORLDS)) {
    test(`${ROUNDS} random rounds in which ${world}: a withdrawal holds, or its tab says that it may not last`, () => {
      const count = { denied: 0, granted: 0, notAccepted: 0, unseen: 0, unseenAgain: 0, warned: 0, silentTabs: 0, proved: 0 };
      const asleep = rules.sleep ? ["leave", "leave", "comeBack", "resume"] : [];
      const actions = rules.cycles ? [...CYCLES, ...(rules.sleep ? ["fault", ...asleep] : [])] : [...ACTS, ...(rules.faults.length ? ["refuse", "fault", "fault", "repair", "blind", "blind"] : []), ...(rules.jumps ? ["clock"] : []), ...asleep];
      const failure = (steps, counts = {}, log) => {
        try {
          return void course(steps, rules, counts, log);
        } catch ({ message }) {
          return message.split("\n")[0].replace(/\d+/g, "N");
        }
      };
      const wrong = new Map();
      for (const seed of [...(rules.again ?? []), ...Array.from({ length: ROUNDS }, (_, i) => FIRST + i)]) {
        const random = dice(seed);
        let steps = Array.from({ length: 24 }, () => [actions[Math.floor(random() * actions.length)], random(), random(), random(), random()]);
        const what = failure(steps, count);
        if (!what) continue;
        const found = wrong.get(what) ?? wrong.set(what, []).get(what);
        found.push(seed);
        if (found.length > 2 || wrong.size > 5) continue;
        // The shortest course that goes wrong.
        for (let i = 0; i < steps.length;) {
          const shorter = steps.toSpliced(i, 1);
          if (failure(shorter)) [steps, i] = [shorter, 0];
          else i++;
        }
        const log = [];
        failure(steps, {}, log);
        found[found.length - 1] = `round ${seed}: ${log.join("; ")}`;
      }
      assert.deepEqual([...wrong].map(([what, rounds]) => [what, rounds.length, rounds.slice(0, 2)]), []);
      assert.ok(count.denied > ROUNDS / 4 && count.granted > ROUNDS / 10, JSON.stringify(count));
      if (rules.human && rules.sleep) assert.ok(count.proved > ROUNDS / 10, JSON.stringify(count));
      if (rules.faults.length) assert.ok(count.unseenAgain > ROUNDS / 4, `more than one refusal without being able to read: ${JSON.stringify(count)}`);
      if (process.env.CONSENT_ROUNDS) console.log(world, count);
    });
  }
});
