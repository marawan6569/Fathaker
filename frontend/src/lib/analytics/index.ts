/**
 * Optional usage statistics. Components call `track` with an event of the catalog and never wait for it.
 *
 * A build without analytics has no configuration, and then everything here does nothing. In a build with
 * analytics nothing starts before the visitor agrees, and an event that happens before that is not kept.
 * No failure in here may reach the caller.
 */
import { get, writable } from "svelte/store";
import { android } from "../platform";
import {
  CONSENT_CONTRACT, CONSENT_KEY, decide, forgetDecision, forgetObsoleteAnswers, readDecision, saveDecision, UNANSWERED,
  type Consent, type Decision, type Stored,
} from "./consent.ts";
import {
  routeLabel, wireParams, type EventContext, type EventName, type EventParams, type RouteLabel, type WireParams,
} from "./events.ts";
import { webAdapter } from "./web.ts";

/** Written into the build by `scripts/analytics-config.mjs`. */
export type AnalyticsConfig =
  | { environment: "debug" }
  | { environment: "staging" | "production"; target: "web"; id: string; origins: string[]; cookies: CookieScope }
  | { environment: "staging" | "production"; target: "android" };
/** The cookies of this environment's tag: their first part, and the domain they are set for (`none`: this host). */
export interface CookieScope {
  prefix: string;
  domain: string;
}
declare const __FATHAKER_ANALYTICS__: AnalyticsConfig | null;
const CONFIG = typeof __FATHAKER_ANALYTICS__ === "undefined" ? null : __FATHAKER_ANALYTICS__;

export interface Adapter {
  /** Called at every start and after every change. `chosen` is true only when the visitor has just answered. */
  setConsent(consent: Consent, chosen: boolean): void;
  /** Only called while consent is given. False if the event is known to be lost. */
  send(name: string, params: WireParams): boolean;
}
export type { Consent };
/** One uninterrupted time of consent on one page load. What began in one may not be reported in another. */
export type Permit = string & { readonly permit: unique symbol };

/** Null until the visitor has chosen. */
export const consent = writable<Consent>(null);
/** The choice could not be stored: a grant was not accepted, or a refusal may be gone after a restart. */
export const consentProblem = writable<"grant" | "denial" | null>(null);

/** Milliseconds, more than it takes until every page has heard of a choice. */
const MOMENT = 300;
/** The choice this page goes by. */
let latest: Decision = UNANSWERED;
/** The highest revision this page has come across, also of choices it did not go by. The visitor's next one is higher. */
let seen = UNANSWERED.revision;
/** The latest grant that another tab has told of. */
let toldGrant = UNANSWERED.revision;
/** This page has to see to it that its refusal is stored: it was given here, or in a tab that could not write it down. */
let entrusted = false;
/** The Android app has stored the refusal. */
let heldNatively = false;
/**
 * Refusals that were given in a page which could not read the storage, so that they have no revision: nobody can say yet
 * what they are later than. Each has a random name. It was given `at` the latest, and `time` is what the clock said then.
 * While there is one, no grant counts in this page, whatever is stored. A page that can read the storage settles it, see
 * `settlePending`.
 */
const pending = new Map<number, { at: number; time: number }>();
/** The revisions they were given then. */
const settled = new Map<number, number>();
/** The last grant that was given in this page. `at` is always a time of `performance.now()`, which goes on whatever the clock says. */
let ownGrant = { revision: UNANSWERED.revision, at: -Infinity };
let settling: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
let route: RouteLabel = "/other/";
let adapter: Adapter | null = null;
let started = false;
let tabs: BroadcastChannel | null = null;
const onChange = new Set<() => void>();

/** One owner per platform: the app never runs Google's web tag, and a website build is silent elsewhere. */
function createAdapter(): Adapter | null {
  if (!CONFIG) return null;
  const native = android();
  if (native) {
    const plugin = native.Plugins?.FathakerAnalytics;
    if (!plugin || (CONFIG.environment !== "debug" && CONFIG.target !== "android")) return null;
    return {
      setConsent(next, chosen) {
        const asked = generation;
        plugin
          .consent({ granted: next === "granted", chosen, contract: CONSENT_CONTRACT, route })
          .catch(() => ({ granted: false, saved: false }))
          .then(({ granted, saved }) => safely(() => nativeAnswer(asked, granted, saved)));
      },
      send(name, params) {
        void plugin.log({ name, params }).catch(() => {});
        return true;
      },
    };
  }
  if (CONFIG.environment === "debug") {
    const events: Array<{ name: string; params: WireParams }> = [];
    (window as unknown as Record<string, unknown>).__FATHAKER_ANALYTICS_DEBUG__ = events;
    return {
      setConsent: (next) => void (next === "granted" || (events.length = 0)),
      send(name, params) {
        if (events.push({ name, params }) > 500) events.shift();
        console.debug("[analytics]", name, params);
        return true;
      },
    };
  }
  return CONFIG.target === "web" && CONFIG.origins.includes(location.origin) ? webAdapter(CONFIG) : null;
}

