import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import { ORBIT_HUB_SIZE } from "../../../src/features/terminal/orbit/orbitTypes";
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
      }, 120_000);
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
  }, 120_000);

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
  }, 120_000);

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
  }, 120_000);
});


const TALL = { width: 224, height: 215 };
const HUB_STAGES: OrbitSize[] = [
  { width: 960, height: 560 },
  { width: 1440, height: 800 },
  { width: 1900, height: 980 },
];

type GroupSpec = { id?: string; main: number; satellites?: number; sizes?: readonly OrbitSize[] };

function hubScene(groups: readonly GroupSpec[]): OrbitNode[] {
  const nodes: OrbitNode[] = [];
  let count = 0;
  for (const group of groups) {
    const ids: string[] = [];
    for (let i = 0; i < group.main; i += 1) {
      const id = `n${count++}`;
      ids.push(id);
      nodes.push({
        id,
        satellite: false,
        size: group.sizes?.[i % group.sizes.length] ?? MAIN,
        ...(group.id !== undefined ? { groupId: group.id } : {}),
      });
    }
    for (let i = 0; i < (group.satellites ?? 0); i += 1) {
      const id = `n${count++}`;
      const parentId = ids[i % ids.length];
      nodes.push({
        id,
        parentId,
        satellite: true,
        size: SAT,
        ...(group.id !== undefined ? { groupId: group.id } : {}),
      });
    }
  }
  return nodes;
}

function expectedHubIds(nodes: readonly OrbitNode[]): string[] {
  if (!nodes.some((node) => node.groupId !== undefined)) return [];
  return [...new Set(nodes.map((node) => node.groupId ?? ""))].sort();
}

type HubOptions = { skipOwnership?: boolean; skipOwnershipFor?: string; skipOverlapFor?: string };

function assertHubFrame(frame: OrbitFrame, nodes: readonly OrbitNode[], options: HubOptions = {}): void {
  const tolerance = 0.5, eps = 1e-6, scale = frame.scale;
  expect(frame.scale).toBeGreaterThanOrEqual(0.6 - 1e-9);
  expect(frame.scale).toBeLessThanOrEqual(1 + 1e-9);
  expect(frame.content.width).toBeGreaterThan(0);
  expect(frame.content.height).toBeGreaterThan(0);
  expect(frame.core.x).toBeCloseTo(frame.content.width / 2, 5);
  expect(frame.core.y).toBeCloseTo(frame.content.height / 2, 5);
  expect(Object.keys(frame.points).sort()).toEqual(nodes.map((node) => node.id).sort());
  expect(Object.keys(frame.hubs).sort()).toEqual(expectedHubIds(nodes));

  const cardRects = nodes.map((node) => {
    const point = frame.points[node.id] as OrbitPoint;
    expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    const size = frame.compact && !node.satellite ? SAT : node.size;
    return { node, x: point.x, y: point.y, hw: (size.width * scale) / 2, hh: (size.height * scale) / 2 };
  });
  const hubs = Object.entries(frame.hubs).map(([id, point]) => {
    expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    return { id, x: point.x, y: point.y, hw: (ORBIT_HUB_SIZE.width * scale) / 2, hh: (ORBIT_HUB_SIZE.height * scale) / 2 };
  });
  expect(frame.rings.length).toBe(hubs.length > 0 ? 1 : frame.rings.length);

  let maxOverlap = -Infinity, maxBound = -Infinity, maxControls = -Infinity, maxOwnership = -Infinity;
  for (const a of cardRects) {
    const skipA = options.skipOverlapFor === a.node.id;
    maxBound = Math.max(maxBound, -a.x - a.hw, a.x + a.hw - frame.content.width, -a.y - a.hh, a.y + a.hh - frame.content.height);
    if (!skipA) {
      maxOverlap = Math.max(maxOverlap, Math.min(a.hw + CORE_HALF - Math.abs(a.x - frame.core.x), a.hh + CORE_HALF - Math.abs(a.y - frame.core.y)));
      maxControls = Math.max(maxControls, Math.min(336 - (a.x - a.hw), 60 - (a.y - a.hh)));
      for (const b of cardRects) {
        if (a === b || options.skipOverlapFor === b.node.id) continue;
        maxOverlap = Math.max(maxOverlap, Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y)));
      }
      for (const hub of hubs) {
        maxOverlap = Math.max(maxOverlap, Math.min(a.hw + hub.hw - Math.abs(a.x - hub.x), a.hh + hub.hh - Math.abs(a.y - hub.y)));
      }
    }
    if (!options.skipOwnership && options.skipOwnershipFor !== a.node.id && !a.node.satellite && hubs.length > 1) {
      const own = hubs.find((hub) => hub.id === (a.node.groupId ?? ""));
      if (own) {
        const ownDistance = Math.hypot(a.x - own.x, a.y - own.y);
        for (const other of hubs) if (other.id !== own.id) {
          maxOwnership = Math.max(maxOwnership, ownDistance - Math.hypot(a.x - other.x, a.y - other.y));
        }
      }
    }
  }
  for (const a of hubs) {
    maxBound = Math.max(maxBound, -a.x - a.hw - 4, a.x + a.hw + 4 - frame.content.width, -a.y - a.hh - 4, a.y + a.hh + 4 - frame.content.height);
    maxOverlap = Math.max(maxOverlap, Math.min(a.hw + CORE_HALF - Math.abs(a.x - frame.core.x), a.hh + CORE_HALF - Math.abs(a.y - frame.core.y)));
    maxControls = Math.max(maxControls, Math.min(336 - (a.x - a.hw), 60 - (a.y - a.hh)));
    for (const b of hubs) if (a !== b) {
      maxOverlap = Math.max(maxOverlap, Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y)));
    }
  }
  expect(maxOverlap).toBeLessThanOrEqual(tolerance + eps);
  expect(maxBound).toBeLessThanOrEqual(tolerance + eps);
  expect(maxControls).toBeLessThanOrEqual(tolerance + eps);
  if (!options.skipOwnership && hubs.length > 1) expect(maxOwnership).toBeLessThan(0);
}

