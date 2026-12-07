import { idle, type PlayerState, type Track } from "./audio";
import type { NativeAudioPlugin } from "./platform";

export class AndroidAudioController {
  private state = { ...idle };
  private previousVolume = .8;
  private selected: Track[] = [];
  private closed = false;
  private listener: Promise<{remove(): Promise<void>}>;
  private missing = false;
  constructor(private plugin: NativeAudioPlugin, private publish: (state: PlayerState) => void) {
    this.listener = Promise.resolve(plugin.addListener("state", state => this.receive(state)));
    void this.command("snapshot");
    document.addEventListener("visibilitychange", this.foreground);
    window.addEventListener("online", this.connectivity);
    window.addEventListener("offline", this.connectivity);
  }
  private foreground = () => { if (!document.hidden) void this.command("snapshot"); };
  private receive(data: Partial<PlayerState>) {
    if (this.closed || this.missing) return;
    if (!data.key) { this.state = { ...idle }; }
    else {
      const phase = data.phase ?? "paused";
      const offline = data.mode !== "sample" && !navigator.onLine;
      this.state = { ...idle, ...data, phase, playing: phase === "playing",
        availability: offline ? "offline" : "available",
        error: offline ? "يتطلب هذا الصوت اتصالاً بالإنترنت" : phase === "failed" ? "تعذر تشغيل المصدر المحدد" : "" };
    }
    this.publish(this.state);
  }
  private async command(action: string, options: object = {}) {
    try { this.receive(await this.plugin.command({action, ...options})); }
    catch {
      if (!this.closed) {
        this.state = { ...this.state, phase:"failed", playing:false, error:"تعذر الاتصال بمشغل الصوت" };
        this.publish(this.state);
      }
    }
  }
  private connectivity = () => { void this.command("snapshot"); };
  select(tracks: Track[]) {
    if (!tracks.length) return;
    if (tracks.length === 1 && tracks[0].key === this.state.key && !this.missing) { this.toggle(); return; }
    this.selected = tracks;
    const first = tracks[0];
    this.missing = !first.url;
    if (this.missing) {
      void this.command("stop");
      this.state = { ...idle, ...first, phase:"failed", availability:"missing", error:"لا يوجد مصدر صوتي لهذا التسجيل" };
      this.publish(this.state);
      return;
    }
    const gap = tracks.findIndex(t => !t.url);
    void this.command("select", {tracks: gap < 0 ? tracks : tracks.slice(0, gap)});
  }
  toggle() {
    if (this.missing) return;
    if (this.state.phase === "failed" && !this.state.key && this.selected.length) this.select(this.selected);
    else void this.command(["playing","loading","buffering"].includes(this.state.phase) ? "pause" : "play");
  }
  stop() { this.missing = false; this.selected = []; void this.command("stop"); }
  volume(value: number) { void this.command("volume",{value:Math.max(0,Math.min(1,value))}); }
  mute() {
    if (this.state.volume) { this.previousVolume = this.state.volume; this.volume(0); }
    else this.volume(this.previousVolume);
  }
  dispose() {
    this.closed = true;
    document.removeEventListener("visibilitychange",this.foreground);
    window.removeEventListener("online",this.connectivity);
    window.removeEventListener("offline",this.connectivity);
    void this.listener.then(handle => handle.remove());
  }
}
