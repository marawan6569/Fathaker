import assert from "node:assert/strict";
import test from "node:test";
import { AudioController } from "../src/lib/audio.ts";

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
