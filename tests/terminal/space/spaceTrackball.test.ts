import { describe, expect, it } from "vitest";
import {
  OPENING_TILT_DEGREES,
  openingOrientation,
  quatAxisAngle,
  quatIdentity,
  quatMultiply,
  quatNormalize,
  quatRotatePoint,
  quatSlerp,
  startReleaseGlide,
  stepReleaseGlide,
  turnByDrag,
  TURN_RADIANS_PER_PIXEL,
} from "../../../src/features/terminal/space/spaceTrackball";

const DEG = Math.PI / 180;

function near(a: number, b: number, eps = 1e-6) {
  expect(Math.abs(a - b)).toBeLessThan(eps);
}

function quatNear(a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }, eps = 1e-5) {
  const sign = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  near(a.x, b.x * sign, eps);
  near(a.y, b.y * sign, eps);
  near(a.z, b.z * sign, eps);
  near(a.w, b.w * sign, eps);
}

function angleBetween(a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }) {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  return 2 * Math.acos(Math.min(1, dot));
}

describe("space trackball quaternions", () => {
  it("provides identity, multiply, normalize and point rotation", () => {
    const id = quatIdentity();
    expect(id).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(quatRotatePoint(id, { x: 3, y: -2, z: 5 })).toEqual({ x: 3, y: -2, z: 5 });

    const halfTurn = quatAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI);
    const turned = quatRotatePoint(halfTurn, { x: 1, y: 0, z: 0 });
    near(turned.x, -1);
    near(turned.y, 0);
    near(turned.z, 0);

    const quarter = quatAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 2);
    const twice = quatMultiply(quarter, quarter);
    quatNear(twice, halfTurn);

    const unnormalized = { x: 0, y: 2, z: 0, w: 2 };
    const normalized = quatNormalize(unnormalized);
    near(Math.hypot(normalized.x, normalized.y, normalized.z, normalized.w), 1);
    expect(quatNormalize({ x: 0, y: 0, z: 0, w: 0 })).toEqual(id);
  });

  it("opens at about a 35 degree view", () => {
    const q = openingOrientation();
    near(Math.hypot(q.x, q.y, q.z, q.w), 1);
    near(OPENING_TILT_DEGREES, -55);
    const normal = quatRotatePoint(q, { x: 0, y: 0, z: 1 });
    near(normal.z, Math.cos(55 * DEG));
    near(Math.asin(Math.abs(normal.z)) / DEG, 35, 1e-4);
    const point = quatRotatePoint(q, { x: 0, y: 1, z: 0 });
    near(point.x, 0);
    expect(point.y).toBeLessThan(1);
    expect(point.z).toBeLessThan(0);
  });

  it("slerps smoothly back to the opening orientation", () => {
    const q = turnByDrag(openingOrientation(), 260, -140);
    const start = quatSlerp(q, openingOrientation(), 0);
    const mid = quatSlerp(q, openingOrientation(), 0.5);
    const end = quatSlerp(q, openingOrientation(), 1);
    quatNear(start, quatNormalize(q));
    quatNear(end, openingOrientation());
    near(angleBetween(start, mid), angleBetween(start, end) / 2, 1e-4);
    near(Math.hypot(mid.x, mid.y, mid.z, mid.w), 1);
    quatNear(quatSlerp(q, openingOrientation(), 1), openingOrientation());
  });
});

describe("space trackball drag", () => {
  it("follows vertical, horizontal and diagonal drags without limits or snapping", () => {
    const q0 = openingOrientation();
    const right = turnByDrag(q0, 80, 0);
    const down = turnByDrag(q0, 0, 80);
    const diagonal = turnByDrag(q0, 60, 60);
    const up = turnByDrag(q0, 0, -80);
    const left = turnByDrag(q0, -80, 0);
    const antiDiagonal = turnByDrag(q0, -60, 60);
    for (const q of [right, down, diagonal, up, left, antiDiagonal]) {
      near(Math.hypot(q.x, q.y, q.z, q.w), 1);
      expect(angleBetween(q0, q)).toBeGreaterThan(0.1);
    }
    expect(angleBetween(right, left)).toBeGreaterThan(0.5);
    expect(angleBetween(down, up)).toBeGreaterThan(0.5);
    expect(angleBetween(diagonal, antiDiagonal)).toBeGreaterThan(0.2);
    expect(angleBetween(right, down)).toBeGreaterThan(0.1);
    expect(angleBetween(diagonal, right)).toBeGreaterThan(0.05);

    // Large drags keep turning instead of stopping at a limit.
    const largeDx = 5000;
    const many = turnByDrag(q0, largeDx, 0);
    const expected = quatMultiply(quatAxisAngle({ x: 0, y: 1, z: 0 }, largeDx * TURN_RADIANS_PER_PIXEL), q0);
    quatNear(many, expected, 1e-5);
    expect(angleBetween(q0, many)).toBeGreaterThan(0.1);
  });

  it("is continuous for tiny drags and cancels when dragged back", () => {
    const q0 = openingOrientation();
    const tiny = turnByDrag(q0, 0.01, 0);
    expect(angleBetween(q0, tiny)).toBeLessThan(1e-4);
    expect(turnByDrag(q0, 0, 0)).toEqual(quatNormalize(q0));

    const moved = turnByDrag(q0, 120, -45);
    const back = turnByDrag(moved, -120, 45);
    quatNear(back, q0, 1e-5);
  });

  it("turns by the same angle per pixel in every window", () => {
    near(angleBetween(quatIdentity(), turnByDrag(quatIdentity(), 100, 0)), 100 * TURN_RADIANS_PER_PIXEL, 1e-6);
  });
});

describe("space trackball release glide", () => {
  it("coasts briefly and decelerates to rest", () => {
    const q0 = openingOrientation();
    const glide = startReleaseGlide(q0, 1200, 300);
    expect(glide).not.toBeNull();
    expect(glide!.active).toBe(true);
    expect(glide!.omega).toBeGreaterThan(0.3);
    expect(glide!.omega).toBeLessThanOrEqual(8);

    let state = glide!;
    let elapsed = 0;
    let lastOmega = state.omega;
    for (let i = 0; i < 120 && state.active; i++) {
      state = stepReleaseGlide(state, 0.016);
      elapsed += 0.016;
      expect(state.omega).toBeLessThan(lastOmega);
      lastOmega = state.omega;
    }
    expect(state.active).toBe(false);
    expect(elapsed).toBeLessThan(1.2);
    expect(angleBetween(q0, state.q)).toBeGreaterThan(0.05);
    near(Math.hypot(state.q.x, state.q.y, state.q.z, state.q.w), 1);
    const stopped = stepReleaseGlide(state, 0.016);
    expect(stopped.q).toEqual(state.q);
  });

  it("ignores slow releases and non-positive time steps", () => {
    expect(startReleaseGlide(quatIdentity(), 40, 0)).toBeNull();
    expect(startReleaseGlide(quatIdentity(), 0, 0)).toBeNull();
    const glide = startReleaseGlide(quatIdentity(), 1000, 0)!;
    const same = stepReleaseGlide(glide, 0);
    expect(same.q).toEqual(glide.q);
    expect(same.omega).toEqual(glide.omega);
  });

  it("runs out at the same angle at 60 and 240 Hz", () => {
    const run = (hz: number) => {
      let glide = startReleaseGlide(quatIdentity(), 900, 200)!;
      for (let i = 0; i < hz * 0.4; i += 1) glide = stepReleaseGlide(glide, 1 / hz);
      return glide.q;
    };
    quatNear(run(60), run(240), 1e-9);
  });
});
