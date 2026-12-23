/**
 * Delivery of queued radio events and refresh of the live catalog.
 *
 * One tab at a time talks to the server: under a Web Lock, or an IndexedDB lease where the browser has
 * none. The lock only avoids useless traffic. If two tabs still send the same events, the server counts
 * them once. Nothing here is awaited by navigation or playback, and nothing relies on Background Sync,
 * unload events or `navigator.onLine`: work that is due is retried by the next start, timer or visit.
 */
import type { RadioEventsResult } from "../contracts.v2.generated";
import { validRadioEventsResult } from "../validate.v2.generated.js";
import { acquireInstallerLock, releaseInstallerLock, renewInstallerLock } from "./db.ts";
import { parseLiveCatalog } from "./radioLive.ts";
import {
  dropEvent,
  getRetry,
  loadRadioState,
  markUntried,
  MAX_BATCH,
  randomId,
  saveCatalog,
  setRetry,
  settleBatch,
  takeBatch,
  touchCatalog,
  type Lane,
  type RadioEvent,
} from "./radioQueue.ts";

export const REQUEST_TIMEOUT_MS = 15_000;
export const CATALOG_MAX_AGE_MS = 10 * 60_000;
const START_MAX_AGE_MS = 30_000;
const BASE_DELAY_MS = 2_000;
const MAX_DELAY_MS = 15 * 60_000;
const MAX_SERVER_DELAY_MS = 60 * 60_000;
const MAX_RESPONSE_CHARS = 4 * 1024 * 1024;
const LEASE = "radioSyncLease";
const LEASE_MS = 3 * REQUEST_TIMEOUT_MS;

/** The API refused the request itself. Its answer proves that no event was counted. */
const BAD_BATCH = new Set(["invalid_json", "invalid_batch", "batch_too_large", "payload_too_large"]);
const NOT_COUNTED = new Set([...BAD_BATCH, "unsupported_schema", "rate_limited", "temporarily_unavailable"]);

/** Why a run starts. `event` and `timer` respect every pause. The others end one caused by the network. */
export type SyncReason = "start" | "online" | "visible" | "lookup" | "event" | "timer";

export interface RadioSyncOptions {
  api: string;
  dbName: string;
  onChange: () => void;
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  useWebLocks?: boolean;
  timeoutMs?: number;
}

/** Exponential with jitter, between 50% and 100% of the step. Never earlier than the server asked. */
export function retryDelay(failures: number, retryAfterMs: number | null, random: number): number {
  const step = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(failures - 1, 20));
  const delay = Math.round(step * (0.5 + random / 2));
  return retryAfterMs === null ? delay : Math.min(MAX_SERVER_DELAY_MS, retryAfterMs) + Math.min(delay, 10_000);
}

