import { describe, expect, it } from "vitest";
import {
  createMinimapProjection, minimapGroupBounds, minimapPoseBounds, minimapProjectPoint, minimapUnprojectPoint,
} from "../../../src/features/terminal/space/spaceMinimapMath";

describe("space minimap math", () => {
  it("takes bounds from valid poses only", () => {
    const poses = {
      a: { x: 0, y: 0, width: 10, height: 20 },
      b: { x: 5, y: -5, width: 10, height: 10 },
      bad: { x: Number.NaN, y: 0, width: 10, height: 10 },
    };
    expect(minimapPoseBounds(poses)).toEqual({ x: 0, y: -5, width: 15, height: 25 });
    expect(minimapPoseBounds(poses, ["b"])).toEqual({ x: 5, y: -5, width: 10, height: 10 });
    expect(minimapPoseBounds(poses, ["missing"])).toBeNull();
  });

  it("follows projected cards per group", () => {
    const groups = [
      { id: "g1", terminalIds: ["a"] },
      { id: "g2", terminalIds: ["b", "gone"] },
      { id: "empty", terminalIds: [] },
    ];
    const poses = {
      a: { x: 100, y: 20, width: 100, height: 50 },
      b: { x: 300, y: 80, width: 200, height: 60 },
    };
    expect(minimapGroupBounds(groups, poses)).toEqual({
      g1: { x: 100, y: 20, width: 100, height: 50 },
      g2: { x: 300, y: 80, width: 200, height: 60 },
    });
  });

  it("round-trips points through the minimap projection", () => {
    const projection = createMinimapProjection({ x: 100, y: 200, width: 400, height: 300 }, 168, 98, 6, 20);
    const point = { x: 250, y: 350 };
    expect(minimapUnprojectPoint(projection, minimapProjectPoint(projection, point))).toMatchObject({
      x: expect.closeTo(point.x, 8), y: expect.closeTo(point.y, 8),
    });
  });
});
