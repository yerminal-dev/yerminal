import { describe, expect, it } from "vitest";
import { farLineCount, farTierFor, LIVE_HYSTERESIS, LIVE_PROGRESS, MAX_FULL_DETAIL, midLineCount, pickLiveSet, pickSpaceDetail } from "../../../src/features/terminal/space/spaceDetail";
import type { SpaceRect } from "../../../src/features/terminal/space/spaceTypes";

const viewport = { width: 1200, height: 800 };

function windows(count: number, offset = 0): Array<{ id: string; rect: SpaceRect }> {
  return Array.from({ length: count }, (_, index) => ({
    id: `w${index + offset}`,
    rect: { x: (index % 4) * 300, y: Math.floor(index / 4) * 250, width: 220, height: 180 },
  }));
}

describe("space detail LOD", () => {
  it("picks at most the nearest eight full-detail windows", () => {
    const result = pickSpaceDetail(windows(12), { x: 0, y: 0, z: 1 }, viewport);
    expect(result.nearIds).toHaveLength(MAX_FULL_DETAIL);
    expect(result.nearIds).toHaveLength(8);
    expect(result.nearIds[0]).toBe("w6");
    expect(result.levels.w6).toBe("near");
    expect(result.levels.w0).toBe("mid");
    expect(result.levels.w11).toBe("near");
  });

  it("uses hysteresis around 0.70 and 0.42", () => {
    const list = windows(2);
    const previous = new Map([["w0", "near" as const], ["w1", "near" as const]]);
    const held = pickSpaceDetail(list, { x: 0, y: 0, z: 0.69 }, viewport, previous);
    expect(held.levels.w0).toBe("near");
    const left = pickSpaceDetail(list, { x: 0, y: 0, z: 0.68 }, viewport, previous);
    expect(left.levels.w0).toBe("mid");
    const becameNear = pickSpaceDetail(list, { x: 0, y: 0, z: 0.70 }, viewport);
    expect(becameNear.levels.w0).toBe("mid");
    const crossed = pickSpaceDetail(list, { x: 0, y: 0, z: 0.72 }, viewport);
    expect(crossed.levels.w0).toBe("near");
    const previousMid = new Map([["w0", "mid" as const]]);
    expect(pickSpaceDetail(list, { x: 0, y: 0, z: 0.42 }, viewport, previousMid).levels.w0).toBe("mid");
    expect(pickSpaceDetail(list, { x: 0, y: 0, z: 0.40 }, viewport, previousMid).levels.w0).toBe("far");
  });

  it("computes mid line count and far tiers", () => {
    expect(midLineCount(300)).toBeGreaterThan(1);
    expect(midLineCount(307)).toBe(16);
    expect(midLineCount(600)).toBe(32);
    expect(midLineCount(10)).toBe(1);
    expect(farTierFor(400, 170)).toBe(7);
    expect(farTierFor(300, 120)).toBe(6);
    expect(farTierFor(160, 75)).toBe(5);
    expect(farTierFor(100, 62)).toBe(2);
    expect(farTierFor(77, 48)).toBe(2);
    expect(farTierFor(62, 39)).toBe(1);
    expect(farTierFor(45, 30)).toBe(1);
    expect(farTierFor(40, 30)).toBe(0);
    expect(farTierFor(100, 36)).toBe(1);
    expect(farTierFor(10, 10)).toBe(0);
    expect(farLineCount(7)).toBe(8);
    expect(farLineCount(5)).toBe(3);
    expect(farLineCount(4)).toBe(0);
  });

  it("does not near-select an offscreen window even at high zoom", () => {
    const result = pickSpaceDetail([{ id: "far", rect: { x: 5000, y: 5000, width: 500, height: 300 } }], { x: 0, y: 0, z: 1 }, viewport);
    expect(result.nearIds).toEqual([]);
    expect(result.levels.far).toBe("mid");
  });
});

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
