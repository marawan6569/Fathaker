/**
 * Optional usage statistics. Components call `track` with an event of the catalog and never wait for it.
 *
 * A build without analytics has no configuration, and then everything here does nothing. In a build with
 * analytics nothing starts before the visitor agrees, and an event that happens before that is not kept.
 * No failure in here may reach the caller.
 */
import { writable } from "svelte/store";
import { android } from "../platform";
import {
  CONSENT_CONTRACT, CONSENT_KEY, forgetGrant, forgetObsoleteAnswers, readConsent, saveDenial, saveGrant, type Consent,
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

let current: Consent = null;
/** A refusal that no storage has taken yet. Until then this page is right and the storage is wrong. */
let unsaved = false;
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

/** The app keeps its own copy for the time without this page. Only when both have it is consent given. */
function nativeAnswer(asked: number, granted: boolean, saved: boolean): void {
  if (asked !== generation) return; // the choice has changed since
  if (current === "granted" && !granted) {
    forgetGrant();
    apply(null);
    consentProblem.set("grant");
  } else if (current === "denied" && !saved) {
    consentProblem.set("denial");
  }
}

function apply(next: Consent, chosen = false): void {
  if (next === current) return;
  current = next;
  generation++;
  consent.set(next);
  adapter?.setConsent(next, chosen);
  for (const run of onChange) run();
}

/** Bring this page in line with the storage, which another tab may have changed. True if events may be sent. */
function sync(): boolean {
  if (unsaved) {
    if (saveDenial()) {
      unsaved = false;
      consentProblem.set(null);
    }
    return false;
  }
  const kept = readConsent();
  if (kept !== "unreadable") apply(kept);
  return kept === "granted";
}

/** `saved` is false if the storage may still hold the grant. */
function withdraw(saved: boolean): void {
  unsaved = !saved;
  apply("denied");
  consentProblem.set(saved ? null : "denial");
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
    window.addEventListener("storage", (event) => {
      if (event.key === null) safely(sync);
      if (event.key !== CONSENT_KEY) return;
      // Two quick changes: the storage already holds the second while the first is being told.
      if (event.newValue !== "granted") safely(() => unsaved || apply(event.newValue === "denied" ? "denied" : null));
      safely(sync);
    });
    // Reaches the other tabs even if nothing could be stored.
    if (typeof BroadcastChannel === "function") {
      tabs = new BroadcastChannel("fathaker-analytics");
      tabs.onmessage = ({ data }) =>
        safely(() => {
          if (data?.denied) return withdraw(data.saved === true);
          // A later grant ends a refusal that is still waiting here to be stored.
          unsaved = false;
          consentProblem.set(null);
          sync();
        });
    }
    // A page that was frozen has heard neither.
    window.addEventListener("pageshow", () => safely(sync));
    document.addEventListener("visibilitychange", () => safely(sync));
    const kept = readConsent();
    current = kept === "unreadable" ? null : kept;
    consent.set(current);
    adapter.setConsent(current, false);
  });
  return adapter !== null;
}

/** The visitor has answered. */
export function setConsent(choice: "granted" | "denied"): void {
  if (!adapter) return;
  safely(() => {
    if (choice === "granted") {
      const saved = saveGrant();
      consentProblem.set(saved ? null : "grant");
      if (!saved) return;
      unsaved = false;
      apply("granted", true);
      tabs?.postMessage({ denied: false });
    } else {
      // Stop first. Storing comes second and may fail.
      if (current === "denied") adapter!.setConsent("denied", true); // pressed again, because it was not stored
      else apply("denied", true);
      const saved = saveDenial();
      withdraw(saved);
      tabs?.postMessage({ denied: true, saved });
    }
  });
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

/** True if the event was handed over. With a permit, only if consent has not been interrupted since. */
export function track<N extends EventName>(
  name: N,
  params: EventParams<N>,
  since: { permit?: Permit | null; route?: RouteLabel } = {},
): boolean {
  if (!CONFIG) return false;
  let sent = false;
  safely(() => {
    const now = permit();
    if (!now || (since.permit !== undefined && since.permit !== now)) return;
    const wire = wireParams(name, params, { route: since.route ?? route, app_mode: appMode() });
    if (wire) sent = adapter!.send(name, wire);
    else if (CONFIG.environment === "debug") console.error("[analytics] not in the catalog:", name);
  });
  return sent;
}
