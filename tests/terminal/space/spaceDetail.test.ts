import { describe, expect, it } from "vitest";
import { LIVE_HYSTERESIS, LIVE_PROGRESS, MAX_FULL_DETAIL, pickLiveSet } from "../../../src/features/terminal/space/spaceDetail";

const viewport = { width: 1200, height: 800 };

describe("space live set", () => {
  it("picks at most eight on-screen cards past the progress threshold nearest the centre", () => {
    const list = Array.from({ length: 12 }, (_, index) => ({
      id: `w${index}`,
      rect: { x: (index % 4) * 300, y: Math.floor(index / 4) * 250, width: 220, height: 180 },
      progress: 0.5,
    }));
    const live = pickLiveSet(list, { x: 0, y: 0, z: 1 }, viewport);
    expect(live).toHaveLength(MAX_FULL_DETAIL);
    expect(live[0]).toBe("w6");
    expect(live).toContain("w11");
    expect(live).not.toContain("w0");
  });

  it("applies progress hysteresis and skips off-screen cards", () => {
    const base = { rect: { x: 100, y: 100, width: 200, height: 150 }, progress: LIVE_PROGRESS };
    expect(pickLiveSet([{ id: "a", ...base }], { x: 0, y: 0, z: 1 }, viewport)).toEqual([]);
    expect(pickLiveSet([{ id: "a", ...base, progress: LIVE_PROGRESS + 0.001 }], { x: 0, y: 0, z: 1 }, viewport)).toEqual(["a"]);
    const held = { id: "a", ...base, progress: LIVE_PROGRESS - LIVE_HYSTERESIS / 2 };
    expect(pickLiveSet([held], { x: 0, y: 0, z: 1 }, viewport, new Set(["a"]))).toEqual(["a"]);
    expect(pickLiveSet([held], { x: 0, y: 0, z: 1 }, viewport)).toEqual([]);
    const offscreen = { id: "far", rect: { x: 5000, y: 5000, width: 200, height: 150 }, progress: 1 };
    expect(pickLiveSet([offscreen], { x: 0, y: 0, z: 1 }, viewport)).toEqual([]);
  });
});
