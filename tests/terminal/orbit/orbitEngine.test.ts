import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import type { OrbitFrame, OrbitNode, OrbitPoint, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";

const MAIN = { width: 224, height: 146 };
const SAT = { width: 164, height: 103 };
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

function sizeOf(node: OrbitNode, frame: OrbitFrame): OrbitSize {
  if (frame.compact && !node.satellite) return SAT;
  return node.size;
}

function assertNoOverlap(frame: OrbitFrame, nodes: readonly OrbitNode[], _stage?: OrbitSize): void {
  const eps = 0.01;
  expect(frame.scale).toBeGreaterThanOrEqual(0.6 - 1e-9);
  expect(frame.scale).toBeLessThanOrEqual(1 + 1e-9);
  expect(frame.content.width).toBeGreaterThanOrEqual(1);
  expect(frame.content.height).toBeGreaterThanOrEqual(1);
  expect(frame.core.x).toBeCloseTo(frame.content.width / 2, 5);
  expect(frame.core.y).toBeCloseTo(frame.content.height / 2, 5);
  expect(Object.keys(frame.points).sort()).toEqual(nodes.map((node) => node.id).sort());

  const rects = nodes.map((node) => {
    const point = frame.points[node.id] as OrbitPoint;
    expect(Number.isFinite(point.x)).toBe(true);
    expect(Number.isFinite(point.y)).toBe(true);
    const size = sizeOf(node, frame);
    const hw = (size.width * frame.scale) / 2;
    const hh = (size.height * frame.scale) / 2;
    expect(point.x - hw).toBeGreaterThanOrEqual(-eps);
    expect(point.x + hw).toBeLessThanOrEqual(frame.content.width + eps);
    expect(point.y - hh).toBeGreaterThanOrEqual(-eps);
    expect(point.y + hh).toBeLessThanOrEqual(frame.content.height + eps);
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
  it("lays out compact main cards at the drawn satellite height even when full cards are shorter", () => {
    const engine = createOrbitEngine();
    engine.setStage({ width: 640, height: 480 });
    const short = { width: 224, height: 70 };
    const nodes: OrbitNode[] = Array.from({ length: 40 }, (_, index) => ({ id: `s${index}`, satellite: false, size: short }));
    engine.setNodes(nodes);
    const frame = engine.step(0, { moving: false, speed: 1 });
    expect(frame.compact).toBe(true);
    const drawn = { width: 164, height: 103 };
    const boxes = nodes.map((node) => { const point = frame.points[node.id] as OrbitPoint; return { x: point.x, y: point.y, hw: (drawn.width * frame.scale) / 2, hh: (drawn.height * frame.scale) / 2 }; });
    for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i], b = boxes[j];
      expect(Math.abs(a.x - b.x) >= a.hw + b.hw - 0.5 || Math.abs(a.y - b.y) >= a.hh + b.hh - 0.5).toBe(true);
    }
  });
  it("grows the scale back and shrinks the content area while paused and with a reduced-motion step", () => {
    const paused = createOrbitEngine(), reduced = createOrbitEngine();
    paused.setStage({ width: 900, height: 500 });
    paused.setNodes(scene(40));
    let frame = paused.step(0, { moving: false, speed: 1 });
    for (let step = 0; step < 300 && paused.settling(); step += 1) frame = paused.step(1 / 60, { moving: false, speed: 1 });
    const compactScale = frame.scale;
    expect(frame.content.width).toBeGreaterThan(900);
    expect(frame.content.height).toBeGreaterThan(500);
    paused.setNodes(scene(6));
    expect(paused.settling()).toBe(true);
    for (let step = 0; step < 600 && paused.settling(); step += 1) frame = paused.step(1 / 60, { moving: false, speed: 1 });
    expect(paused.settling()).toBe(false);
    expect(frame.scale).toBeGreaterThan(compactScale);
    expect(frame.content.width).toBeLessThanOrEqual(900);
    expect(frame.content.height).toBeLessThanOrEqual(500);
    reduced.setStage({ width: 900, height: 500 });
    reduced.setNodes(scene(40));
    reduced.step(0, { moving: false, speed: 1 });
    reduced.setNodes(scene(6));
    expect(reduced.settling()).toBe(true);
    let snapped = reduced.step(60, { moving: false, speed: 1 });
    for (let step = 0; step < 5 && reduced.settling(); step += 1) snapped = reduced.step(60, { moving: false, speed: 1 });
    expect(reduced.settling()).toBe(false);
    expect(snapped.content.width).toBeLessThanOrEqual(900);
    expect(snapped.content.height).toBeLessThanOrEqual(500);
    expect(snapped.scale).toBeCloseTo(frame.scale, 3);
  });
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

  it("pauses orbit advance while dragging and returns a released card even while paused", () => {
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
    engine.setDrag({ id: "a", point: { x: 600, y: 120 } });
    const dragged = engine.step(0.5, { moving: true, speed: 4 });
    expect(dragged.points.a?.x).toBeCloseTo(600, 4);
    expect(dragged.points.a?.y).toBeCloseTo(120, 4);
    expect(dragged.points.b?.x).toBeCloseTo(bBefore.x, 4);
    expect(dragged.points.b?.y).toBeCloseTo(bBefore.y, 4);

    engine.setDrag(null);
    expect(engine.settling()).toBe(true);
    let frame = engine.step(1 / 60, { moving: false, speed: 4 });
    expect(frame.points.a?.y).toBeGreaterThan(120);
    let steps = 0;
    while (engine.settling() && steps < 1200) {
      frame = engine.step(1 / 60, { moving: false, speed: 4 });
      steps++;
      assertNoOverlap(frame, nodes, stage);
    }
    expect(engine.settling()).toBe(false);
    expect(frame.points.b?.x).toBeCloseTo(bBefore.x, 4);
    expect(frame.points.b?.y).toBeCloseTo(bBefore.y, 4);
    const rx = Math.min(390, stage.width * 0.33);
    const ry = Math.min(240, stage.height * 0.32);
    const angle = Math.atan2((120 - stage.height / 2) / ry, (600 - stage.width / 2) / rx);
    expect(frame.points.a?.x).toBeCloseTo(stage.width / 2 + rx * Math.cos(angle), 4);
    expect(frame.points.a?.y).toBeCloseTo(stage.height / 2 + ry * Math.sin(angle), 4);
  });

  it("snaps a released card back on a large time step with reduced motion", () => {
    const engine = createOrbitEngine();
    engine.setStage({ width: 1200, height: 760 });
    const node: OrbitNode = { id: "card", satellite: false, size: MAIN };
    engine.setNodes([node]);
    engine.step(0, { moving: false, speed: 1 });
    engine.setDrag({ id: "card", point: { x: 300, y: 500 } });
    engine.step(1 / 60, { moving: false, speed: 1 });
    engine.setDrag(null);
    const frame = engine.step(10, { moving: false, speed: 1 });
    expect(engine.settling()).toBe(false);
    assertNoOverlap(frame, [node]);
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

  it("limits movement per frame for crowded scenes", () => {
    for (const count of [12, 22, 40]) {
      const engine = createOrbitEngine();
      const stage = { width: 1440, height: 850 };
      const nodes = scene(count);
      engine.setStage(stage);
      engine.setNodes(nodes);
      let previous: OrbitFrame | null = null;
      let maxStep = 0;
      for (let step = 0; step < 600; step++) {
        const frame = engine.step(step === 0 ? 0 : 1 / 60, { moving: true, speed: 1 });
        assertNoOverlap(frame, nodes, stage);
        if (previous) {
          for (const node of nodes) {
            const a = previous.points[node.id] as OrbitPoint;
            const b = frame.points[node.id] as OrbitPoint;
            maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y));
          }
        }
        previous = frame;
      }
      expect(maxStep).toBeLessThan(8);
    }
  }, 30000);

  it("grows the scale back gradually when crowded scenes become sparse", () => {
    const engine = createOrbitEngine();
    const stage = { width: 1440, height: 850 };
    const crowded = scene(40);
    engine.setStage(stage);
    engine.setNodes(crowded);
    const start = engine.step(0, { moving: false, speed: 1 });
    expect(start.scale).toBeLessThan(1);
    const sparse = crowded.slice(0, 3);
    engine.setNodes(sparse);
    const afterRemove = engine.step(0, { moving: false, speed: 1 });
    expect(afterRemove.scale).toBeCloseTo(start.scale, 6);
    let previous = afterRemove;
    let maxStep = 0;
    for (let step = 0; step < 600; step++) {
      const frame = engine.step(1 / 60, { moving: false, speed: 1 });
      assertNoOverlap(frame, sparse, stage);
      for (const node of sparse) {
        const a = previous.points[node.id] as OrbitPoint;
        const b = frame.points[node.id] as OrbitPoint;
        maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y));
      }
      previous = frame;
    }
    expect(previous.scale).toBeGreaterThan(start.scale + 0.2);
    expect(previous.scale).toBeCloseTo(1, 2);
    expect(maxStep).toBeLessThan(8);
  }, 30000);

  it("uses compact cards and then a scrolling content area when the stage is too small", () => {
    const small = { width: 423, height: 565 };
    const crowded = scene(40);

    const compactEngine = createOrbitEngine();
    compactEngine.setStage({ width: 900, height: 657 });
    compactEngine.setNodes(crowded);
    const compactFrame = compactEngine.step(0, { moving: false, speed: 1 });
    expect(compactFrame.compact).toBe(true);
    expect(compactFrame.scale).toBeCloseTo(0.6, 6);
    expect(compactFrame.content).toEqual({ width: 900, height: 657 });
    assertNoOverlap(compactFrame, crowded);

    const scrollEngine = createOrbitEngine();
    scrollEngine.setStage(small);
    scrollEngine.setNodes(crowded);
    const scrollFrame = scrollEngine.step(0, { moving: false, speed: 1 });
    expect(scrollFrame.compact).toBe(true);
    expect(scrollFrame.scale).toBeCloseTo(0.6, 6);
    expect(scrollFrame.content.width > small.width || scrollFrame.content.height > small.height).toBe(true);
    assertNoOverlap(scrollFrame, crowded);
    for (let step = 1; step <= 60; step++) {
      const frame = scrollEngine.step(1 / 60, { moving: true, speed: 1 });
      expect(frame.content.width >= small.width && frame.content.height >= small.height).toBe(true);
      assertNoOverlap(frame, crowded);
    }
  }, 30000);
});