function runHubSimulation(nodes: OrbitNode[], stage: OrbitSize, options: { moving?: boolean; dt?: number; steps?: number; checkStep?: boolean } = {}) {
  const engine = createOrbitEngine();
  engine.setStage(stage);
  engine.setNodes(nodes);
  const moving = options.moving ?? true, dt = options.dt ?? 0.25, steps = options.steps ?? Math.round(30 / dt);
  let frame = engine.step(0, { moving, speed: 1 });
  assertHubFrame(frame, nodes);
  let maxStep = 0;
  const limit = 3 * Math.max(1, dt * 60) + 2;
  for (let i = 0; i < steps; i += 1) {
    const previous = frame;
    frame = engine.step(dt, { moving, speed: 1 });
    assertHubFrame(frame, nodes);
    if (dt > 0) {
      for (const node of nodes) {
        const a = previous.points[node.id] as OrbitPoint, b = frame.points[node.id] as OrbitPoint;
        maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y));
      }
      for (const id of Object.keys(frame.hubs)) {
        const a = previous.hubs[id], b = frame.hubs[id];
        if (a && b) maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y));
      }
      if (options.checkStep !== false) expect(maxStep).toBeLessThanOrEqual(limit);
    }
  }
  return { engine, frame, maxStep };
}

