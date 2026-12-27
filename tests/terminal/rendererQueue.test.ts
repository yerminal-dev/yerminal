import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRendererQueue } from "../../src/features/terminal/rendererQueue";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("renderer queue", () => {
  it("starts one renderer at a time, drops withdrawn ones and waits while the view moves", () => {
    const started: string[] = [];
    const queue = createRendererQueue(100, 300);
    queue.add(() => started.push("a"));
    const leave = queue.add(() => started.push("b"));
    queue.add(() => started.push("c"));
    vi.advanceTimersByTime(100);
    expect(started).toEqual(["a"]);
    leave();
    queue.setPaused(true);
    vi.advanceTimersByTime(1000);
    expect(started).toEqual(["a"]);
    queue.setPaused(false);
    vi.advanceTimersByTime(299);
    expect(started).toEqual(["a"]);
    vi.advanceTimersByTime(1);
    expect(started).toEqual(["a", "c"]);
  });

  it("waits for a quiet moment while the user types or points", () => {
    const started: string[] = [];
    const queue = createRendererQueue(100, 300);
    queue.add(() => started.push("a"));
    for (let i = 0; i < 10; i += 1) {
      queue.noteInput();
      vi.advanceTimersByTime(90);
    }
    expect(started).toEqual([]);
    vi.advanceTimersByTime(400);
    expect(started).toEqual(["a"]);
  });
});
