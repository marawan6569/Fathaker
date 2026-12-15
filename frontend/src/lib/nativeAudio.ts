import { idle, type PlayerState, type Track } from "./audio.ts";
import type { NativeAudioPlugin } from "./platform.ts";

export const NATIVE_QUEUE_WINDOW = 512;
export const NATIVE_QUEUE_REFILL = 64;

export class AndroidAudioController {
  private plugin: NativeAudioPlugin;
  private publish: (state: PlayerState) => void;
  private online: () => boolean;
  private windowSize: number;
  private refillThreshold: number;
  private state = { ...idle };
  private previousVolume = .8;
  private selected: Track[] = [];
  private queue: Track[] = [];
  private queueIndex = new Map<string, number>();
  private queuedCount = 0;
  private appending = false;
  private generation = 0;
  private closed = false;
  private listener: Promise<{remove(): Promise<void>}>;
  private missing = false;
  private detached = false;
  constructor(
    plugin: NativeAudioPlugin,
    publish: (state: PlayerState) => void,
    online: () => boolean = () => typeof navigator === "undefined" || navigator.onLine,
    windowSize = NATIVE_QUEUE_WINDOW,
    refillThreshold = NATIVE_QUEUE_REFILL,
  ) {
    this.plugin = plugin;
    this.publish = publish;
    this.online = online;
    this.windowSize = windowSize;
    this.refillThreshold = refillThreshold;
    this.listener = Promise.resolve(plugin.addListener("state", state => this.receive(state)));
    void this.command("snapshot");
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.foreground);
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.connectivity);
      window.addEventListener("offline", this.connectivity);
    }
  }
  private foreground = () => {
    if (typeof document !== "undefined" && !document.hidden && !this.detached && !this.missing) {
      void this.command("snapshot");
    }
  };
  private receive(data: Partial<PlayerState>) {
    if (this.closed || this.missing || this.detached) return;
    if (!data.key) { this.state = { ...idle }; }
    else {
      const phase = data.phase ?? "paused";
      const offline = data.mode !== "sample" && !this.online();
      this.state = { ...idle, ...data, phase, playing: phase === "playing",
        availability: offline ? "offline" : "available",
        error: offline ? "يتطلب هذا الصوت اتصالاً بالإنترنت" : phase === "failed" ? "تعذر تشغيل المصدر المحدد" : "" };
    }
    this.publish(this.state);
    this.maybeRefill(data.key);
  }
  private maybeRefill(key?: string) {
    if (this.appending || !key || this.queuedCount <= 0 || this.queuedCount >= this.queue.length) return;
    const index = this.queueIndex.get(key);
    if (index === undefined || this.queuedCount - index > this.refillThreshold) return;
    const next = this.queue.slice(this.queuedCount, this.queuedCount + this.windowSize);
    if (!next.length) return;
    const gen = this.generation;
    const targetCount = this.queuedCount + next.length;
    this.appending = true;
    void this.plugin.command({ action: "append", tracks: next }).then(
      state => {
        if (this.closed || gen !== this.generation) return;
        this.queuedCount = targetCount;
        this.appending = false;
        this.receive(state);
      },
      () => {
        if (gen === this.generation) this.appending = false;
      },
    );
  }
  private async command(action: string, options: object = {}, gen = this.generation) {
    try {
      const state = await this.plugin.command({action, ...options});
      if (gen === this.generation) this.receive(state);
    } catch {
      if (!this.closed && gen === this.generation) {
        this.state = { ...this.state, phase:"failed", playing:false, error:"تعذر الاتصال بمشغل الصوت" };
        this.publish(this.state);
      }
    }
  }
  private connectivity = () => {
    if (this.detached) {
      if (this.online() && this.state.availability === "offline") {
        this.state = { ...this.state, availability: "available", error: "" };
        this.publish(this.state);
      } else if (!this.online() && this.state.key) {
        this.state = { ...this.state, availability: "offline", error: "يتطلب هذا الصوت اتصالاً بالإنترنت" };
        this.publish(this.state);
      }
      return;
    }
    if (!this.missing) void this.command("snapshot");
  };
  select(tracks: Track[]) {
    if (!tracks.length) return;
    if (tracks.length === 1 && tracks[0].key === this.state.key && !this.missing && !this.detached) { this.toggle(); return; }
    const gen = ++this.generation;
    this.selected = tracks;
    this.queue = [];
    this.queueIndex.clear();
    this.queuedCount = 0;
    this.appending = false;
    const first = tracks[0];
    this.missing = !first.url;
    if (this.missing) {
      this.detached = false;
      void this.command("stop", {}, gen);
      this.state = { ...idle, ...first, phase:"failed", availability:"missing", error:"لا يوجد مصدر صوتي لهذا التسجيل" };
      this.publish(this.state);
      return;
    }
    if (first.mode !== "sample" && !this.online()) {
      this.detached = true;
      void this.command("stop", {}, gen);
      this.state = { ...idle, ...first, phase:"interrupted", availability:"offline", error:"يتطلب هذا الصوت اتصالاً بالإنترنت" };
      this.publish(this.state);
      return;
    }
    this.detached = false;
    const gap = tracks.findIndex(t => !t.url);
    this.queue = gap < 0 ? tracks : tracks.slice(0, gap);
    for (let i = 0; i < this.queue.length; i++) this.queueIndex.set(this.queue[i].key, i);
    const initial = this.queue.slice(0, this.windowSize);
    this.queuedCount = initial.length;
    void this.command("select", {tracks: initial}, gen).then(() => {
      // Eagerly hand off any remaining tracks immediately so Media3 owns the full queue
      // independently even if the WebView is suspended or destroyed in the background.
      if (!this.closed && gen === this.generation && this.queuedCount < this.queue.length) {
        this.drainQueueToNative(gen);
      }
    });
  }
  private drainQueueToNative(gen: number) {
    if (this.appending || this.closed || gen !== this.generation || this.queuedCount >= this.queue.length) return;
    const next = this.queue.slice(this.queuedCount, this.queuedCount + this.windowSize);
    if (!next.length) return;
    const targetCount = this.queuedCount + next.length;
    this.appending = true;
    void this.plugin.command({ action: "append", tracks: next }).then(
      state => {
        if (this.closed || gen !== this.generation) return;
        this.queuedCount = targetCount;
        this.appending = false;
        this.receive(state);
        if (this.queuedCount < this.queue.length) this.drainQueueToNative(gen);
      },
      () => {
        if (gen === this.generation) this.appending = false;
      },
    );
  }
  seek(value: number) {
    if (Number.isFinite(value)) void this.command("seek", { value: Math.max(0, value) });
  }
  next() {
    void this.command("next");
  }
  previous() {
    void this.command("previous");
  }
  toggle() {
    if (this.missing) return;
    if ((this.detached || (this.state.phase === "failed" && !this.state.key)) && this.selected.length) this.select(this.selected);
    else void this.command(["playing","loading","buffering"].includes(this.state.phase) ? "pause" : "play");
  }
  stop() {
    const gen = ++this.generation;
    this.missing = false;
    this.detached = false;
    this.selected = [];
    this.queue = [];
    this.queueIndex.clear();
    this.queuedCount = 0;
    this.appending = false;
    void this.command("stop", {}, gen);
  }
  volume(value: number) { void this.command("volume",{value:Math.max(0,Math.min(1,value))}); }
  mute() {
    if (this.state.volume) { this.previousVolume = this.state.volume; this.volume(0); }
    else this.volume(this.previousVolume);
  }
  dispose() {
    this.closed = true;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange",this.foreground);
    if (typeof window !== "undefined") {
      window.removeEventListener("online",this.connectivity);
      window.removeEventListener("offline",this.connectivity);
    }
    void this.listener.then(handle => handle.remove());
  }
}
