import { describe, expect, it } from "vitest";
import { clampOrbitZoom, stepOrbitZoom, wheelOrbitZoom } from "../../../src/features/terminal/orbit/orbitCamera";

describe("orbit zoom wheel distance", () => {
  it("one mouse notch (100 px) is exactly one 1.1 step", () => {
    expect(wheelOrbitZoom(1, -100)).toBeCloseTo(1.1, 9);
    expect(wheelOrbitZoom(1, 100)).toBeCloseTo(1 / 1.1, 5);
    expect(wheelOrbitZoom(1, -3, 1)).toBeCloseTo(1.1, 9);
  });

  it("small trackpad deltas take a proportional fraction of one step", () => {
    expect(wheelOrbitZoom(1, -10)).toBeCloseTo(Math.pow(1.1, 0.1), 5);
    expect(wheelOrbitZoom(1, -1)).toBeGreaterThan(1);
    expect(wheelOrbitZoom(1, -1)).toBeLessThan(1.001);
    expect(wheelOrbitZoom(1, -0.5)).toBeGreaterThan(1);
  });

  it("never moves more than one step for one event", () => {
    expect(wheelOrbitZoom(1, -300)).toBeCloseTo(1.1, 9);
    expect(wheelOrbitZoom(1, 5000)).toBeCloseTo(1 / 1.1, 5);
    expect(wheelOrbitZoom(1, -2, 2)).toBeCloseTo(1.1, 9);
  });

  it("many tiny events add up to the same zoom as one notch", () => {
    let zoom = 1;
    for (let index = 0; index < 100; index += 1) zoom = wheelOrbitZoom(zoom, -1);
    expect(zoom).toBeCloseTo(1.1, 3);
  });

  it("ignores zero and non-finite deltas and keeps the limits", () => {
    expect(wheelOrbitZoom(1.3, 0)).toBe(1.3);
    expect(wheelOrbitZoom(1.3, Number.NaN)).toBe(1.3);
    expect(wheelOrbitZoom(2.5, -100)).toBe(2.5);
    expect(wheelOrbitZoom(0.5, 100)).toBe(0.5);
  });

  it("button steps are exactly one 1.1 step and clamp", () => {
    expect(stepOrbitZoom(1, 1)).toBeCloseTo(1.1, 9);
    expect(stepOrbitZoom(1, -1)).toBeCloseTo(1 / 1.1, 5);
    expect(stepOrbitZoom(2.5, 1)).toBe(2.5);
    expect(stepOrbitZoom(0.5, -1)).toBe(0.5);
    expect(clampOrbitZoom(Number.NaN)).toBe(1);
  });
});
