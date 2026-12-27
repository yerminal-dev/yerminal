import { describe, expect, it } from "vitest";
import { cardEndRadius, cardHeaderHeight, cardTileRadius, spaceCardMetrics } from "../../../src/features/terminal/space/spaceCardMetrics";
import { easedProgress, morphPhaseAlphas } from "../../../src/features/terminal/space/spaceMorph";
import type { SpacePose } from "../../../src/features/terminal/space/spaceModel";

function pose(overrides: Partial<SpacePose> = {}): SpacePose {
  return { x: 0, y: 0, width: 748, height: 214, scale: 1, fade: 0, order: 3, progress: 0, ...overrides };
}

describe("space card metrics", () => {
  it("uses exact tile-screen thresholds for padding, rows, types and marks", () => {
    const metrics = spaceCardMetrics(pose(), 0.5, { kind: "agent", state: "running" });
    expect(metrics.tileScreenWidth).toBe(374);
    expect(metrics.tileScreenHeight).toBe(107);
    expect(metrics.padX).toBe(11);
    expect(metrics.showOutput).toBe(true);
    expect(metrics.showSeparator).toBe(true);
    expect(metrics.showToolAllowed).toBe(true);
    expect(metrics.headerTarget).toBe(30);
    expect(metrics.headerHeight).toBe(107);
    expect(metrics.row1Y).toBe(22);
    expect(metrics.row2Y).toBeCloseTo(89.5, 8);
    expect(metrics.nameSize).toBe(12);
    expect(metrics.nameWeight).toBe(620);
    expect(metrics.markRadius).toBe(5);
    expect(metrics.radius).toBe(8.5);
    expect(metrics.endRadius).toBe(6);

    const small = spaceCardMetrics(pose({ width: 130, height: 40 }), 1, {
      kind: "agent",
      state: "reported",
      tileSize: { width: 130, height: 40 },
    });
    expect(small.padX).toBe(8);
    expect(small.showOutput).toBe(false);
    expect(small.showSeparator).toBe(false);
    expect(small.row1Y).toBe(20);
    expect(small.nameSize).toBe(11.2);
    expect(small.markRadius).toBe(4.4);

    const tinyWidth = spaceCardMetrics(pose(), 1, {
      kind: "agent",
      state: "running",
      tileSize: { width: 121, height: 90 },
    });
    expect(tinyWidth.padX).toBe(6.5);
    expect(tinyWidth.showOutput).toBe(false);
    const exactWidth = spaceCardMetrics(pose(), 1, {
      kind: "agent",
      state: "running",
      tileSize: { width: 156, height: 49 },
    });
    expect(exactWidth.showOutput).toBe(true);
    expect(exactWidth.padX).toBe(8);
    expect(spaceCardMetrics(pose(), 1, { kind: "agent", tileSize: { width: 155, height: 49 } }).showOutput).toBe(false);
    expect(spaceCardMetrics(pose(), 1, { kind: "agent", tileSize: { width: 156, height: 48 } }).showOutput).toBe(false);
    expect(spaceCardMetrics(pose(), 1, { kind: "agent", tileSize: { width: 170, height: 58 } }).padX).toBe(11);
    expect(spaceCardMetrics(pose(), 1, { kind: "agent", tileSize: { width: 170, height: 58 } }).showSeparator).toBe(true);
    expect(spaceCardMetrics(pose(), 1, { kind: "agent", tileSize: { width: 170, height: 57 } }).showSeparator).toBe(false);
  });

  it("sets kind-specific name sizes, weights, marks, borders and radius", () => {
    const lead = spaceCardMetrics(pose(), 1, { kind: "lead", state: "parent", tileSize: { width: 960, height: 296 } });
    expect(lead.nameSize).toBe(13.8);
    expect(lead.nameWeight).toBe(700);
    expect(lead.markRadius).toBe(6.2);
    expect(lead.borderWidth).toBe(1.4);
    expect(lead.toolWeight).toBe(580);
    expect(lead.toolPillHeight).toBe(14.5);
    expect(lead.toolPillRadius).toBe(4);
    expect(lead.toolPillPadX).toBe(4.5);
    expect(lead.toolFillMix).toBeCloseTo(0.065, 10);
    expect(lead.outputSize).toBe(10);
    expect(lead.pathSize).toBe(10.5);

    const shortLead = spaceCardMetrics(pose(), 1, { kind: "lead", state: "parent", tileSize: { width: 960, height: 35 } });
    expect(shortLead.nameSize).toBe(11.4);
    expect(shortLead.markRadius).toBe(5.2);
    const midLead = spaceCardMetrics(pose(), 1, { kind: "lead", state: "parent", tileSize: { width: 960, height: 40 } });
    expect(midLead.nameSize).toBe(12.4);

    const grand = spaceCardMetrics(pose(), 1, { kind: "grand", state: "reported", tileSize: { width: 690, height: 40 } });
    expect(grand.nameSize).toBe(10.4);
    expect(grand.markRadius).toBe(3.9);
    expect(grand.borderWidth).toBe(1.15);
    const grandSmall = spaceCardMetrics(pose(), 1, { kind: "grand", state: "reported", tileSize: { width: 690, height: 20 } });
    expect(grandSmall.nameSize).toBe(10);

    const waiting = spaceCardMetrics(pose(), 1, { kind: "agent", state: "waiting" });
    expect(waiting.nameWeight).toBe(680);
    expect(waiting.borderWidth).toBe(1.5);
    const exited = spaceCardMetrics(pose(), 1, { kind: "agent", state: "exited" });
    expect(exited.nameWeight).toBe(560);
    expect(exited.borderWidth).toBe(1.15);
    expect(exited.dashed).toBe(true);
    expect(exited.exitedFade).toBe(0.86);
    expect(exited.dashLength).toBe(4.5);
    expect(exited.dashGap).toBe(3.5);
    const shell = spaceCardMetrics(pose(), 1, { kind: "shell", state: "shell" });
    expect(shell.nameWeight).toBe(560);
    expect(shell.borderWidth).toBe(1);
    const other = spaceCardMetrics(pose(), 1, { kind: "agent", state: "parent" });
    expect(other.borderWidth).toBe(1.1);
  });

  it("lerps radius and header from tile values with eased progress", () => {
    expect(cardTileRadius("lead", 500)).toBe(11.5);
    expect(cardTileRadius("grand", 20)).toBe(5.4);
    expect(cardTileRadius("agent", 20)).toBe(5.4);
    expect(cardTileRadius("grand", 10)).toBe(4);
    expect(cardTileRadius("agent", 100)).toBe(8.5);
    expect(cardEndRadius(0.5)).toBe(6);
    expect(cardEndRadius(1)).toBe(10);
    expect(cardEndRadius(2)).toBe(12);
    expect(cardHeaderHeight(100, 0.5, 0)).toBe(100);
    expect(cardHeaderHeight(100, 0.5, 0.6)).toBe(30);
    expect(cardHeaderHeight(100, 0.5, 1)).toBe(30);

    const half = spaceCardMetrics(pose({ width: 960, height: 540, progress: 0.5 }), 0.5, { kind: "lead", state: "parent" });
    expect(half.tileRadius).toBe(11.5);
    expect(half.endRadius).toBe(6);
    expect(half.ease).toBeCloseTo(easedProgress(0.5), 10);
    expect(half.radius).toBeCloseTo(11.5 + (6 - 11.5) * easedProgress(0.5), 8);

    const morphing = spaceCardMetrics(pose({ width: 960, height: 540, progress: 0.3 }), 1, { kind: "lead", state: "parent" });
    expect(morphing.headerTarget).toBe(40);
    expect(morphing.headerHeight).toBeCloseTo(290, 8);
    expect(morphing.row1Y).toBeCloseTo(21, 8);
    expect(morphing.row2Y).toBeCloseTo(278.5, 8);
    expect(morphing.alphas).toEqual(morphPhaseAlphas(0.3));
    expect(morphing.alphas.header).toBeCloseTo(0.5, 10);
    expect(morphing.alphas.summary).toBeGreaterThan(0);
    expect(morphing.alphas.summary).toBeLessThan(1);
  });

  it("exposes selection, waiting rings, scale, fade, order and explicit tile sizes", () => {
    const metrics = spaceCardMetrics(pose({ scale: 0.84, fade: 0.25, order: 7 }), 1, {
      kind: "lead",
      state: "running",
      tileSize: { width: 700, height: 178 },
    });
    expect(metrics.tileScreenWidth).toBe(700);
    expect(metrics.tileScreenHeight).toBe(178);
    expect(metrics.scale).toBe(0.84);
    expect(metrics.fade).toBe(0.25);
    expect(metrics.order).toBe(7);
    expect(metrics.selectedRingWidth).toBe(1.75);
    expect(metrics.selectedRingOffset).toBe(3);
    expect(metrics.selectedRingAlpha).toBe(0.96);
    expect(metrics.waitingRingWidth).toBe(1.1);
    expect(metrics.waitingRingOffset).toBe(2.4);
    expect(metrics.waitingRingAlpha).toBe(0.44);
    expect(spaceCardMetrics(pose({ progress: Number.NaN }), 0, { kind: "agent", state: "running" }).progress).toBe(0);
  });
});
