import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stepPanFling } from "../../../src/features/terminal/space/spaceCamera";
import { createCardBoxPacer } from "../../../src/features/terminal/space/spaceCardBox";
import { captureScreenCards, glidePose, noSpaceMoves, stepOrientation } from "../../../src/features/terminal/space/spaceMoves";
import { orbitPhaseSpeeds } from "../../../src/features/terminal/space/spaceOrbit";
import { restingOrbitDrive, stepOrbitDrive } from "../../../src/features/terminal/space/spaceOrbitMotion";
import { PointerVelocity } from "../../../src/features/terminal/space/spacePointer";
import { openingOrientation, quatIdentity } from "../../../src/features/terminal/space/spaceTrackball";
import { useSpaceCamera } from "../../../src/features/terminal/space/useSpaceCamera";

const free = { all: false, groupId: null };

afterEach(() => { vi.restoreAllMocks(); });

describe("motion does not depend on the frame rate", () => {
  it("lets a pan run out at the same place at 60 and 240 Hz", () => {
    const run = (hz: number) => {
      let velocity: { vx: number; vy: number } | null = { vx: 1200, vy: -300 };
      let x = 0;
      while (velocity) {
        const step = stepPanFling(velocity, "calm", 1 / hz);
        x += step.dx;
        velocity = step.next;
      }
      return x;
    };
    expect(Math.abs(run(60) - run(240))).toBeLessThan(1);
    expect(run(240)).toBeGreaterThan(100);
  });

  it("measures the release speed alike for slow and fast mice and ignores a rested pointer", () => {
    const speed = (hz: number) => {
      const velocity = new PointerVelocity(0, 0, 0);
      for (let t = 1000 / hz; t <= 200; t += 1000 / hz) velocity.add(t * 0.8, 0, t);
      return velocity;
    };
    expect(speed(60).release(200).vx).toBeCloseTo(800, 3);
    expect(speed(1000).release(200).vx).toBeCloseTo(800, 3);
    expect(speed(1000).release(400)).toEqual({ vx: 0, vy: 0 });
  });

  it("turns the wheels equally far at 30 and 240 frames a second", () => {
    const run = (hz: number) => {
      let drive = restingOrbitDrive();
      for (let i = 0; i < hz * 12; i += 1) drive = stepOrbitDrive(drive, ["g"], "calm", 1 / hz, free);
      return drive.phase.shared;
    };
    expect(run(30) / run(240)).toBeCloseTo(1, 1);
    expect(run(240)).toBeLessThan(orbitPhaseSpeeds("calm").shared * 12);
  });
});

describe("orbit drive", () => {
  const spin = (hold: { all: boolean; groupId: string | null }, motion: "off" | "calm" = "calm") => {
    let drive = restingOrbitDrive();
    for (let i = 0; i < 300; i += 1) drive = stepOrbitDrive(drive, ["a", "b"], "calm", 1 / 30, free);
    const before = drive;
    for (let i = 0; i < 120; i += 1) drive = stepOrbitDrive(drive, ["a", "b"], motion, 1 / 30, hold);
    return { before, drive };
  };

  it("rests the group under the pointer and the shared circle while the others go on", () => {
    const { before, drive } = spin({ all: false, groupId: "a" });
    expect([drive.shared, drive.groups.a, drive.groups.b]).toEqual([0, 0, 1]);
    expect(drive.phase.groups!.b).toBeGreaterThan(before.phase.groups!.b);
  });

  it("stands still at once while the view is held or motion is off", () => {
    for (const { before, drive } of [spin({ all: true, groupId: null }), spin(free, "off")]) {
      expect(drive.phase).toEqual(before.phase);
      expect(drive.shared).toBe(0);
    }
  });
});

describe("space moves", () => {
  it("turns back to the opening angle in 0.6 s", () => {
    const moves = noSpaceMoves();
    moves.turnBack = { from: quatIdentity(), to: openingOrientation(), elapsed: 0 };
    expect(stepOrientation(moves, 0.3)!.done).toBe(false);
    expect(stepOrientation(moves, 0.31)).toEqual({ q: openingOrientation(), done: true });
    expect(stepOrientation(moves, 0.1)).toBeNull();
  });

  it("starts a layout switch where each card stood on screen and ends at its new place", () => {
    const pose = (x: number, y: number) => ({ x, y, width: 100, height: 50, scale: 1, fade: 0, order: 0, progress: 0 });
    const from = captureScreenCards({ a: pose(10, 20) }, { x: 0, y: 0, z: 0.5 });
    const camera = { x: 300, y: -100, z: 0.25 };
    const start = glidePose(pose(900, 700), from.a, 0, camera);
    expect((start.x - camera.x) * camera.z).toBeCloseTo(5, 6);
    expect((start.y - camera.y) * camera.z).toBeCloseTo(10, 6);
    expect(start.width * camera.z).toBeCloseTo(50, 6);
    expect(glidePose(pose(900, 700), from.a, 0.75, camera)).toMatchObject({ x: 900, y: 700, width: 100 });
  });

  it("places hidden card boxes in turns while the view moves and all of them once it rests", () => {
    const due = createCardBoxPacer(0);
    const moving = { moving: true, drifting: false };
    expect(Array.from({ length: 16 }, () => due(moving, false)).filter(Boolean)).toHaveLength(2);
    expect(due(moving, true)).toBe(true);
    expect(due({ moving: false, drifting: false }, false)).toBe(true);
  });
});

describe("camera flights", () => {
  it("moves the followed card straight across the screen while the space spreads", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    // The card's world position depends on the zoom, as it does when the cards spread apart.
    const rectAt = (z: number) => ({ x: 4000 * z, y: 900 * z * z, width: 200, height: 100 });
    const { result } = renderHook(() => useSpaceCamera({
      mode: "floating", camera: { x: 0, y: 0, z: 0.2 }, onCameraCommit: () => {}, motion: "calm",
      resolveFollow: () => rectAt, viewportVisible: true, pageVisible: true,
    }));
    const target = { x: rectAt(1).x + 100 - 500, y: rectAt(1).y + 50 - 400, z: 1 };
    const spot = () => {
      const { x, y, z } = result.current.getCamera();
      return { x: (rectAt(z).x + 100 - x) * z, y: (rectAt(z).y + 50 - y) * z };
    };
    const start = spot();
    act(() => result.current.animateTo(target));
    const path: { x: number; y: number }[] = [];
    while (result.current.isZooming()) {
      now += 20;
      act(() => { for (const callback of frames.splice(0)) callback(now); });
      path.push(spot());
    }
    expect(result.current.getCamera()).toEqual(target);
    for (const { x, y } of path) {
      const along = (x - start.x) / (500 - start.x);
      expect(y).toBeCloseTo(start.y + (400 - start.y) * along, 4);
    }
  });
});
