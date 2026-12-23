/**
 * Optional usage statistics. Components call `track` with an event of the catalog and never wait for it.
 *
 * A build without analytics has no configuration, and then everything here does nothing. In a build with
 * analytics nothing starts before the visitor agrees, and an event that happens before that is not kept.
 * No failure in here may reach the caller.
 */
import { writable } from "svelte/store";
import { android } from "../platform";
import { wireParams, type EventName, type EventParams, type WireParams } from "./events.ts";
import { webAdapter } from "./web.ts";

/** Written into the build by `scripts/analytics-config.mjs`. */
export type AnalyticsConfig =
  | { environment: "debug" }
  | { environment: "staging" | "production"; target: "web"; id: string; origins: string[] }
  | { environment: "staging" | "production"; target: "android" };
declare const __FATHAKER_ANALYTICS__: AnalyticsConfig | null;
const CONFIG = typeof __FATHAKER_ANALYTICS__ === "undefined" ? null : __FATHAKER_ANALYTICS__;

export interface Adapter {
  /** Called at every start of the app and after every change of the choice. */
  setConsent(granted: boolean): void;
  /** Only called while consent is given. */
  send(name: string, params: WireParams): void;
}
export type Consent = "granted" | "denied" | null;

/** The number belongs to what the question names. Whoever agreed to less is asked again. */
const KEY = "fathaker-analytics-consent-2";
/** Null until the visitor has chosen. */
export const consent = writable<Consent>(null);
let current: Consent = null;
let adapter: Adapter | null = null;
let started = false;
const onGranted = new Set<() => void>();

/** One owner per platform: the app never runs Google's web tag, and a website build is silent elsewhere. */
function createAdapter(): Adapter | null {
  if (!CONFIG || typeof window === "undefined") return null;
  const native = android();
  if (native) {
    const plugin = native.Plugins?.FathakerAnalytics;
    if (!plugin || (CONFIG.environment !== "debug" && CONFIG.target !== "android")) return null;
    return {
      setConsent: (granted) => void plugin.consent({ granted }).catch(() => {}),
      send: (name, params) => void plugin.log({ name, params }).catch(() => {}),
    };
  }
  if (CONFIG.environment === "debug") {
    const events: Array<{ name: string; params: WireParams }> = [];
    (window as unknown as Record<string, unknown>).__FATHAKER_ANALYTICS_DEBUG__ = events;
    return {
      setConsent: (granted) => void (granted || (events.length = 0)),
      send(name, params) {
        if (events.push({ name, params }) > 500) events.shift();
        console.debug("[analytics]", name, params);
      },
    };
  }
  return CONFIG.target === "web" && CONFIG.origins.includes(location.origin) ? webAdapter() : null;
}

/** The choice is read again for every event, so a refusal in one tab ends collection in all of them. */
function stored(): Consent {
  try {
    const value = localStorage.getItem(KEY);
    return value === "granted" || value === "denied" ? value : null;
  } catch {
    return current; // no storage: the choice lasts as long as this page
  }
}

function apply(next: Consent, starting = false): void {
  if (next === current && !starting) return;
  const agreed = next === "granted" && current !== "granted";
  current = next;
  consent.set(next);
  adapter?.setConsent(next === "granted");
  if (agreed && !starting) for (const run of onGranted) run();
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
  if (!CONFIG) return false;
  safely(() => {
    if (started) return;
    started = true;
    adapter = createAdapter();
    if (!adapter) return;
    window.addEventListener("storage", (event) => {
      if (event.key === KEY || event.key === null) safely(() => apply(stored()));
    });
    apply(stored(), true);
  });
  return adapter !== null;
}

export function setConsent(choice: "granted" | "denied"): void {
  if (!adapter) return;
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* see stored() */
  }
  safely(() => apply(choice));
}

/** Whoever measures a duration starts again from zero when the visitor agrees. */
export function whenGranted(run: () => void): () => void {
  onGranted.add(run);
  return () => onGranted.delete(run);
}

export function track<N extends EventName>(name: N, params: EventParams<N>): void {
  // The first page reports before the layout around it has started.
  if (!CONFIG || !startAnalytics()) return;
  safely(() => {
    apply(stored());
    if (current !== "granted") return;
    const wire = wireParams(name, params);
    if (wire) adapter!.send(name, wire);
    else if (CONFIG.environment === "debug") console.error("[analytics] not in the catalog:", name, params);
  });
}
