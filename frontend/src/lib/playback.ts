import { AudioController } from "./audio";
import { writable } from "svelte/store";
export type Track = { url: string; title: string; key: string };
export const playback = writable({
  key: "",
  title: "",
  playing: false,
  error: "",
  volume: 0.8,
});
let element: HTMLAudioElement | undefined;
let controller: AudioController | undefined;
let queue: Track[] = [];
let index = 0;
let previousVolume = 0.8;
function sync() {
  playback.update((s) => ({
    ...s,
    playing: !!element && !element.paused && !element.ended,
    volume: element?.volume ?? 0.8,
  }));
}
function fail() {
  playback.update((s) => ({ ...s, playing: false, error: "تعذر تشغيل الصوت" }));
}
async function start() {
  const track = queue[index];
  if (!element || !track) return;
  element.loop = track.key === "tone";
  element.src = track.url;
  playback.update((s) => ({
    ...s,
    key: track.key,
    title: track.title,
    error: "",
  }));
  try {
    await element.play();
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError")) fail();
  }
}
function next() {
  if (index + 1 < queue.length) {
    index++;
    void start();
  } else stop();
}
export function attach(el: HTMLAudioElement) {
  element = el;
  el.volume = 0.8;
  controller = new AudioController(el, sync);
  const events = { volumechange: sync, ended: next, error: fail };
  for (const [name, fn] of Object.entries(events))
    el.addEventListener(name, fn);
  return () => {
    controller?.dispose();
    controller = undefined;
    el.pause();
    for (const [name, fn] of Object.entries(events))
      el.removeEventListener(name, fn);
    element = undefined;
  };
}
export function play(tracks: Track[]) {
  if (!tracks.length) return;
  if (tracks.length === 1 && tracks[0].key === queue[index]?.key) {
    void toggle();
    return;
  }
  queue = tracks;
  index = 0;
  void start();
}
export async function toggle() {
  if (!element) return;
  if (!queue.length) {
    play([{ key: "tone", title: "نغمة تجريبية", url: "/tone.wav" }]);
    return;
  }
  try {
    await controller?.toggle();
  } catch {
    fail();
  }
}
export function volume(value: number) {
  if (element) element.volume = value;
}
export function mute() {
  if (!element) return;
  if (element.volume > 0) {
    previousVolume = element.volume;
    volume(0);
  } else volume(previousVolume);
}
export function stop() {
  if (!element) return;
  queue = [];
  index = 0;
  element.pause();
  element.removeAttribute("src");
  element.load();
  playback.update((s) => ({
    ...s,
    key: "",
    title: "",
    playing: false,
    error: "",
  }));
}