describe("orbit engine hubs", () => {
  it("exposes the shared hub box size", () => {
    expect(ORBIT_HUB_SIZE).toEqual({ width: 132, height: 84 });
  });

  it("matches the sequence recorded before hubs for eight ungrouped cards", () => {
    const engine = createOrbitEngine();
    const nodes: OrbitNode[] = Array.from({ length: 8 }, (_, index) => ({ id: `n${index}`, satellite: false, size: MAIN }));
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(nodes);
    const frames: Omit<OrbitFrame, "hubs">[] = [];
    for (let step = 0; step < 151; step += 1) {
      if (step === 60) engine.setDrag({ id: "n2", point: { x: 980, y: 210 } });
      if (step === 80) engine.setDrag(null);
      const frame = engine.step(step === 0 ? 0 : 1 / 30, { moving: true, speed: 1 });
      expect(frame.hubs).toEqual({});
      const { hubs: _hubs, ...rest } = frame;
      frames.push(rest);
    }
    expect(createHash("sha256").update(JSON.stringify(frames)).digest("hex")).toBe(
      "adf7d340b8c0d8c08cdf6fccc3c2f0c40825c611d9f6578357aa7ab168bc265c",
    );
  });

  const cases: { name: string; nodes: OrbitNode[] }[] = [
    { name: "two groups with one card each", nodes: hubScene([{ id: "g0", main: 1 }, { id: "g1", main: 1 }]) },
    { name: "two groups with four and two cards and satellites", nodes: hubScene([{ id: "g0", main: 4, satellites: 2 }, { id: "g1", main: 2, satellites: 1 }]) },
    { name: "five groups with one to nine cards", nodes: hubScene([1, 3, 5, 7, 9].map((main, index) => ({ id: `g${index}`, main }))) },
    { name: "one group of twenty next to one card", nodes: hubScene([{ id: "g0", main: 20 }, { id: "g1", main: 1 }]) },
    { name: "ten groups with one card", nodes: hubScene(Array.from({ length: 10 }, (_, index) => ({ id: `g${index}`, main: 1 }))) },
    { name: "forty cards in four groups", nodes: hubScene([10, 10, 10, 10].map((main, index) => ({ id: `g${index}`, main }))) },
    { name: "tall cards next to short ones", nodes: hubScene([{ id: "g0", main: 3, sizes: [TALL, MAIN, TALL] }, { id: "g1", main: 3, sizes: [MAIN, TALL, MAIN] }]) },
  ];

  for (const stage of HUB_STAGES) {
    for (const testCase of cases) {
      it(`keeps ${testCase.name} valid over 30 seconds at ${stage.width}x${stage.height}`, () => {
        runHubSimulation(testCase.nodes, stage);
      }, 120_000);
    }

    it(`keeps paused groups valid over 30 seconds at ${stage.width}x${stage.height}`, () => {
      const nodes = hubScene([2, 4, 6].map((main, index) => ({ id: `g${index}`, main })));
      const { engine } = runHubSimulation(nodes, stage, { moving: false });
      expect(engine.settling()).toBe(false);
    }, 120_000);

    it(`handles dt zero at ${stage.width}x${stage.height}`, () => {
      const nodes = hubScene([{ id: "g0", main: 2 }, { id: "g1", main: 3 }]);
      const engine = createOrbitEngine();
      engine.setStage(stage);
      engine.setNodes(nodes);
      const first = engine.step(0, { moving: true, speed: 1 });
      assertHubFrame(first, nodes);
      for (let i = 0; i < 60; i += 1) {
        const frame = engine.step(0, { moving: true, speed: 1 });
        expect(frame).toEqual(first);
      }
    });

    it(`handles large dt at ${stage.width}x${stage.height}`, () => {
      const nodes = hubScene([{ id: "g0", main: 4 }, { id: "g1", main: 2 }]);
      const engine = createOrbitEngine();
      engine.setStage(stage);
      engine.setNodes(nodes);
      let frame = engine.step(0, { moving: true, speed: 1 });
      assertHubFrame(frame, nodes);
      for (let i = 0; i < 6; i += 1) {
        frame = engine.step(5, { moving: true, speed: 4 });
        assertHubFrame(frame, nodes);
      }
      for (let i = 0; i < 4; i += 1) {
        frame = engine.step(60, { moving: false, speed: 1 });
        assertHubFrame(frame, nodes);
      }
      expect(engine.settling()).toBe(false);
    }, 120_000);

    it(`handles a zero-sized stage at ${stage.width}x${stage.height}`, () => {
      const nodes = hubScene([{ id: "g0", main: 2 }, { id: "g1", main: 2 }]);
      const engine = createOrbitEngine();
      engine.setStage({ width: 0, height: 0 });
      engine.setNodes(nodes);
      let frame = engine.step(0, { moving: true, speed: 1 });
      assertHubFrame(frame, nodes);
      for (let i = 0; i < 60; i += 1) {
        frame = engine.step(0.5, { moving: true, speed: 1 });
        assertHubFrame(frame, nodes);
      }
    }, 120_000);

    it(`drags a card over a foreign hub and returns it at ${stage.width}x${stage.height}`, () => {
      const nodes = hubScene([{ id: "g0", main: 4 }, { id: "g1", main: 4 }]);
      const engine = createOrbitEngine();
      engine.setStage(stage);
      engine.setNodes(nodes);
      let frame = engine.step(0, { moving: true, speed: 1 });
      assertHubFrame(frame, nodes);
      const initialOwn = frame.hubs.g0 as OrbitPoint;
      const initialPin = frame.points.n0 as OrbitPoint;
      const initialOwnDistance = Math.hypot(initialPin.x - initialOwn.x, initialPin.y - initialOwn.y);
      const foreign = frame.hubs.g1 as OrbitPoint;
      engine.setDrag({ id: "n0", point: { x: foreign.x, y: foreign.y } });
      frame = engine.step(1 / 60, { moving: true, speed: 1 });
      expect(frame.points.n0?.x).toBeCloseTo(foreign.x, 3);
      expect(frame.points.n0?.y).toBeCloseTo(foreign.y, 3);
      const initialDropDist = Math.hypot(initialPin.x - foreign.x, initialPin.y - foreign.y);
      engine.setDrag(null);
      let maxOtherStep = 0, maxReturnJump = 0, steps = 0;
      let previous = frame;
      while (engine.settling() && steps < 180) {
        frame = engine.step(1 / 60, { moving: false, speed: 1 });
        assertHubFrame(frame, nodes, { skipOverlapFor: "n0", skipOwnershipFor: "n0" });
        const pa = previous.points.n0 as OrbitPoint, pb = frame.points.n0 as OrbitPoint;
        maxReturnJump = Math.max(maxReturnJump, Math.hypot(pb.x - pa.x, pb.y - pa.y));
        for (const node of nodes) {
          if (node.id === "n0") continue;
          const a = previous.points[node.id] as OrbitPoint, b = frame.points[node.id] as OrbitPoint;
          maxOtherStep = Math.max(maxOtherStep, Math.hypot(b.x - a.x, b.y - a.y));
        }
        previous = frame;
        steps += 1;
      }
      expect(engine.settling()).toBe(false);
      assertHubFrame(frame, nodes);
      expect(maxReturnJump).toBeLessThan(initialDropDist * 0.5);
      expect(maxOtherStep).toBeLessThanOrEqual(3.01);
      const point = frame.points.n0 as OrbitPoint, own = frame.hubs.g0 as OrbitPoint, other = frame.hubs.g1 as OrbitPoint;
      expect(Math.hypot(point.x - own.x, point.y - own.y)).toBeCloseTo(initialOwnDistance, 1);
      expect(Math.hypot(point.x - own.x, point.y - own.y)).toBeLessThan(Math.hypot(point.x - other.x, point.y - other.y));
    }, 120_000);
  }
});

