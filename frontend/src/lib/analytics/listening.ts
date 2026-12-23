/**
 * How long a radio station was really heard. Time spent connecting, buffering or paused does not count.
 *
 * On Android `ListeningMeter.java` does the same inside the playback service, which outlives the WebView, and
 * this one stays unused. Both have to pass `tests/fixtures/listening.json`.
 */
import { waitBucket, type EventName, type EventParams } from "./events.ts";

/**
 * What was heard is reported after one minute, two more, four, eight and then every ten. The rest is lost if
 * the app is killed, and usually when the page is closed: Chromium drops what a page under a service worker
 * sends at that moment.
 */
const FIRST_INTERVAL_MS = 60_000;
const LONGEST_INTERVAL_MS = 10 * 60_000;
/** How often the owner of the meter calls `tick`. */
export const TICK_MS = 15_000;

export type ListeningPhase = "loading" | "playing" | "paused" | "error" | "ended";
export type ListeningError = EventParams<"radio_error">["error_type"];
export interface ListeningState {
  /** Null when nothing or something else than a radio station is selected. */
  station: number | null;
  phase: ListeningPhase;
  error?: ListeningError;
}
type End = EventParams<"radio_listen">["listen_end"];
type Emit = <N extends EventName>(name: N, params: EventParams<N>) => void;

export class ListeningMeter {
  private emit: Emit;
  private station: number | null = null;
  /**
   * `idle`: nothing is wanted from the station, so what follows is a new request. `untold`: requested before
   * consent was given, so neither the wait nor its outcome may be reported.
   */
  private status: "idle" | "requested" | "untold" | "started" | "paused" = "idle";
  private requestedAt = 0;
  private playing: { at: number; media: number | null } | null = null;
  private heardMs = 0;
  private hidden = false;
  private hiddenMs = 0;
  private interval = FIRST_INTERVAL_MS;

  constructor(emit: Emit) {
    this.emit = emit;
  }

  /** `media` is the position of the audio element, which stands still whenever no sound is played. */
  update(state: ListeningState, now: number, media: number | null = null): void {
    // The player lets go of its source before it says so, and the position is then 0.
    this.settle(now, media, state.station !== this.station || state.phase === "error");
    if (state.station !== this.station) {
      this.report(state.station === null ? "stopped" : "switched");
      this.station = state.station;
      this.status = "idle";
      this.playing = null;
      this.heardMs = this.hiddenMs = 0;
      this.interval = FIRST_INTERVAL_MS;
    }
    const station_id = this.station;
    if (station_id === null) return;
    const { phase } = state;
    if (this.status === "idle" && (phase === "loading" || phase === "playing")) {
      this.status = "requested";
      this.requestedAt = now;
      this.emit("radio_request", { station_id });
    }
    this.playing = phase === "playing" ? { at: now, media } : null;
    if (phase === "playing") {
      if (this.status === "requested") this.emit("radio_play", { station_id, wait_time: waitBucket(now - this.requestedAt) });
      if (this.status === "paused") this.emit("radio_resume", { station_id });
      this.status = "started";
    } else if (phase === "paused") {
      this.report("paused");
      // Whoever pauses before the first sound has given up. A later attempt waits anew.
      this.status = this.status === "started" || this.status === "paused" ? "paused" : "idle";
    } else if (phase !== "loading" && this.status !== "idle") {
      this.report(phase);
      if (phase === "error" && this.status !== "untold") this.emit("radio_error", { station_id, error_type: state.error ?? "source" });
      this.status = "idle";
    }
  }

  tick(now: number, media: number | null = null): void {
    this.settle(now, media);
    if (this.heardMs < this.interval) return;
    this.report("interval");
    this.interval = Math.min(2 * this.interval, LONGEST_INTERVAL_MS);
  }

  /** The app is no longer on the screen: another tab, another app, or the screen is off. */
  hide(now: number, media: number | null = null): void {
    this.settle(now, media);
    this.hidden = true;
  }

  show(now: number, media: number | null = null): void {
    this.settle(now, media);
    this.hidden = false;
  }

  /** The page or the service ends. */
  close(now: number, media: number | null = null): void {
    this.settle(now, media);
    this.report("page_closed");
  }

  /** Consent was just given or withdrawn: nothing from before may be reported. */
  forget(now: number, media: number | null = null): void {
    this.settle(now, media);
    this.heardMs = this.hiddenMs = 0;
    this.interval = FIRST_INTERVAL_MS;
    if (this.status === "requested") this.status = "untold";
  }

  private settle(now: number, media: number | null, released = false): void {
    if (!this.playing) return;
    const { at, media: from } = this.playing;
    let ms = Math.max(0, now - at);
    if (media !== null && from !== null) {
      // A computer that slept or a stalled stream moves the clock but not the audio. A smaller position
      // belongs to another source, and then at most the time since the last tick can be missing.
      ms = Math.min(ms, media > from || (media === from && !released) ? (media - from) * 1000 : 2 * TICK_MS);
    }
    this.heardMs += ms;
    if (this.hidden) this.hiddenMs += ms;
    this.playing = { at: now, media };
  }

  private report(listen_end: End): void {
    const listen_seconds = Math.min(3600, Math.floor(this.heardMs / 1000));
    if (this.station === null || listen_seconds < 1) return;
    const background_seconds = Math.min(listen_seconds, Math.floor(this.hiddenMs / 1000));
    this.heardMs -= listen_seconds * 1000;
    this.hiddenMs -= background_seconds * 1000;
    this.emit("radio_listen", { station_id: this.station, listen_seconds, background_seconds, listen_end });
  }
}
