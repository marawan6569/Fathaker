export interface Transport {
  readonly paused: boolean;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}
export class AudioController {
  private events = ["play", "pause", "ended", "error"];
  private sync = () => this.changed(!this.transport.paused);
  constructor(
    private transport: Transport,
    private changed: (playing: boolean) => void,
  ) {
    for (const event of this.events)
      transport.addEventListener(event, this.sync);
    this.sync();
  }
  async toggle() {
    if (this.transport.paused) await this.transport.play();
    else this.transport.pause();
  }
  dispose() {
    for (const event of this.events)
      this.transport.removeEventListener(event, this.sync);
  }
}
