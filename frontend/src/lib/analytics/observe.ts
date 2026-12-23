/** Events that belong to the app as a whole. Components report their own with `track`. */
import { get } from "svelte/store";
import { android } from "../platform";
import { mediaTime, playback } from "../playback";
import type { PlayerState } from "../audio";
import { v2InstallState } from "../v2/runtime";
import type { InstallerSnapshot } from "../v2/installer";
import { offlineBucket, waitBucket, type EventParams } from "./events.ts";
import { ListeningMeter, TICK_MS, type ListeningState } from "./listening.ts";
import { ReadingMeter } from "./reading.ts";
import { consent, permit, startAnalytics, track, whenConsentChanges, type Permit } from ".";

function listeningState(s: PlayerState): ListeningState {
  const id = /^radio-(\d+)$/.exec(s.key)?.[1];
  const phase =
    s.phase === "failed" || s.phase === "interrupted" ? "error"
    : s.phase === "buffering" ? "loading"
    : s.phase === "idle" ? "paused"
    : s.phase;
  const error =
    s.availability === "offline" || s.availability === "missing" ? s.availability
    : s.phase === "interrupted" ? "interrupted"
    : "source";
  return { station: id ? Number(id) : null, phase, error };
}

/** The website only. In the app the playback service measures, because it plays on without this page. */
function observeRadio(): () => void {
  if (android()) return () => {};
  const meter = new ListeningMeter(track);
  const now = () => performance.now();
  const stop = [
    playback.subscribe((s) => meter.update(listeningState(s), now(), mediaTime())),
    whenConsentChanges(() => meter.forget(now(), mediaTime())),
  ];
  const timer = setInterval(() => meter.tick(now(), mediaTime()), TICK_MS);
  const visibility = () => meter[document.hidden ? "hide" : "show"](now(), mediaTime());
  visibility();
  document.addEventListener("visibilitychange", visibility);
  const close = () => meter.close(now(), mediaTime());
  window.addEventListener("pagehide", close);
  return () => {
    close();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", close);
    for (const run of stop) run();
  };
}

const FAILURES: Partial<Record<InstallerSnapshot["state"], EventParams<"library_install">["install_result"]>> = {
  interrupted: "network",
  insufficient_storage: "storage",
  verification_failed: "verification",
  incompatible_release: "incompatible",
};

/** Only the tab that does the work passes through these states. */
function observeLibrary(): () => void {
  let kind: EventParams<"library_install">["install_kind"] = "first";
  let running = false;
  let since: Permit | null = null;
  const reported = new Set<string>();
  return v2InstallState.subscribe(({ state, activeReleaseId }) => {
    const failure = FAILURES[state];
    if (state === "downloading_packs" && !running) {
      running = true;
      kind = activeReleaseId ? "update" : "first";
      since = permit();
      track("library_install", { install_kind: kind, install_result: "started" });
    } else if (state === "atomically_activated" && running) {
      running = false;
      track("library_install", { install_kind: kind, install_result: "completed" }, { permit: since });
    } else if (state === "paused" || state === "ready_offline") {
      running = false;
    } else if (failure && (running || (failure !== "network" && !reported.has(failure)))) {
      // Without a download, "interrupted" only means that there is no connection.
      const begun = running ? { permit: since } : {};
      running = false;
      if (track("library_install", { install_kind: activeReleaseId ? "update" : "first", install_result: failure }, begun)) {
        reported.add(failure);
      }
    }
  });
}

function observeConnection(): () => void {
  let lost = navigator.onLine ? null : Date.now();
  const offline = () => (lost ??= Date.now());
  const forget = whenConsentChanges(() => (lost = navigator.onLine ? null : Date.now()));
  const online = () => {
    if (lost !== null) track("connection_restored", { offline_time: offlineBucket(Date.now() - lost) });
    lost = null;
  };
  window.addEventListener("offline", offline);
  window.addEventListener("online", online);
  return () => {
    forget();
    window.removeEventListener("offline", offline);
    window.removeEventListener("online", online);
  };
}

function observeInstall(): () => void {
  const installed = () => track("pwa_install", {});
  window.addEventListener("appinstalled", installed);
  return () => window.removeEventListener("appinstalled", installed);
}

/** Only after a start that the visitor had already agreed to: the start itself lies before a new answer. */
function reportStartup(): void {
  if (get(consent) !== "granted") return;
  const startup_time = waitBucket(performance.now());
  track("app_ready", { startup_time, network: navigator.onLine ? "online" : "offline" });
}

/**
 * Whether the library is there, once per start of the app and per consent: when it has been looked at, or when
 * the visitor agrees later than that. It says nothing about when it was installed.
 */
function observeLibraryStatus(): () => void {
  let waited = false;
  let reported = false;
  const report = () => {
    if (get(consent) !== "granted") reported = false; // a later consent has another identifier
    else if (waited && !reported) {
      const { readyOffline, state, storageEstimate } = get(v2InstallState);
      const unseen = state === "not_installed" && !storageEstimate;
      reported = track("library_status", { library: readyOffline ? "ready" : unseen ? "unknown" : "not_ready" });
    }
  };
  const timer = setTimeout(() => {
    waited = true;
    report();
  }, 3_000);
  const changed = whenConsentChanges(report);
  return () => {
    clearTimeout(timer);
    changed();
  };
}

/** True if this build has analytics here. */
export function observeApp(): { available: boolean; stop: () => void } {
  if (!startAnalytics()) return { available: false, stop: () => {} };
  const stop = [observeRadio(), observeLibrary(), observeConnection(), observeInstall(), observeLibraryStatus()];
  reportStartup();
  return { available: true, stop: () => stop.forEach((run) => run()) };
}

/** Which pages are read is not reported and not kept. `reading.ts` says what counts. */
export function observeReading(mode: EventParams<"mushaf_reading">["reading_mode"]) {
  // It often ends because another page opens, which is then already the current one.
  const meter = new ReadingMeter((reading) => track("mushaf_reading", reading, { route: "/verses/mushaf/" }), mode);
  const now = () => performance.now();
  const active = () => document.hidden || meter.touch(now());
  const visibility = () => (document.hidden ? meter.end(now()) : meter.touch(now()));
  const forget = whenConsentChanges(() => meter.forget(now()));
  const timer = setInterval(() => meter.tick(now()), 30_000);
  const inputs = ["pointerdown", "keydown", "wheel"] as const;
  active();
  for (const name of inputs) document.addEventListener(name, active, { passive: true, capture: true });
  document.addEventListener("visibilitychange", visibility);
  return {
    turned: () => meter.turn(now()),
    changeMode: (next: typeof mode) => meter.changeMode(next, now()),
    stop() {
      meter.end(now());
      forget();
      clearInterval(timer);
      for (const name of inputs) document.removeEventListener(name, active, { capture: true });
      document.removeEventListener("visibilitychange", visibility);
    },
  };
}
