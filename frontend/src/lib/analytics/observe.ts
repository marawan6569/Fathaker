/** Events that belong to the app as a whole. Components report their own with `track`. */
import { get } from "svelte/store";
import { android } from "../platform";
import { mediaTime, playback } from "../playback";
import type { PlayerState } from "../audio";
import { v2InstallState } from "../v2/runtime";
import type { InstallerSnapshot } from "../v2/installer";
import { offlineBucket, turnsBucket, waitBucket, type EventParams } from "./events.ts";
import { ListeningMeter, TICK_MS, type ListeningState } from "./listening.ts";
import { consent, startAnalytics, track, whenGranted } from ".";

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
    whenGranted(() => meter.forget(now(), mediaTime())),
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
  const reported = new Set<string>();
  return v2InstallState.subscribe(({ state, activeReleaseId }) => {
    const failure = FAILURES[state];
    if (state === "downloading_packs" && !running) {
      running = true;
      kind = activeReleaseId ? "update" : "first";
      track("library_install", { install_kind: kind, install_result: "started" });
    } else if (state === "atomically_activated" && running) {
      running = false;
      track("library_install", { install_kind: kind, install_result: "completed" });
    } else if (state === "paused" || state === "ready_offline") {
      running = false;
    } else if (failure && (running || (failure !== "network" && !reported.has(failure)))) {
      // Without a download, "interrupted" only means that there is no connection.
      running = false;
      reported.add(failure);
      track("library_install", { install_kind: activeReleaseId ? "update" : "first", install_result: failure });
    }
  });
}

function observeConnection(): () => void {
  let lost = navigator.onLine ? null : Date.now();
  const offline = () => (lost ??= Date.now());
  const forget = whenGranted(() => (lost = navigator.onLine ? null : Date.now()));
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
 * Whether the library is there, once per start of the app: when it has been looked at, or when the visitor
 * agrees later than that. It says nothing about when it was installed, and is not repeated.
 */
function observeLibraryStatus(): () => void {
  let known = false;
  let reported = false;
  const report = () => {
    if (!known || reported || get(consent) !== "granted") return;
    reported = true;
    track("library_status", { library: get(v2InstallState).readyOffline ? "ready" : "not_ready" });
  };
  const timer = setTimeout(() => {
    known = true;
    report();
  }, 3_000);
  const agreed = whenGranted(report);
  return () => {
    clearTimeout(timer);
    agreed();
  };
}

/** Where the app runs: the same page can be a tab, an installed web app or the Android app. */
export function appMode(): EventParams<"page_view">["app_mode"] {
  if (android()) return "android";
  const ios = (navigator as { standalone?: boolean }).standalone === true;
  return ios || matchMedia("(display-mode: standalone)").matches ? "installed" : "browser";
}

/** True if this build has analytics here. */
export function observeApp(): { available: boolean; stop: () => void } {
  if (!startAnalytics()) return { available: false, stop: () => {} };
  const stop = [observeRadio(), observeLibrary(), observeConnection(), observeInstall(), observeLibraryStatus()];
  reportStartup();
  return { available: true, stop: () => stop.forEach((run) => run()) };
}

const IDLE_MS = 5 * 60_000;

/**
 * Time in the Mushaf while it is on the screen, without the time after five minutes in which nobody touched
 * it. Which pages were read is not reported and not kept.
 */
export function observeReading(mode: () => "printed" | "flexible") {
  let since: number | null = null;
  let touched = 0;
  let ms = 0;
  let turns = 0;
  const settle = () => {
    const now = performance.now();
    if (since !== null) ms += Math.max(0, Math.min(now, touched + IDLE_MS) - since);
    since = document.hidden ? null : now;
  };
  const active = () => {
    settle();
    touched = performance.now();
  };
  const report = () => {
    settle();
    const reading_seconds = Math.min(3600, Math.floor(ms / 1000));
    if (reading_seconds >= 5) {
      track("mushaf_reading", { reading_seconds, page_turns: turnsBucket(turns), reading_mode: mode() });
      ms = turns = 0;
    }
  };
  const visibility = () => (document.hidden ? report() : active());
  const forget = whenGranted(() => {
    settle();
    ms = turns = 0;
  });
  const inputs = ["pointerdown", "keydown", "wheel"] as const;
  active();
  for (const name of inputs) document.addEventListener(name, active, { passive: true, capture: true });
  document.addEventListener("visibilitychange", visibility);
  return {
    turned: () => void turns++,
    stop() {
      report();
      forget();
      for (const name of inputs) document.removeEventListener(name, active, { capture: true });
      document.removeEventListener("visibilitychange", visibility);
    },
  };
}