describe("orbit engine hub group changes", () => {
  function settle(engine: ReturnType<typeof createOrbitEngine>, nodes: OrbitNode[], previous: OrbitFrame, options: { moving?: boolean; skipOverlapFor?: string } = {}) {
    let frame = previous, maxHubStep = 0, maxCardStep = 0, steps = 0;
    while (engine.settling() && steps < 1200) {
      frame = engine.step(1 / 60, { moving: options.moving ?? false, speed: 1 });
      assertHubFrame(frame, nodes, options.skipOverlapFor ? { skipOwnershipFor: options.skipOverlapFor, skipOverlapFor: options.skipOverlapFor } : { skipOwnership: true });
      for (const [id, point] of Object.entries(frame.hubs)) {
        const before = previous.hubs[id];
        if (before) maxHubStep = Math.max(maxHubStep, Math.hypot(point.x - before.x, point.y - before.y));
      }
      for (const node of nodes) {
        const before = previous.points[node.id], after = frame.points[node.id];
        if (before && after) maxCardStep = Math.max(maxCardStep, Math.hypot(after.x - before.x, after.y - before.y));
      }
      previous = frame;
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertHubFrame(frame, nodes);
    return { frame, maxHubStep, maxCardStep };
  }

  it("eases a new group in and moves the other hubs to their new slots without jumping", () => {
    const engine = createOrbitEngine(), base = hubScene([{ id: "g0", main: 2 }, { id: "g1", main: 2 }]);
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(base);
    let frame = engine.step(0, { moving: false, speed: 1 });
    assertHubFrame(frame, base);
    const added = [...base, { id: "n4", satellite: false, size: MAIN, groupId: "g2" }];
    engine.setNodes(added);
    const settled = settle(engine, added, frame);
    expect(Object.keys(settled.frame.hubs).sort()).toEqual(["g0", "g1", "g2"]);
    expect(settled.maxHubStep).toBeLessThanOrEqual(3.01);
    expect(settled.frame.hubs).not.toEqual(frame.hubs);
  });

  it("reassigns a card to another group without reordering hubs", () => {
    const engine = createOrbitEngine(), base = hubScene([{ id: "g0", main: 2 }, { id: "g1", main: 2 }, { id: "g2", main: 2 }]);
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(base);
    let frame = engine.step(0, { moving: false, speed: 1 });
    const changed = base.map((node) => (node.id === "n0" ? { ...node, groupId: "g1" } : node));
    engine.setNodes(changed);
    const settled = settle(engine, changed, frame, { skipOverlapFor: "n0" });
    expect(Object.keys(settled.frame.hubs)).toEqual(["g0", "g1", "g2"]);
    expect(settled.maxHubStep).toBeLessThanOrEqual(3.01);
    expect(settled.maxCardStep).toBeLessThanOrEqual(8);
    frame = settled.frame;
    const ungrouped = [...changed, { id: "u0", satellite: false, size: MAIN }];
    engine.setNodes(ungrouped);
    const withUngrouped = settle(engine, ungrouped, frame);
    expect(Object.keys(withUngrouped.frame.hubs)).toEqual(["g0", "g1", "g2", ""]);
    const withoutG2 = ungrouped.filter((node) => node.groupId !== "g2");
    engine.setNodes(withoutG2);
    const removed = settle(engine, withoutG2, withUngrouped.frame);
    expect(Object.keys(removed.frame.hubs).sort()).toEqual(["", "g0", "g1"]);
    expect(removed.maxHubStep).toBeLessThanOrEqual(3.01);
  });

  it("returns to ungrouped layout when every groupId disappears", () => {
    const engine = createOrbitEngine(), base = hubScene([{ id: "g0", main: 2 }, { id: "g1", main: 2 }]);
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(base);
    let frame = engine.step(0, { moving: false, speed: 1 });
    const ungrouped = base.map((node) => { const { groupId: _groupId, ...rest } = node; return rest; });
    engine.setNodes(ungrouped);
    const settled = settle(engine, ungrouped, frame);
    expect(settled.frame.hubs).toEqual({});
    expect(settled.frame.rings.length).toBeGreaterThan(0);
    expect(settled.maxCardStep).toBeLessThanOrEqual(8);
    frame = settled.frame;
    expect(frame.points.n0).toBeDefined();
  });

  it("moves a card to a new group around the hubs without sticking", () => {
    const engine = createOrbitEngine(), base = hubScene([{ id: "g0", main: 2 }, { id: "g1", main: 2 }]);
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(base);
    let frame = engine.step(0, { moving: false, speed: 1 });
    const changed = base.map((node) => (node.id === "n0" ? { ...node, groupId: "gNew" } : node));
    engine.setNodes(changed);
    const settled = settle(engine, changed, frame, { skipOverlapFor: "n0" });
    expect(Object.keys(settled.frame.hubs).sort()).toEqual(["g0", "g1", "gNew"]);
    expect(settled.maxCardStep).toBeLessThanOrEqual(8);
    frame = settled.frame;
    expect(frame.points.n0).toBeDefined();
  });
});