/** `Retry-After` in seconds or as a date. */
export function retryAfterMs(header: string | null, now: number): number | null {
  if (!header) return null;
  const ms = /^\s*\d+\s*$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

class Failure extends Error {
  retryAfter: number | null;
  /** No answer at all. Another request would most likely fail as well. */
  network: boolean;
  constructor(message: string, retryAfter: number | null = null, network = false) {
    super(message);
    this.retryAfter = retryAfter;
    this.network = network;
  }
}

export class RadioSync {
  private o: Required<RadioSyncOptions>;
  private owner = randomId();
  private running: Promise<void> | null = null;
  private next: SyncReason | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(options: RadioSyncOptions) {
    this.o = {
      fetch: (...args) => globalThis.fetch(...args),
      now: Date.now,
      random: Math.random,
      useWebLocks: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      ...options,
    };
  }

  /** Start a run, or one more after the current run. Resolves when the queue has been dealt with. */
  request(reason: SyncReason): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      if (this.next === null || this.next === "event" || this.next === "timer") this.next = reason;
      return this.running;
    }
    clearTimeout(this.timer);
    this.running = (async () => {
      for (let r: SyncReason | null = reason; r !== null; r = this.next) {
        this.next = null;
        await this.exclusively(() => this.run(r!)).catch(() => {}); // storage failed: the timer tries again
      }
    })().finally(async () => {
      this.running = null;
      await this.schedule();
    });
    return this.running;
  }

  /** Collect events that follow each other closely into one request. */
  soon(): void {
    if (this.running) void this.request("event");
    else this.wake(1_000, "event");
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private wake(ms: number, reason: SyncReason): void {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => void this.request(reason), Math.max(0, ms));
  }

  private async schedule(): Promise<void> {
    try {
      const { o } = this;
      const [state, events, catalog] = await Promise.all([
        loadRadioState(o.dbName),
        getRetry(o.dbName, "events"),
        getRetry(o.dbName, "catalog"),
      ]);
      const now = o.now();
      const due: number[] = [];
      if (state.queued) due.push(events?.until ?? now);
      // Not while the events wait for a connection. And a hidden page has nothing to show: becoming
      // visible starts a run.
      if (events?.cause !== "network" && (typeof document === "undefined" || !document.hidden)) {
        due.push(catalog?.until ?? (state.catalog?.checkedAt ?? now) + CATALOG_MAX_AGE_MS);
      }
      if (!due.length || this.running) return;
      this.wake(Math.min(MAX_SERVER_DELAY_MS, Math.max(1_000, Math.min(...due) - now)), "timer");
    } catch {
      this.wake(60_000, "timer");
    }
  }

  private async exclusively(work: () => Promise<void>): Promise<void> {
    const { dbName } = this.o;
    if (this.webLocks) {
      await navigator.locks.request(`${dbName}-radio-sync`, work);
      return;
    }
    // Another tab holds the lease for a few requests at most, or died and lets it expire.
    for (const deadline = Date.now() + 2 * LEASE_MS; !(await this.lease(acquireInstallerLock)); ) {
      if (this.stopped || Date.now() > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    try {
      await work();
    } finally {
      await releaseInstallerLock(this.owner, dbName, LEASE).catch(() => {});
    }
  }
  private get webLocks(): boolean {
    return this.o.useWebLocks && typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
  }
  private lease(action: typeof acquireInstallerLock): Promise<boolean> {
    return action(this.owner, { dbName: this.o.dbName, ttlMs: LEASE_MS, key: LEASE });
  }

  private async run(reason: SyncReason): Promise<void> {
    const reconnected = reason !== "event" && reason !== "timer";
    const reachable = await this.lane("events", reconnected, () => this.flush());
    if (!reachable) return;
    const { catalog } = await loadRadioState(this.o.dbName);
    const age = catalog ? this.o.now() - catalog.checkedAt : Infinity;
    const maxAge = reason === "lookup" ? 0 : reason === "start" ? START_MAX_AGE_MS : CATALOG_MAX_AGE_MS;
    // A clock that was set back makes the age negative.
    if (age >= maxAge || age < 0) {
      await this.lane("catalog", reconnected, () => this.refresh(catalog?.revision ?? null));
    }
  }

  /** Run one kind of request unless it is paused. False: the server cannot be reached at the moment. */
  private async lane(name: Lane, reconnected: boolean, work: () => Promise<void>): Promise<boolean> {
    const { dbName, now, random } = this.o;
    const retry = await getRetry(dbName, name);
    const wait = retry ? retry.until - now() : 0;
    // A pause longer than any we set means that the clock was changed.
    if (retry && wait > 0 && wait <= MAX_SERVER_DELAY_MS + 10_000 && (retry.cause === "server" || !reconnected)) {
      return retry.cause !== "network";
    }
    try {
      await work();
      if (retry) await setRetry(dbName, name, null);
      return true;
    } catch (err) {
      const failure = err instanceof Failure ? err : new Failure(String(err));
      const failures = (retry?.failures ?? 0) + 1;
      const delay = retryDelay(failures, failure.retryAfter, random());
      const cause = failure.retryAfter !== null ? "server" : failure.network ? "network" : "answer";
      await setRetry(dbName, name, { failures, until: now() + delay, cause });
      return !failure.network;
    }
  }

  private async flush(): Promise<void> {
    const { dbName } = this.o;
    for (let limit = MAX_BATCH; ; ) {
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      const batch = await takeBatch(dbName, { limit, offline, now: this.o.now() });
      if (!batch.length) return;
      const refused = await this.deliver(batch);
      if (!refused) {
        this.o.onChange();
      } else if (batch.length > 1) {
        limit = Math.ceil(batch.length / 2); // find the event that spoils the batch
      } else {
        await dropEvent(dbName, batch[0]);
        limit = MAX_BATCH;
        this.o.onChange();
      }
    }
  }

  /** True if the server refused the batch as malformed. Throws if the batch has to be sent again later. */
  private async deliver(batch: RadioEvent[]): Promise<boolean> {
    const { dbName } = this.o;
    const events = batch.map(({ eventId, type, stationId, installationId }) =>
      type === "like" ? { eventId, type, stationId, installationId } : { eventId, type, stationId },
    );
    const { status, text, retryAfter } = await this.call("events/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schema: 1, events }),
    });
    const data = json(text);
    if (status === 200 && validRadioEventsResult(data)) {
      const result = data as RadioEventsResult;
      if (result.results.length === batch.length && result.results.every((r, i) => r.eventId === batch[i].eventId)) {
        await settleBatch(dbName, batch, result);
        return false;
      }
    }
    // Only our own API counts here. A proxy or a misconfigured host may answer 400 to a good batch.
    const error = status !== 200 && data?.schema === 1 ? String(data.error) : "";
    if (NOT_COUNTED.has(error)) await markUntried(dbName, batch);
    if (BAD_BATCH.has(error)) return true;
    throw new Failure(`events: ${status} ${error}`, retryAfter);
  }

  private async refresh(revision: string | null): Promise<void> {
    const { dbName, now } = this.o;
    const { status, text, retryAfter } = await this.call("catalog/", {
      headers: revision ? { "If-None-Match": `W/"${revision}"` } : {},
    });
    if (status === 304 && revision) return touchCatalog(dbName, now());
    const catalog = status === 200 ? parseLiveCatalog(text) : null;
    if (!catalog) throw new Failure(`catalog: ${status}`, retryAfter);
    await saveCatalog(dbName, catalog, now());
    this.o.onChange();
  }

  private async call(path: string, init: RequestInit) {
    const { api, timeoutMs, now } = this.o;
    if (!this.webLocks && !(await this.lease(renewInstallerLock))) throw new Failure("Another tab took over.");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await this.o.fetch(api + path, {
        ...init,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: abort.signal,
      });
      const text = response.status === 304 ? "" : await response.text();
      if (text.length > MAX_RESPONSE_CHARS) throw new Failure("The answer is too large.");
      return { status: response.status, text, retryAfter: retryAfterMs(response.headers.get("Retry-After"), now()) };
    } catch (err) {
      throw err instanceof Failure ? err : new Failure(String(err), null, true);
    } finally {
      clearTimeout(timer);
    }
  }
}

function json(text: string): { schema?: unknown; error?: unknown } | null {
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}
