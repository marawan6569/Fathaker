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

/** The choice this page goes by. */
let latest: Decision = UNANSWERED;
/** The highest revision this page has come across, also of choices it did not go by. The visitor's next one is higher. */
let seen = UNANSWERED.revision;
/** The latest grant that another tab has told of. It may not be to be seen in the storage here yet. */
let toldGrant = UNANSWERED.revision;
/** This page has to see to it that its refusal is stored: it was given here, or in a tab that could not write it down. */
let entrusted = false;
/** The Android app has stored the refusal. */
let heldNatively = false;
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
function adopt(next: Decision): void {
  if (latest.answer === "granted" && next.answer === "granted") apply({ ...next, answer: null });
  apply(next);
  consentProblem.set(null);
}

/** The visitor is told if the next start may not know of it. */
function storeRefusal(): void {
  if (!saveDecision(latest) && !heldNatively) consentProblem.set("denial");
  else if (get(consentProblem) === "denial") consentProblem.set(null);
}

function look(): Stored {
  const kept = readDecision();
  seen = Math.max(seen, kept.revision);
  return kept;
}

/**
 * Compares this page with the storage, which another tab may have changed. True if events may be sent.
 *
 * A stored refusal counts whatever its revision: whoever refused may not have known how late the grant is dated.
 * Nothing in here writes a grant, only the visitor's click does, so that none can come back over a refusal. And only
 * a page that is entrusted with it writes a refusal: another one may just not see yet what has been chosen since.
 */
function sync(): boolean {
  const kept = look();
  const refused = kept.answer === "denied";
  if (refused && latest.answer !== "denied") adopt(kept);
  else if (kept.blind) return false;
  else if (latest.answer === "denied" && (kept.revision < latest.revision || (kept.revision === latest.revision && !refused))) {
    if (entrusted && toldGrant <= latest.revision) storeRefusal();
  } else if (refused) {
    latest = kept;
    if (get(consentProblem) === "denial") consentProblem.set(null); // another tab could store it
  } else if (!kept.certain) return false;
  else if (kept.answer === "granted") {
    if (latest.answer !== "granted" || kept.revision !== latest.revision) adopt(kept);
  } else if (latest.answer === "granted") apply({ ...latest, answer: null }); // it is gone
  return latest.answer === "granted";
}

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
    // Reaches the other tabs even if nothing could be stored. It may arrive late, so it says which choice it is
    // about. A grant is only taken from the storage.
    if (typeof BroadcastChannel === "function") {
      tabs = new BroadcastChannel("fathaker-analytics");
      tabs.onmessage = ({ data }) => safely(() => {
        const revision = Number(data?.revision);
        if (!Number.isSafeInteger(revision)) return;
        seen = Math.max(seen, revision);
        if (data.answer === "granted") toldGrant = Math.max(toldGrant, revision);
        else if (data.answer === "denied" && revision >= latest.revision) {
          adopt({ answer: "denied", revision });
          entrusted = !data.stored;
        }
        // If it is stored, the storage tells that by itself. What is to be read there now may still be older.
        if (!data.stored) sync();
      });
    }
    // A page that was frozen has heard neither.
    window.addEventListener("pageshow", () => safely(sync));
    document.addEventListener("visibilitychange", () => safely(sync));
    const kept = look();
    if (kept.answer || kept.certain) latest = kept;
    consent.set(latest.answer);
    adapter.setConsent(latest.answer, false);
    if (latest.answer === "denied" && !kept.blind) saveDecision(latest); // the cookie alone would end one day
  });
  return adapter !== null;
}

/** The visitor has answered. Each answer is a new choice, also if it is the same as the last. */
export function setConsent(choice: "granted" | "denied"): void {
  if (!adapter) return;
  let stored = false;
  if (choice === "denied") {
    const { blind } = look();
    apply(decide("denied", seen, blind), true); // stop first: storing may fail, and so may cleaning up
    consentProblem.set(null);
    safely(() => {
      storeRefusal();
      const kept = look();
      stored = kept.answer === "denied" && kept.revision === latest.revision; // and not only an earlier one
    });
  } else {
    safely(sync);
    const next = decide("granted", seen);
    seen = next.revision; // for a moment it is there for the other tabs, even if it has to be removed again
    stored = saveDecision(next);
    if (!stored) return safely(() => void (sync() || consentProblem.set("grant")));
    apply(next, true);
    consentProblem.set(null);
  }
  safely(() => tabs?.postMessage({ ...latest, stored }));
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
