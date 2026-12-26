import { describe, expect, it } from "vitest";
import {
  cameraForRectAtFullZoom, centerOnPoint, clampZoom, fitRectInViewport, interpolateCamera, panCameraByScreen, rectVisibleOnScreen,
  screenToWorld, viewportWorldRect, wheelZoomFactor, worldToScreen, zoomAtScreen,
} from "../../../src/features/terminal/space/spaceCamera";
import type { SpaceCamera } from "../../../src/features/terminal/space/spaceTypes";

const viewport = { width: 1000, height: 800 };

describe("space camera", () => {
  it("clamps zoom to the approved range", () => {
    expect(clampZoom(0)).toBe(0.04);
    expect(clampZoom(9)).toBe(1.5);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("keeps the world point under the pointer fixed while zooming", () => {
    const camera: SpaceCamera = { x: 120, y: -40, z: 0.5 };
    const screen = { x: 300, y: 220 };
    const before = screenToWorld(camera, screen);
    const next = zoomAtScreen(camera, screen, 1.25);
    const after = screenToWorld(next, screen);
    expect(after.x).toBeCloseTo(before.x, 8);
    expect(after.y).toBeCloseTo(before.y, 8);
    expect(next.z).toBeCloseTo(1.25);
  });

  it("converts between world and screen with translation and scale", () => {
    const camera: SpaceCamera = { x: 50, y: 20, z: 2 };
    expect(worldToScreen(camera, { x: 100, y: 70 })).toEqual({ x: 100, y: 100 });
    expect(screenToWorld(camera, { x: 100, y: 100 })).toEqual({ x: 100, y: 70 });
  });

  it("pans by screen pixels divided by zoom", () => {
    expect(panCameraByScreen({ x: 0, y: 0, z: 0.5 }, 50, -20)).toEqual({ x: -100, y: 40, z: 0.5 });
  });

  it("zooms exponentially from wheel deltas and handles line/page modes", () => {
    expect(wheelZoomFactor(-100, 0, 800)).toBeCloseTo(Math.exp(0.135));
    expect(wheelZoomFactor(-3, 1, 800)).toBeCloseTo(Math.exp(3 * 32 * 0.00135));
    expect(wheelZoomFactor(-1, 2, 800)).toBeCloseTo(Math.exp(1 * 640 * 0.00135));
  });

  it("fits a rect inside the viewport with padding and a max zoom", () => {
    const camera = fitRectInViewport({ x: 100, y: 100, width: 400, height: 200 }, viewport, 50, 1);
    const left = (100 - camera.x) * camera.z;
    const right = (500 - camera.x) * camera.z;
    expect(left).toBeGreaterThanOrEqual(49.999);
    expect(right).toBeLessThanOrEqual(1000 - 49.999);
    expect(camera.z).toBeLessThanOrEqual(1);
    expect(camera.z).toBeGreaterThan(0);
  });

  it("keeps a wide full-zoom window clear of the left edge instead of centering offscreen", () => {
    const viewport = { width: 573, height: 636 };
    const wide = cameraForRectAtFullZoom({ x: 100, y: 50, width: 960, height: 600 }, viewport);
    expect(wide.x).toBe(88);
    expect(wide.z).toBe(1);
    expect((100 - wide.x) * wide.z).toBeGreaterThanOrEqual(12);
    const narrow = cameraForRectAtFullZoom({ x: 100, y: 50, width: 400, height: 300 }, viewport);
    expect(narrow.x).toBeCloseTo(100 + 200 - 573 / 2);
    expect(narrow.y).toBeCloseTo(50 + 150 - 636 / 2);
  });

  it("centers a point and computes the visible world rect", () => {
    const camera = centerOnPoint({ x: 300, y: 200 }, viewport, 1.5);
    expect(camera.x).toBeCloseTo(-100 / 3);
    expect(camera.y).toBeCloseTo(-200 / 3);
    expect(camera.z).toBe(1.5);
    const view = viewportWorldRect(camera, viewport);
    expect(view.width).toBeCloseTo(1000 / 1.5);
    expect(view.height).toBeCloseTo(800 / 1.5);
    expect(view.x).toBeCloseTo(camera.x);
    expect(view.y).toBeCloseTo(camera.y);
  });

  it("interpolates flights and eases at both ends", () => {
    const from = { x: 0, y: 0, z: 1 };
    const to = { x: 100, y: 50, z: 0.5 };
    expect(interpolateCamera(from, to, 0)).toEqual(from);
    expect(interpolateCamera(from, to, 1)).toEqual(to);
    expect(interpolateCamera(from, to, 0.5)).toEqual({ x: 50, y: 25, z: 0.75 });
  });

  it("checks whether a rect is on screen", () => {
    const camera: SpaceCamera = { x: 0, y: 0, z: 1 };
    expect(rectVisibleOnScreen({ x: 10, y: 10, width: 50, height: 50 }, camera, viewport)).toBe(true);
    expect(rectVisibleOnScreen({ x: 1200, y: 10, width: 50, height: 50 }, camera, viewport)).toBe(false);
  });
});