/** The app keeps a copy, so that a refusal is still known if one of the two was lost. It needs both to agree. */
function nativeAnswer(asked: number, granted: boolean, saved: boolean): void {
  if (asked !== generation) return; // the choice has changed since
  if (latest.answer === "granted" && !granted) {
    forgetDecision();
    apply({ ...latest, answer: null });
    consentProblem.set("grant");
  } else if (latest.answer === "denied" && saved) {
    heldNatively = true; // enough, even if this page could not store it
    consentProblem.set(null);
  }
}

/** Every part happens whatever becomes of the others. */
function apply(next: Decision, chosen = false): void {
  const changed = next.answer !== latest.answer;
  latest = next;
  entrusted = chosen && next.answer === "denied";
  seen = Math.max(seen, next.revision);
  if (changed) {
    generation++;
    heldNatively = false;
    safely(() => consent.set(next.answer));
  }
  // A refusal that is repeated is also cleaned up after once more.
  if (changed || (chosen && next.answer === "denied")) safely(() => adapter?.setConsent(next.answer, chosen));
  if (changed) for (const run of onChange) safely(run);
}

/** A choice from elsewhere. Between two grants there may have been a refusal that was not heard of here. */
function adopt(next: Decision, stored = true): void {
  const refused = latest.answer === "denied";
  if (latest.answer === "granted" && next.answer === "granted") apply({ ...next, answer: null });
  apply(next);
  // A page that has refused goes on saying what may not last, or could not be saved, until a refusal is stored.
  if ((stored && !pending.size) || !refused) consentProblem.set(null);
}

/** The visitor is told if the next start may not know of it. True if it is stored, and not only an earlier one. */
function storeRefusal(chosen = false): boolean {
  if (!saveDecision(latest, chosen) && !heldNatively) consentProblem.set("denial");
  else if (get(consentProblem) === "denial") consentProblem.set(null);
  const kept = look();
  return kept.answer === "denied" && kept.revision === latest.revision;
}

function look(): Stored {
  const kept = readDecision();
  seen = Math.max(seen, kept.revision);
  return kept;
}

/** What tabs tell each other. The names of refusals are only ever in here. They are not stored and never reported. */
interface Message {
  answer?: Consent;
  revision?: number;
  /** Otherwise whoever hears of this choice has to store it. */
  stored?: boolean;
  /** The refusals without a revision that were given before this choice, or are this one. */
  settles?: number[];
  /** Refusals without a revision, how many milliseconds ago each was given at least, and when by the clock. */
  pending?: Array<[name: number, age: number, time: number]>;
  /** Whoever knows of a refusal that is not to be found in the storage shall say so. */
  asks?: boolean;
}
/** Every message tells how high the revisions are, because the next choice has to be later than all, in whatever tab. */
const tell = (message: Message): void => tabs?.postMessage({ ...message, seen });

/** The storage does not tell of the refusal this page goes by, nor has a later grant been told of. */
function isUntold(): boolean {
  const kept = look();
  return latest.answer === "denied" && toldGrant <= latest.revision && !(kept.answer === "denied" && kept.revision >= latest.revision);
}

/** Says what the others may not know. */
function report(asks = false): void {
  const { answer, revision } = latest;
  const now = performance.now();
  if (pending.size) tell({ answer, revision, pending: [...pending].map(([name, { at, time }]) => [name, now - at, time]), asks });
  else if (isUntold()) tell({ answer, revision, stored: false, asks });
  else tell({ asks });
}

/** Tells the others of a choice. It was made, or put, after every refusal that is pending here, so these are settled. */
function announce({ answer, revision }: Decision, stored: boolean): void {
  const settles = [...pending.keys()];
  settle(settles, answer, revision);
  tell({ answer, revision, stored, settles });
}

function settle(names: number[], answer: Consent, revision: number): void {
  for (const name of names) {
    pending.delete(name);
    settled.set(name, answer === "granted" ? revision - 1 : revision);
  }
}

/**
 * Nobody has done it so far, or has known better. What is later than everything can only be said by who sees what is
 * stored. If two pages do it in the same moment, they give the same revision, because each has told what it has seen,
 * and the time is that of the click.
 */
