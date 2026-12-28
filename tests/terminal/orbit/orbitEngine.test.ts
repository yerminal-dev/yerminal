import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import type { OrbitFrame, OrbitNode, OrbitPoint, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";

const MAIN = { width: 224, height: 146 };
const SAT = { width: 164, height: 90 };
const CORE_HALF = 66;

function scene(count: number): OrbitNode[] {
  if (count === 1) return [{ id: "n0", satellite: false, size: MAIN }];
  const parents = Math.min(count <= 8 ? 5 : 8, count);
  const nodes: OrbitNode[] = [];
  for (let i = 0; i < parents; i++) {
    nodes.push({ id: `n${i}`, satellite: false, size: MAIN });
  }
  for (let i = parents; i < count; i++) {
    nodes.push({
      id: `n${i}`,
      parentId: `n${i % parents}`,
      satellite: true,
      size: SAT,
    });
  }
  return nodes;
}

function assertNoOverlap(frame: OrbitFrame, nodes: readonly OrbitNode[], stage: OrbitSize): void {
  const eps = 0.01;
  expect(frame.scale).toBeGreaterThanOrEqual(0.6 - 1e-9);
  expect(frame.scale).toBeLessThanOrEqual(1 + 1e-9);
  expect(frame.core.x).toBeCloseTo(stage.width / 2, 5);
  expect(frame.core.y).toBeCloseTo(stage.height / 2, 5);
  expect(Object.keys(frame.points).sort()).toEqual(nodes.map((node) => node.id).sort());

  const rects = nodes.map((node) => {
    const point = frame.points[node.id] as OrbitPoint;
    expect(Number.isFinite(point.x)).toBe(true);
    expect(Number.isFinite(point.y)).toBe(true);
    const hw = (node.size.width * frame.scale) / 2;
    const hh = (node.size.height * frame.scale) / 2;
    expect(point.x - hw).toBeGreaterThanOrEqual(-eps);
    expect(point.x + hw).toBeLessThanOrEqual(stage.width + eps);
    expect(point.y - hh).toBeGreaterThanOrEqual(-eps);
    expect(point.y + hh).toBeLessThanOrEqual(stage.height + eps);
    const dx = Math.abs(point.x - frame.core.x);
    const dy = Math.abs(point.y - frame.core.y);
    expect(dx >= hw + CORE_HALF - eps || dy >= hh + CORE_HALF - eps).toBe(true);
    return { id: node.id, x: point.x, y: point.y, hw, hh };
  });

  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (!a || !b) continue;
      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      expect(dx >= a.hw + b.hw - eps || dy >= a.hh + b.hh - eps).toBe(true);
    }
  }
}

describe("orbit engine layout", () => {
  const stages: OrbitSize[] = [
    { width: 900, height: 640 },
    { width: 1440, height: 800 },
    { width: 1920, height: 980 },
  ];
  const counts = [1, 8, 22, 40];

  for (const stage of stages) {
    for (const count of counts) {
      it(`keeps ${count} nodes separated over 60 seconds at ${stage.width}x${stage.height}`, () => {
        const engine = createOrbitEngine();
        const nodes = scene(count);
        engine.setStage(stage);
        engine.setNodes(nodes);
        const dt = 0.25;
        const steps = 240;
        for (let step = 0; step < steps; step++) {
          const frame = engine.step(step === 0 ? 0 : dt, { moving: true, speed: 1 });
          assertNoOverlap(frame, nodes, stage);
          expect(frame.rings.length).toBeGreaterThan(0);
        }
        expect(engine.settling()).toBe(false);
      }, 30000);
    }
  }

  it("uses reference geometry for up to eight nodes", () => {
    const engine = createOrbitEngine();
    const nodes = scene(8);
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(nodes);
    const frame = engine.step(0, { moving: false, speed: 1 });
    expect(frame.scale).toBe(1);
    expect(frame.rings.length).toBe(1);
    expect(frame.rings[0]?.rx).toBeCloseTo(Math.min(390, 1440 * 0.33), 5);
    expect(frame.rings[0]?.ry).toBeCloseTo(Math.min(240, 800 * 0.32), 5);
  });

  it("adds and removes nodes without moving the other cards", () => {
    const engine = createOrbitEngine();
    const stage = { width: 1200, height: 760 };
    engine.setStage(stage);
    const base = scene(4);
    engine.setNodes(base);
    const before = engine.step(0, { moving: false, speed: 1 });

    const added = [...base, { id: "extra", satellite: false, size: MAIN }];
    engine.setNodes(added);
    const withExtra = engine.step(0, { moving: false, speed: 1 });
    for (const node of base) {
      expect(withExtra.points[node.id]?.x).toBeCloseTo(before.points[node.id]?.x ?? NaN, 6);
      expect(withExtra.points[node.id]?.y).toBeCloseTo(before.points[node.id]?.y ?? NaN, 6);
    }
    expect(withExtra.points.extra).toBeDefined();

    const afterRemove = added.filter((node) => node.id !== "n1");
    engine.setNodes(afterRemove);
    const without = engine.step(0, { moving: false, speed: 1 });
    for (const node of afterRemove) {
      expect(without.points[node.id]?.x).toBeCloseTo(withExtra.points[node.id]?.x ?? NaN, 6);
      expect(without.points[node.id]?.y).toBeCloseTo(withExtra.points[node.id]?.y ?? NaN, 6);
    }
    expect(without.points.n1).toBeUndefined();
  });

  it("keeps cards still when a satellite is added or its parent is removed", () => {
    const engine = createOrbitEngine();
    engine.setStage({ width: 1200, height: 760 });
    const base: OrbitNode[] = [
      { id: "root", satellite: false, size: MAIN },
      { id: "other", satellite: false, size: MAIN },
    ];
    engine.setNodes(base);
    const before = engine.step(0, { moving: false, speed: 1 });
    engine.setNodes([...base, { id: "sat", parentId: "root", satellite: true, size: SAT }]);
    const withSat = engine.step(0, { moving: false, speed: 1 });
    expect(withSat.points.root?.x).toBeCloseTo(before.points.root?.x ?? NaN, 6);
    expect(withSat.points.root?.y).toBeCloseTo(before.points.root?.y ?? NaN, 6);
    expect(withSat.points.other?.x).toBeCloseTo(before.points.other?.x ?? NaN, 6);
    expect(withSat.points.other?.y).toBeCloseTo(before.points.other?.y ?? NaN, 6);
  });
});

