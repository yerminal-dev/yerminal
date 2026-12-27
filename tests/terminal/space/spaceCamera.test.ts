import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  anchoredCameraAt, cameraAtZoom, cameraForRectAtFullZoom, centerOnPoint, clampZoom, fitRectInViewport, interpolateCamera,
  isZoomSettled, makeSpaceZoomAnchor, panCameraByScreen, rectVisibleOnScreen, screenToWorld, snapCameraTranslation,
  SPACE_FLIGHT_DURATION_MS, SPACE_FLIGHT_MS, SPACE_FLIGHT_SCALE, stepZoomToward, viewportWorldRect, wheelZoomFactor,
  worldToScreen, zoomAtScreen,
} from "../../../src/features/terminal/space/spaceCamera";
import { useSpaceCamera } from "../../../src/features/terminal/space/useSpaceCamera";
import type { SpaceCamera, SpaceRect } from "../../../src/features/terminal/space/spaceTypes";

const viewport = { width: 1000, height: 800 };

function cardRectAt(zoom: number): SpaceRect {
  const progress = Math.min(1, Math.max(0, Math.log(zoom / 0.36) / Math.log(0.74 / 0.36)));
  const eased = progress * progress * (3 - 2 * progress);
  const width = 960;
  const height = 296 + (540 - 296) * eased;
  const centerX = 500 + 200 * eased;
  const centerY = 400;
  return { x: centerX - width / 2, y: centerY - height / 2, width, height };
}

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
    const narrowViewport = { width: 573, height: 636 };
    const wide = cameraForRectAtFullZoom({ x: 100, y: 50, width: 960, height: 600 }, narrowViewport);
    expect(wide.x).toBe(88);
    expect(wide.z).toBe(1);
    expect((100 - wide.x) * wide.z).toBeGreaterThanOrEqual(12);
    const narrow = cameraForRectAtFullZoom({ x: 100, y: 50, width: 400, height: 300 }, narrowViewport);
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

  it("interpolates flights with smoothstep and zoom in log space", () => {
    const from = { x: 0, y: 0, z: 1 };
    const to = { x: 100, y: 50, z: 0.5 };
    expect(interpolateCamera(from, to, 0)).toEqual(from);
    expect(interpolateCamera(from, to, 1)).toEqual(to);
    const middle = interpolateCamera(from, to, 0.5);
    expect(middle.x).toBeCloseTo(50);
    expect(middle.y).toBeCloseTo(25);
    expect(middle.z).toBeCloseTo(Math.SQRT1_2, 12);
    expect(SPACE_FLIGHT_MS).toBe(480);
    expect(SPACE_FLIGHT_SCALE).toBe(1.75);
    expect(SPACE_FLIGHT_DURATION_MS).toBe(840);
  });

  it("smooths wheel zoom in log space and caps each frame at 5 * dt", () => {
    const dt = 0.01;
    const target = Math.exp(1);
    expect(stepZoomToward(1, target, dt)).toBeCloseTo(Math.exp(5 * dt), 12);
    const smallDt = 1 / 60;
    const smallStep = 0.001 * (1 - Math.exp(-14 * smallDt));
    expect(stepZoomToward(1, Math.exp(0.001), smallDt)).toBeCloseTo(Math.exp(smallStep), 12);
    expect(isZoomSettled(0.5001, 0.5)).toBe(true);
    expect(isZoomSettled(0.6, 0.5)).toBe(false);
  });

  it("keeps an anchored card spot under the pointer while cards grow", () => {
    const start: SpaceCamera = { x: 100, y: 220, z: 0.45 };
    const screen = { x: 350, y: 120 };
    const world = screenToWorld(start, screen);
    const anchor = makeSpaceZoomAnchor(cardRectAt(start.z), world, cardRectAt);
    const spotWorldAt = (zoom: number) => {
      const rect = cardRectAt(zoom);
      return { x: rect.x + anchor.fx * rect.width + anchor.ox, y: rect.y + anchor.fy * rect.height + anchor.oy };
    };
    let zoom = start.z;
    let camera = start;
    for (let frame = 0; frame < 2000 && !isZoomSettled(zoom, 0.74); frame += 1) {
      zoom = stepZoomToward(zoom, 0.74, 1 / 60);
      camera = anchoredCameraAt(screen, world, anchor, zoom);
      const onScreen = worldToScreen(camera, spotWorldAt(zoom));
      expect(Math.abs(onScreen.x - screen.x)).toBeLessThan(1);
      expect(Math.abs(onScreen.y - screen.y)).toBeLessThan(1);
    }
    const grown = cardRectAt(0.74);
    expect(grown.height).toBeGreaterThan(cardRectAt(start.z).height + 100);
    const settled = anchoredCameraAt(screen, world, anchor, 0.74);
    const onScreen = worldToScreen(settled, spotWorldAt(0.74));
    expect(Math.abs(onScreen.x - screen.x)).toBeLessThan(1);
    expect(Math.abs(onScreen.y - screen.y)).toBeLessThan(1);

    const worldOut = screenToWorld(settled, screen);
    const anchorBack = makeSpaceZoomAnchor(cardRectAt(settled.z), worldOut, cardRectAt);
    let zoomBack = settled.z;
    for (let frame = 0; frame < 2000 && !isZoomSettled(zoomBack, start.z); frame += 1) {
      zoomBack = stepZoomToward(zoomBack, start.z, 1 / 60);
    }
    const back = anchoredCameraAt(screen, worldOut, anchorBack, start.z);
    expect(back.x).toBeCloseTo(start.x, 5);
    expect(back.y).toBeCloseTo(start.y, 5);
    expect(back.z).toBeCloseTo(start.z, 5);
  });

  it("falls back to a plain zoom at the pointer without an anchor callback", () => {
    const camera: SpaceCamera = { x: 80, y: -30, z: 0.6 };
    const screen = { x: 200, y: 260 };
    const zoom = clampZoom(camera.z * Math.exp(0.2));
    expect(cameraAtZoom(camera, screen, zoom)).toEqual(zoomAtScreen(camera, screen, zoom));
    expect(anchoredCameraAt(screen, screenToWorld(camera, screen), null, zoom)).toEqual(zoomAtScreen(camera, screen, zoom));
  });

  it("snaps the camera translation to device pixels on settle", () => {
    const snapped = snapCameraTranslation({ x: 1.26, y: -0.37, z: 1 }, 2);
    expect(snapped).toEqual({ x: 1.5, y: -0.5, z: 1 });
    const stepped = snapCameraTranslation({ x: 0.37, y: -0.62, z: 1.3 }, 1.5);
    expect((stepped.x * stepped.z * 1.5) % 1).toBeCloseTo(0, 10);
    expect((stepped.y * stepped.z * 1.5) % 1).toBeCloseTo(0, 10);
  });

  it("zooms instantly at motion off and commits once", () => {
    const commits: SpaceCamera[] = [];
    const { result } = renderHook(() => useSpaceCamera({
      mode: "floating",
      camera: { x: 0, y: 0, z: 1 },
      onCameraCommit: (next) => commits.push(next),
      motion: "off",
      viewportVisible: true,
      pageVisible: true,
    }));
    const box = { left: 10, top: 20, width: 800, height: 600 };
    act(() => result.current.zoomAtPointer(410, 320, -100, 0, box));
    const next = result.current.getCamera();
    expect(next.z).toBeCloseTo(clampZoom(wheelZoomFactor(-100, 0, box.height)), 10);
    const worldUnderPointer = screenToWorld(next, { x: 400, y: 300 });
    expect(Math.abs(worldUnderPointer.x - 400)).toBeLessThan(1);
    expect(Math.abs(worldUnderPointer.y - 300)).toBeLessThan(1);
    expect(commits).toHaveLength(1);
    expect(commits[0]).toEqual(next);

    act(() => result.current.animateTo({ x: 25, y: 30, z: 0.8 }));
    expect(result.current.getCamera()).toEqual({ x: 25, y: 30, z: 0.8 });
    expect(commits).toHaveLength(2);
  });

  it("checks whether a rect is on screen", () => {
    const camera: SpaceCamera = { x: 0, y: 0, z: 1 };
    expect(rectVisibleOnScreen({ x: 10, y: 10, width: 50, height: 50 }, camera, viewport)).toBe(true);
    expect(rectVisibleOnScreen({ x: 1200, y: 10, width: 50, height: 50 }, camera, viewport)).toBe(false);
  });
});