function settlePending(): void {
  settling = undefined;
  if (!pending.size || look().blind) return;
  apply(decide("denied", seen, Math.max(...[...pending.values()].map(({ time }) => time))));
  entrusted = true;
  announce(latest, storeRefusal(true));
}

/** Off, just below what this page goes by. A higher number could end a later grant whose page does not know that number. */
const withoutRevision = (): Decision => ({ answer: "denied", revision: latest.answer === "denied" ? latest.revision : latest.revision - 1 });

/** A refusal without a revision counts, unless it is certain that it was allowed again since, in this page. */
function hold(name: number, age: number, time: number): void {
  const at = Math.min(performance.now() - age, pending.get(name)?.at ?? Infinity);
  if (at < ownGrant.at - MOMENT && !settled.has(name)) settle([name], "granted", ownGrant.revision);
  const revision = settled.get(name);
  if (revision !== undefined) return tell({ answer: "denied", revision, stored: !isUntold(), settles: [name] });
  pending.set(name, { at, time });
  if (latest.answer !== "denied") adopt(withoutRevision(), false);
}

/** It may arrive late, so it says which choice it is about. A grant is only taken from the storage. */
function hear(message: Message & { seen: number }): void {
  const { answer = null, revision = UNANSWERED.revision, stored = false, settles = [], pending: unsettled = [], asks } = message;
  if (!Number.isSafeInteger(message.seen)) return;
  seen = Math.max(seen, message.seen);
  settle(settles, answer, revision);
  if (answer === "granted") toldGrant = Math.max(toldGrant, revision);
  else if (answer === "denied" && revision >= latest.revision) {
    adopt({ answer, revision }, stored);
    entrusted = !stored;
  }
  for (const refusal of unsettled) hold(...refusal);
  if (settles.length || unsettled.length) sync();
  // If it is stored, the storage tells that by itself. If not, this page does it, and soon: the visitor may leave.
  // But first it hears what else is waiting. After some time asleep that may be a later choice.
  else if (answer && !stored) storeAfter(0);
  // Whoever knows less than this page would date the next choice too low if the clock was set back.
  if (asks || message.seen < seen) report();
}

/**
 * Compares this page with the storage, which another tab may have changed. True if events may be sent.
 *
 * A stored refusal counts whatever its revision: whoever refused may not have known how late the grant is dated. One that
 * only a cookie tells of ends the choice this page goes by, and no later one: while a grant is being stored, the cookie
 * of the refusal before it is still there for a moment.
 * Nothing in here writes a grant, only the visitor's click does, so that none can come back over a refusal. And only
 * a page that is entrusted with it writes a refusal: another one may just not see yet what has been chosen since. For
 * the same reason it does so a moment later, `mayStore`.
 */
function sync(mayStore = false): boolean {
  const kept = look();
  const refused = kept.answer === "denied";
  if (pending.size) {
    // Whoever has settled it, or knows that it was given earlier, says so within a moment.
    if (!kept.blind && settling === undefined) {
      settling = setTimeout(() => safely(settlePending), MOMENT);
      report(true);
    }
    return false;
  }
  if (refused && latest.answer !== "denied") adopt(kept.undated ? { ...latest, answer: "denied" } : kept);
  else if (kept.blind) return false;
  else if (latest.answer === "denied" && (kept.revision < latest.revision || (kept.revision === latest.revision && !refused))) {
    if (entrusted && toldGrant <= latest.revision) {
      if (mayStore) storeRefusal();
      else storeAfter(MOMENT);
    }
  } else if (refused) {
    if (!kept.undated) latest = kept;
    if (get(consentProblem) === "denial") consentProblem.set(null); // another tab could store it
  } else if (!kept.certain) return false;
  else if (kept.answer === "granted") {
    if (latest.answer !== "granted" || kept.revision !== latest.revision) adopt(kept);
  } else if (latest.answer === "granted") apply({ ...latest, answer: null }); // it is gone
  return latest.answer === "granted";
}

const storeAfter = (delay: number) => void setTimeout(() => safely(() => sync(true)), delay);

function safely(work: () => void): void {
  try {
    work();
  } catch (error) {
    if (CONFIG?.environment === "debug") console.error("[analytics]", error);
  }
}