describe("orbit engine drag", () => {
  it("follows the pointer, clamps to the stage and returns to orbit on release", () => {
    const engine = createOrbitEngine();
    const stage = { width: 1200, height: 760 };
    engine.setStage(stage);
    const node: OrbitNode = { id: "card", satellite: false, size: MAIN };
    engine.setNodes([node]);
    engine.step(0, { moving: true, speed: 1 });

    engine.setDrag({ id: "card", point: { x: 260, y: 220 } });
    let frame = engine.step(1 / 60, { moving: true, speed: 1 });
    expect(frame.points.card?.x).toBeCloseTo(260, 5);
    expect(frame.points.card?.y).toBeCloseTo(220, 5);
    expect(engine.settling()).toBe(false);

    engine.setDrag({ id: "card", point: { x: -500, y: 5000 } });
    frame = engine.step(1 / 60, { moving: true, speed: 1 });
    const hw = MAIN.width / 2;
    const hh = MAIN.height / 2;
    expect(frame.points.card?.x).toBeGreaterThanOrEqual(hw);
    expect(frame.points.card?.x).toBeLessThanOrEqual(stage.width - hw);
    expect(frame.points.card?.y).toBeGreaterThanOrEqual(hh);
    expect(frame.points.card?.y).toBeLessThanOrEqual(stage.height - hh);

    engine.setDrag({ id: "card", point: { x: 200, y: 200 } });
    frame = engine.step(1 / 60, { moving: true, speed: 1 });
    expect(frame.points.card?.x).toBeCloseTo(200, 5);
    expect(frame.points.card?.y).toBeCloseTo(200, 5);
    engine.setDrag(null);
    expect(engine.settling()).toBe(true);

    let steps = 0;
    while (engine.settling() && steps < 1200) {
      frame = engine.step(1 / 60, { moving: true, speed: 1 });
      steps++;
      assertNoOverlap(frame, [node], stage);
    }
    expect(engine.settling()).toBe(false);
    expect(steps).toBeLessThan(1200);

    const rx = Math.min(390, stage.width * 0.33);
    const ry = Math.min(240, stage.height * 0.32);
    const expectedAngle = Math.atan2((200 - stage.height / 2) / ry, (200 - stage.width / 2) / rx);
    const expectedX = stage.width / 2 + rx * Math.cos(expectedAngle);
    const expectedY = stage.height / 2 + ry * Math.sin(expectedAngle);
    expect(frame.points.card?.x).toBeCloseTo(expectedX, 4);
    expect(frame.points.card?.y).toBeCloseTo(expectedY, 4);
  });

  it("pauses orbit advance while dragging and after the pointer is released", () => {
    const engine = createOrbitEngine();
    const stage = { width: 1200, height: 760 };
    engine.setStage(stage);
    const nodes: OrbitNode[] = [
      { id: "a", satellite: false, size: MAIN },
      { id: "b", satellite: false, size: MAIN },
    ];
    engine.setNodes(nodes);
    const initial = engine.step(0, { moving: true, speed: 1 });
    const bBefore = initial.points.b as OrbitPoint;
    engine.setDrag({ id: "a", point: { ...(initial.points.a as OrbitPoint) } });
    const dragged = engine.step(0.5, { moving: true, speed: 4 });
    expect(dragged.points.b?.x).toBeCloseTo(bBefore.x, 4);
    expect(dragged.points.b?.y).toBeCloseTo(bBefore.y, 4);

    engine.setDrag(null);
    const paused = engine.step(0.5, { moving: false, speed: 4 });
    expect(engine.settling()).toBe(true);
    expect(paused.points.a?.x).toBeCloseTo(initial.points.a?.x ?? NaN, 4);
    expect(paused.points.a?.y).toBeCloseTo(initial.points.a?.y ?? NaN, 4);
  });

  it("is deterministic for repeated steps and speed changes the rate only", () => {
    const make = () => {
      const engine = createOrbitEngine();
      engine.setStage({ width: 1440, height: 800 });
      engine.setNodes(scene(8));
      engine.step(0, { moving: true, speed: 1 });
      return engine;
    };
    const a = make();
    const b = make();
    for (let i = 0; i < 10; i++) {
      expect(a.step(0.1, { moving: true, speed: 2 })).toEqual(
        b.step(0.1, { moving: true, speed: 2 }),
      );
    }
    const c = make();
    const d = make();
    expect(c.step(0.1, { moving: true, speed: 1 })).not.toEqual(
      d.step(0.1, { moving: true, speed: 4 }),
    );
  });
});
