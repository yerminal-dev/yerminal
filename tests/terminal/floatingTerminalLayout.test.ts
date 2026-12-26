import { describe, expect, it } from "vitest";
import { edgeAtPoint, fitPadding, resizeRect } from "../../src/features/terminal/space/spaceInteraction";

const box = { left: 0, top: 0, width: 1000, height: 800 };

describe("space window interaction geometry", () => {
  it("detects a dock edge only inside the edge snap distance", () => {
    expect(edgeAtPoint(500, 10, box)).toBe("top");
    expect(edgeAtPoint(5, 400, box)).toBe("left");
    expect(edgeAtPoint(995, 400, box)).toBe("right");
    expect(edgeAtPoint(500, 795, box)).toBe("bottom");
    expect(edgeAtPoint(500, 400, box)).toBeNull();
    expect(edgeAtPoint(500, 10, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });

  it("resizes from each named edge in world pixels with a pixel minimum", () => {
    const start = { x: 100, y: 100, width: 400, height: 300 };
    expect(resizeRect(start, "right", 80, 0)).toEqual({ x: 100, y: 100, width: 480, height: 300 });
    expect(resizeRect(start, "bottom", 0, -40)).toEqual({ x: 100, y: 100, width: 400, height: 260 });
    expect(resizeRect(start, "left", 50, 0)).toEqual({ x: 150, y: 100, width: 350, height: 300 });
    expect(resizeRect(start, "top", 0, 60)).toEqual({ x: 100, y: 160, width: 400, height: 240 });
    expect(resizeRect(start, "right", -1000, 0).width).toBe(240);
    expect(resizeRect(start, "bottom", 0, -1000).height).toBe(160);
    expect(resizeRect(start, "top-left", 50, 30)).toEqual({ x: 150, y: 130, width: 350, height: 270 });
  });

  it("clamps fit padding for small and large viewports", () => {
    expect(fitPadding(100, 100)).toBe(36);
    expect(fitPadding(3840, 2160)).toBe(90);
    expect(fitPadding(1000, 800)).toBe(40);
  });
});
