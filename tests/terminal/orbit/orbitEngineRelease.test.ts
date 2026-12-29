import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import type { OrbitFrame, OrbitNode, OrbitPoint } from "../../../src/features/terminal/orbit/orbitTypes";

const MAIN = { width: 224, height: 146 };
const SAT = { width: 164, height: 103 };
const CORE_HALF = 66;

function scene(count: number): OrbitNode[] {
  const parents = Math.min(count <= 8 ? 5 : 8, count);
  const nodes: OrbitNode[] = [];
  for (let i = 0; i < parents; i += 1) nodes.push({ id: `n${i}`, satellite: false, size: MAIN });
  for (let i = parents; i < count; i += 1) nodes.push({ id: `n${i}`, parentId: `n${i % parents}`, satellite: true, size: SAT });
  return nodes;
}

function sizeOf(node: OrbitNode, frame: OrbitFrame) {
  return frame.compact && !node.satellite ? SAT : node.size;
}

function assertReleaseNoOverlap(frame: OrbitFrame, nodes: readonly OrbitNode[], tolerance = 0.5): void {
  const boxes = nodes.map((node) => {
    const point = frame.points[node.id] as OrbitPoint;
    const size = sizeOf(node, frame);
    return { id: node.id, x: point.x, y: point.y, hw: (size.width * frame.scale) / 2, hh: (size.height * frame.scale) / 2 };
  });
  for (let i = 0; i < boxes.length; i += 1) {
    const a = boxes[i]!;
    expect(a.x - a.hw).toBeGreaterThanOrEqual(-tolerance);
    expect(a.x + a.hw).toBeLessThanOrEqual(frame.content.width + tolerance);
    expect(a.y - a.hh).toBeGreaterThanOrEqual(-tolerance);
    expect(a.y + a.hh).toBeLessThanOrEqual(frame.content.height + tolerance);
    const dxCore = Math.abs(a.x - frame.core.x), dyCore = Math.abs(a.y - frame.core.y);
    expect(dxCore >= a.hw + CORE_HALF - tolerance || dyCore >= a.hh + CORE_HALF - tolerance).toBe(true);
    for (let j = i + 1; j < boxes.length; j += 1) {
      const b = boxes[j]!;
      const overlap = Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y));
      expect(overlap).toBeLessThanOrEqual(tolerance);
    }
  }
}

function releaseNearCard(engine: ReturnType<typeof createOrbitEngine>, dragId: string, target: string, offset = 30): void {
  let frame = engine.step(1 / 60, { moving: false, speed: 1 });
  const point = frame.points[target] as OrbitPoint;
  engine.setDrag({ id: dragId, point: { x: point.x + offset, y: point.y } });
  frame = engine.step(1 / 60, { moving: false, speed: 1 });
  expect(frame.points[dragId]?.x).toBeCloseTo(point.x + offset, 4);
  engine.setDrag(null);
}

