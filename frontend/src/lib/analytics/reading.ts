/**
 * Time in the Mushaf. A stretch lasts while the Mushaf is on the screen in one mode, and ends five minutes after
 * the last touch. Each stretch is judged by itself: a short look is not reading, and is not added to the next.
 */
import { turnsBucket, type EventParams } from "./events.ts";

type Reading = EventParams<"mushaf_reading">;
const IDLE_MS = 5 * 60_000;
const SHORTEST_S = 5;
const LONGEST_S = 14_400;

export class ReadingMeter {
  private emit: (reading: Reading) => void;
  private mode: Reading["reading_mode"];
  private since: number | null = null;
  private touched = 0;
  private turns = 0;

  constructor(emit: (reading: Reading) => void, mode: Reading["reading_mode"]) {
    this.emit = emit;
    this.mode = mode;
  }

  /** The Mushaf is on the screen, or was touched. */
  touch(now: number): void {
    this.tick(now);
    this.since ??= now;
    this.touched = now;
  }

  turn(now: number): void {
    this.touch(now);
    this.turns++;
  }

  /** Called now and then, to notice that nobody is reading any more. */
  tick(now: number): void {
    if (now - this.touched >= IDLE_MS) this.end(now);
  }

  /** Hidden, left or closed. */
  end(now: number): void {
    const until = Math.min(now, this.touched + IDLE_MS);
    const seconds = this.since === null ? 0 : Math.floor((until - this.since) / 1000);
    if (seconds >= SHORTEST_S) {
      this.emit({
        reading_seconds: Math.min(LONGEST_S, seconds),
        page_turns: turnsBucket(this.turns),
        reading_mode: this.mode,
      });
    }
    this.since = null;
    this.turns = 0;
  }

  changeMode(mode: Reading["reading_mode"], now: number): void {
    const reading = this.since !== null;
    this.end(now);
    this.mode = mode;
    if (reading) this.touch(now);
  }

  /** Consent was just given or withdrawn: what was read before is not reported. */
  forget(now: number): void {
    const reading = this.since !== null;
    this.since = null;
    this.turns = 0;
    if (reading) this.touch(now);
  }
}
