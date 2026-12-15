import assert from "node:assert/strict";
import test from "node:test";
import { AudioController } from "../src/lib/audio.ts";
import { AndroidAudioController, NATIVE_QUEUE_WINDOW } from "../src/lib/nativeAudio.ts";

class Media extends EventTarget {
  src = "";
  currentSrc = "";
  currentTime = 0;
  duration = 32;
  readyState = 0;
  paused = true;
  ended = false;
  error = null;
  volume = 1;
  pending = [];
  removeAttribute() {
    this.src = "";
  }
  load() {
    this.currentSrc = this.src;
    this.currentTime = 0;
    this.ended = false;
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
  play() {
    this.currentSrc = this.src;
    this.paused = false;
    return new Promise((resolve, reject) =>
      this.pending.push({ resolve, reject }),
    );
  }
  emit(type) {
    this.dispatchEvent(new Event(type));
  }
}
function setup(t) {
  const media = new Media(),
    history = [];
  let online = true;
  const engine = new AudioController(
    media,
    (s) => history.push(s),
    () => online,
    "https://example.test",
  );
  t.after(() => engine.dispose());
  return {
    engine,
    media,
    state: () => history.at(-1),
    network(value) {
      online = value;
      engine.connectivity();
    },
  };
}
const live = (key) => ({ key, title: key, mode: "live", url: "/" + key });

test("switching sources rejects delayed errors and play rejections", async (t) => {
  const { engine, media, state } = setup(t);
  engine.select([live("a")]);
  const old = new Event("error");
  engine.select([live("b")]);
  media.pending[0].reject(Error("replaced"));
  media.error = {};
  media.dispatchEvent(old);
  media.error = null;
  await Promise.resolve();
  assert.equal(state().key, "b");
  assert.equal(state().phase, "loading");
  media.readyState = 4;
  media.emit("playing");
  assert.equal(state().phase, "playing");
  media.readyState = 1;
  media.emit("waiting");
  assert.equal(state().phase, "buffering");
  media.readyState = 4;
  media.emit("playing");
  assert.equal(state().phase, "playing");
  engine.seek(12);
  assert.equal(media.currentTime, 0);
  assert.equal(state().duration, null);
  engine.pause();
  assert.equal(state().phase, "paused");
  engine.mute();
  assert.equal(media.volume, 0);
  engine.mute();
  assert.equal(media.volume, 0.8);
});
test("offline interruption, explicit retry, live ending and provider failure", async (t) => {
  const { engine, media, state, network } = setup(t);
  engine.select([live("a")]);
  network(false);
  assert.equal(state().availability, "offline");
  assert.equal(media.src, "");
  network(true);
  assert.equal(state().phase, "interrupted");
  engine.resume();
  media.error = {};
  media.emit("error");
  assert.equal(state().phase, "failed");
  media.error = null;
  engine.resume();
  media.ended = true;
  media.emit("ended");
  assert.equal(state().phase, "interrupted");
  engine.stop();
  assert.equal(state().phase, "idle");
});
test("finite queue stops visibly at a missing association", (t) => {
  const { engine, media, state } = setup(t);
  const track = { ...live("verse-a"), mode: "recording" };
  engine.select([
    track,
    { key: "verse-b", title: "second", mode: "recording" },
  ]);
  media.currentTime = 2;
  media.emit("durationchange");
  assert.equal(state().duration, 32);
  engine.seek(99);
  assert.equal(media.currentTime, 32);
  media.ended = true;
  media.emit("ended");
  assert.equal(state().key, "verse-b");
  assert.equal(state().availability, "missing");
  assert.equal(media.src, "");
  engine.select([track]);
  media.ended = true;
  media.emit("ended");
  assert.equal(state().phase, "ended");
});

function setupNative(t, { windowSize = NATIVE_QUEUE_WINDOW, refillThreshold = 10 } = {}) {
  const calls = [];
  const history = [];
  let online = true;
  let listener;
  let deferred = null;
  const plugin = {
    command(options) {
      calls.push(options);
      if (deferred) {
        return new Promise((resolve, reject) => deferred.push({ options, resolve, reject }));
      }
      if (options.action === "select") {
        const first = options.tracks[0];
        return Promise.resolve({ key: first.key, title: first.title, mode: first.mode, phase: "playing" });
      }
      if (options.action === "append") {
        const current = history.at(-1);
        return Promise.resolve(current?.key ? { key: current.key, title: current.title, mode: current.mode, phase: "playing" } : {});
      }
      if (options.action === "stop" || options.action === "snapshot") return Promise.resolve({});
      if (options.action === "pause") return Promise.resolve({ ...history.at(-1), phase: "paused" });
      if (options.action === "play") return Promise.resolve({ ...history.at(-1), phase: "playing" });
      return Promise.resolve({});
    },
    addListener(_event, handler) {
      listener = handler;
      return { remove: async () => {} };
    },
  };
  const controller = new AndroidAudioController(
    plugin,
    (s) => history.push(s),
    () => online,
    windowSize,
    refillThreshold,
  );
  t.after(() => controller.dispose());
  return {
    controller,
    calls,
    history,
    state: () => history.at(-1),
    emit: (data) => listener(data),
    setOnline: (value) => { online = value; },
    defer: (queue) => { deferred = queue; },
  };
}

test("native controller eagerly hands off full-Quran verse queues in bounded chunks for autonomous Media3 playback", async (t) => {
  const { controller, calls, state } = setupNative(t, { windowSize: 512, refillThreshold: 64 });
  await Promise.resolve();
  const fullQuran = Array.from({ length: 6236 }, (_, i) => ({
    key: "verse-" + (i + 1),
    title: "آية " + (i + 1),
    mode: "recording",
    url: "https://cdn.alquran.cloud/media/audio/ayah/ar.alafasy/" + (i + 1),
  }));
  controller.select(fullQuran);
  // Drain microtask chain as bounded chunks are eagerly handed off to native Media3.
  for (let i = 0; i < 30; i++) await Promise.resolve();
  const selectCall = calls.find((c) => c.action === "select");
  assert.ok(selectCall);
  assert.equal(selectCall.tracks.length, 512);
  assert.equal(selectCall.tracks[0].key, "verse-1");
  assert.equal(selectCall.tracks[511].key, "verse-512");
  assert.equal(state().key, "verse-1");
  assert.equal(state().phase, "playing");

  const appends = calls.filter((c) => c.action === "append");
  const totalHandedOff =
    selectCall.tracks.length + appends.reduce((acc, c) => acc + c.tracks.length, 0);
  assert.equal(totalHandedOff, 6236);
  assert.equal(appends[appends.length - 1].tracks.at(-1).key, "verse-6236");

  // Verify seek, next, and previous native commands forward cleanly.
  controller.seek(12.5);
  controller.next();
  controller.previous();
  await Promise.resolve();
  assert.ok(calls.some((c) => c.action === "seek" && c.value === 12.5));
  assert.ok(calls.some((c) => c.action === "next"));
  assert.ok(calls.some((c) => c.action === "previous"));
});

test("native controller ignores superseded rapid ayah selections", async (t) => {
  const { controller, state, defer } = setupNative(t);
  await Promise.resolve();
  const pending = [];
  defer(pending);
  const track = (n) => ({
    key: "verse-" + n,
    title: "آية " + n,
    mode: "recording",
    url: "https://cdn.alquran.cloud/media/audio/ayah/ar.alafasy/" + n,
  });
  controller.select([track(1), track(2), track(3)]);
  controller.select([track(2), track(3)]);
  controller.select([track(3)]);
  assert.equal(pending.length, 3);
  // Resolve the latest call first, then the stale calls out of order.
  pending[2].resolve({ key: "verse-3", title: "آية 3", mode: "recording", phase: "playing" });
  await Promise.resolve();
  assert.equal(state().key, "verse-3");
  pending[0].resolve({ key: "verse-1", title: "آية 1", mode: "recording", phase: "playing" });
  pending[1].resolve({ key: "verse-2", title: "آية 2", mode: "recording", phase: "playing" });
  await Promise.resolve();
  assert.equal(state().key, "verse-3");
});

test("native controller handles offline ayah selection without native select and retries on reconnect", async (t) => {
  const { controller, calls, state, setOnline } = setupNative(t);
  await Promise.resolve();
  setOnline(false);
  const verses = [
    { key: "verse-1", title: "الفَاتِحَة · آية ١", mode: "recording", url: "https://cdn.alquran.cloud/media/audio/ayah/ar.alafasy/1" },
    { key: "verse-2", title: "الفَاتِحَة · آية ٢", mode: "recording", url: "https://cdn.alquran.cloud/media/audio/ayah/ar.alafasy/2" },
  ];
  controller.select(verses);
  await Promise.resolve();
  assert.equal(calls.filter((c) => c.action === "select").length, 0);
  assert.equal(state().key, "verse-1");
  assert.equal(state().phase, "interrupted");
  assert.equal(state().availability, "offline");

  // Reconnecting and tapping toggle/retry starts playback cleanly.
  setOnline(true);
  controller.toggle();
  await Promise.resolve();
  const selectCalls = calls.filter((c) => c.action === "select");
  assert.equal(selectCalls.length, 1);
  assert.equal(selectCalls[0].tracks.length, 2);
  assert.equal(state().key, "verse-1");
  assert.equal(state().phase, "playing");
});