describe("orbit engine drag release collisions", () => {
  for (const count of [2, 8, 22]) {
    it(`settles with no overlap when released near another card with ${count} cards while paused`, () => {
      const engine = createOrbitEngine();
      const stage = { width: 1200, height: 760 };
      const nodes = scene(count);
      engine.setStage(stage);
      engine.setNodes(nodes);
      engine.step(0, { moving: false, speed: 1 });
      const dragId = "n0";
      const neighbor = nodes.find((node) => node.id !== dragId && !node.satellite)!;
      releaseNearCard(engine, dragId, neighbor.id);
      let frame = engine.step(1 / 60, { moving: false, speed: 1 });
      let previous = frame;
      let steps = 0;
      while (engine.settling() && steps < 1200) {
        frame = engine.step(1 / 60, { moving: false, speed: 1 });
        steps += 1;
        for (const node of nodes) {
          if (node.id === dragId) continue;
          const before = previous.points[node.id] as OrbitPoint;
          const after = frame.points[node.id] as OrbitPoint;
          expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThanOrEqual(3 + 1e-6);
        }
        previous = frame;
      }
      expect(engine.settling()).toBe(false);
      assertReleaseNoOverlap(frame, nodes);
    });
  }

  it("releases near another card while the orbit is moving without overlaps or jumps", () => {
    const engine = createOrbitEngine();
    const nodes = scene(8);
    engine.setStage({ width: 1200, height: 760 });
    engine.setNodes(nodes);
    engine.step(0, { moving: true, speed: 1 });
    const neighbor = nodes.find((node) => node.id !== "n0" && !node.satellite)!;
    releaseNearCard(engine, "n0", neighbor.id);
    let frame = engine.step(1 / 60, { moving: true, speed: 1 });
    let previous = frame;
    let steps = 0;
    while (engine.settling() && steps < 1200) {
      frame = engine.step(1 / 60, { moving: true, speed: 1 });
      steps += 1;
      for (const node of nodes) {
        if (node.id === "n0") continue;
        const before = previous.points[node.id] as OrbitPoint;
        const after = frame.points[node.id] as OrbitPoint;
        expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThanOrEqual(3 + 1e-6);
      }
      previous = frame;
    }
    expect(engine.settling()).toBe(false);
    assertReleaseNoOverlap(frame, nodes);
  });

  it("settles without overlap when released over the core or onto a satellite", () => {
    for (const count of [8, 22]) {
      const coreEngine = createOrbitEngine();
      const coreNodes = scene(count);
      coreEngine.setStage({ width: 1200, height: 760 });
      coreEngine.setNodes(coreNodes);
      const start = coreEngine.step(0, { moving: false, speed: 1 });
      coreEngine.setDrag({ id: "n0", point: { x: start.core.x, y: start.core.y } });
      coreEngine.step(1 / 60, { moving: false, speed: 1 });
      coreEngine.setDrag(null);
      let coreFrame = coreEngine.step(1 / 60, { moving: false, speed: 1 });
      let steps = 0;
      while (coreEngine.settling() && steps < 1200) { coreFrame = coreEngine.step(1 / 60, { moving: false, speed: 1 }); steps += 1; }
      expect(coreEngine.settling(), `core release ${count}`).toBe(false);
      assertReleaseNoOverlap(coreFrame, coreNodes);

      const satEngine = createOrbitEngine();
      const satNodes = scene(count);
      satEngine.setStage({ width: 1200, height: 760 });
      satEngine.setNodes(satNodes);
      const satStart = satEngine.step(0, { moving: false, speed: 1 });
      const satellite = satNodes.find((node) => node.satellite)!;
      const satPoint = satStart.points[satellite.id] as OrbitPoint;
      satEngine.setDrag({ id: "n0", point: { x: satPoint.x, y: satPoint.y } });
      satEngine.step(1 / 60, { moving: false, speed: 1 });
      satEngine.setDrag(null);
      let satFrame = satEngine.step(1 / 60, { moving: false, speed: 1 });
      steps = 0;
      while (satEngine.settling() && steps < 1200) { satFrame = satEngine.step(1 / 60, { moving: false, speed: 1 }); steps += 1; }
      expect(satEngine.settling(), `satellite release ${count}`).toBe(false);
      assertReleaseNoOverlap(satFrame, satNodes);
    }
  });

  it("ends without overlap with reduced motion and in a scrolled stage", () => {
    for (const count of [2, 8, 22]) {
      const reduced = createOrbitEngine();
      const nodes = scene(count);
      reduced.setStage({ width: 1200, height: 760 });
      reduced.setNodes(nodes);
      reduced.step(0, { moving: false, speed: 1 });
      const neighbor = nodes.find((node) => node.id !== "n0" && !node.satellite)!;
      releaseNearCard(reduced, "n0", neighbor.id);
      let frame = reduced.step(60, { moving: false, speed: 1 });
      let steps = 0;
      while (reduced.settling() && steps < 10) { frame = reduced.step(60, { moving: false, speed: 1 }); steps += 1; }
      expect(reduced.settling(), `reduced ${count}`).toBe(false);
      assertReleaseNoOverlap(frame, nodes);
    }

    const scrolled = createOrbitEngine();
    const stage = { width: 900, height: 500 };
    const many = scene(40);
    scrolled.setStage(stage);
    scrolled.setNodes(many);
    const first = scrolled.step(0, { moving: false, speed: 1 });
    expect(first.content.width > stage.width || first.content.height > stage.height).toBe(true);
    const neighbor = many.find((node) => node.id !== "n0" && !node.satellite)!;
    releaseNearCard(scrolled, "n0", neighbor.id);
    let frame = scrolled.step(1 / 60, { moving: false, speed: 1 });
    let steps = 0;
    while (scrolled.settling() && steps < 1200) { frame = scrolled.step(1 / 60, { moving: false, speed: 1 }); steps += 1; }
    expect(scrolled.settling()).toBe(false);
    assertReleaseNoOverlap(frame, many);
  });
});
