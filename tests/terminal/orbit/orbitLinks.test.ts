import { describe, expect, it } from "vitest";
import { linkPath } from "../../../src/features/terminal/orbit/orbitLinks";

describe("orbit link path", () => {
  it("draws the reference quadratic curve between two points", () => {
    expect(linkPath({ x: 100, y: 100 }, { x: 300, y: 100 })).toBe(
      "M 100.0 100.0 Q 200.0 136.0 300.0 100.0",
    );
  });

  it("clamps the curve offset to 48 pixels on long links", () => {
    expect(linkPath({ x: 0, y: 0 }, { x: 1000, y: 0 })).toBe(
      "M 0.0 0.0 Q 500.0 48.0 1000.0 0.0",
    );
  });

  it("flips the curve side with the link direction", () => {
    expect(linkPath({ x: 0, y: 0 }, { x: 0, y: 200 })).toBe(
      "M 0.0 0.0 Q -36.0 100.0 0.0 200.0",
    );
    expect(linkPath({ x: 0, y: 200 }, { x: 0, y: 0 })).toBe(
      "M 0.0 200.0 Q 36.0 100.0 0.0 0.0",
    );
  });

  it("handles coincident points without NaN", () => {
    expect(linkPath({ x: 12.5, y: 7.5 }, { x: 12.5, y: 7.5 })).toBe(
      "M 12.5 7.5 Q 12.5 7.5 12.5 7.5",
    );
  });
});
