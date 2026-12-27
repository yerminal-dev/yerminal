const WINDOW_MS = 60;
const STALE_MS = 90;
const MIN_SPAN_MS = 8;

/** Measures how fast a pointer was moving when it was let go, whatever rate its events arrive at. */
export class PointerVelocity {
  private samples: { x: number; y: number; t: number }[] = [];

  constructor(x: number, y: number, t: number) {
    this.add(x, y, t);
  }

  add(x: number, y: number, t: number): void {
    this.samples.push({ x, y, t });
    while (this.samples.length > 2 && t - this.samples[1].t >= WINDOW_MS) this.samples.shift();
  }

  /** Pixels per second at release; zero when the pointer rested before it was let go. */
  release(t: number): { vx: number; vy: number } {
    const last = this.samples[this.samples.length - 1];
    if (this.samples.length < 2 || t - last.t >= STALE_MS) return { vx: 0, vy: 0 };
    const recent = this.samples.findIndex((sample) => last.t - sample.t <= WINDOW_MS);
    const first = this.samples[Math.min(recent, this.samples.length - 2)];
    const span = Math.max(MIN_SPAN_MS, last.t - first.t) / 1000;
    return { vx: (last.x - first.x) / span, vy: (last.y - first.y) / span };
  }
}