/** Start with the stored choice. False if this build or this place has no analytics. */
export function startAnalytics(): boolean {
  if (!CONFIG || typeof window === "undefined") return false;
  safely(() => {
    if (started) return;
    started = true;
    forgetObsoleteAnswers();
    adapter = createAdapter();
    if (!adapter) return;
    window.addEventListener("storage", ({ key }) => {
      if (key === null || key === CONSENT_KEY) safely(sync);
    });
    // Reaches the other tabs even if nothing could be stored.
    if (typeof BroadcastChannel === "function") {
      tabs = new BroadcastChannel("fathaker-analytics");
      tabs.onmessage = ({ data }) => safely(() => hear(data));
    }
    // A page that slept has missed what was said, or hears it only now. What it was about to do has to wait for that.
    const wake = () => safely(() => {
      clearTimeout(settling);
      settling = undefined;
      report(true);
      sync();
    });
    window.addEventListener("pageshow", ({ persisted }) => (persisted ? wake() : safely(sync)));
    document.addEventListener("resume", wake);
    document.addEventListener("visibilitychange", () => safely(sync));
    const kept = look();
    if (kept.undated) latest = { ...latest, answer: "denied" }; // as in `sync`
    else if (kept.answer || kept.certain) latest = kept;
    consent.set(latest.answer);
    adapter.setConsent(latest.answer, false);
    report(true);
    // The cookie alone would end one day. It may also just be about to go, because it was allowed again elsewhere.
    if (kept.undated) setTimeout(() => safely(() => {
      sync();
      const still = look();
      if (still.undated && !still.blind && still.revision >= latest.revision) {
        latest = still;
        storeRefusal();
      }
    }), MOMENT);
  });
  return adapter !== null;
}

/** The visitor has answered. Each answer is a new choice, also if it is the same as the last. */
export function setConsent(choice: "granted" | "denied"): void {
  if (!adapter) return;
  if (choice === "denied") {
    const { blind } = look();
    if (blind) pending.set(Math.random(), { at: performance.now(), time: Date.now() });
    // Stop first: storing may fail, and so may cleaning up.
    apply(blind ? withoutRevision() : decide("denied", seen), true);
    consentProblem.set(null);
    let stored = false;
    safely(() => (stored = storeRefusal(true)));
    safely(() => (blind ? report() : announce(latest, stored)));
  } else {
    safely(sync);
    const next = decide("granted", seen);
    seen = next.revision; // for a moment it is there for the other tabs, even if it has to be removed again
    if (!saveDecision(next, true)) return safely(() => {
      report();
      if (!sync()) consentProblem.set("grant");
      else ownGrant = { revision: latest.revision, at: performance.now() }; // the one from before is still there, and confirmed
    });
    // First this: some things are reported as soon as `apply` runs, and nothing is while a refusal is pending.
    safely(() => announce(next, true));
    apply(next, true);
    ownGrant = { revision: next.revision, at: performance.now() };
    consentProblem.set(null);
  }
}

/** Whoever measures something over time starts again from nothing, whenever consent is given or withdrawn. */
export function whenConsentChanges(run: () => void): () => void {
  onChange.add(run);
  return () => onChange.delete(run);
}

/** The page that events belong to from now on. */
export function enterPage(routeId: string | null | undefined): RouteLabel {
  return (route = routeLabel(routeId));
}

/** Where the app runs: the same page can be a tab, an installed web app or the Android app. */
function appMode(): EventContext["app_mode"] {
  if (android()) return "android";
  const ios = (navigator as { standalone?: boolean }).standalone === true;
  return ios || matchMedia("(display-mode: standalone)").matches ? "installed" : "browser";
}

/** Null without consent. Taken when an action begins, and given to `track` when its result is known. */
export function permit(): Permit | null {
  let allowed = false;
  // The first page reports before the layout around it has started.
  if (startAnalytics()) safely(() => (allowed = sync()));
  // The time origin tells a page load from the one before it, whose state may come back from the history.
  return allowed ? (`${performance.timeOrigin}/${generation}` as Permit) : null;
}

/**
 * True if the event was handed over. With a permit, only if consent has not been interrupted since. Parameters that
 * take work are given as a function. It is only called when the event may be sent, and no failure of it gets out.
 */
export function track<N extends EventName>(
  name: N,
  params: EventParams<N> | (() => EventParams<N>),
  since: { permit?: Permit | null; route?: RouteLabel } = {},
): boolean {
  if (!CONFIG) return false;
  let sent = false;
  safely(() => {
    const now = permit();
    if (!now || (since.permit !== undefined && since.permit !== now)) return;
    const given = typeof params === "function" ? params() : params;
    const wire = wireParams(name, given, { route: since.route ?? route, app_mode: appMode() });
    if (wire) sent = adapter!.send(name, wire);
    else if (CONFIG.environment === "debug") console.error("[analytics] not in the catalog:", name);
  });
  return sent;
}
