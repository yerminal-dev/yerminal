import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import { ORBIT_HUB_SIZE } from "../../../src/features/terminal/orbit/orbitTypes";
import type { OrbitFrame, OrbitNode, OrbitPoint, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";

const NORMAL = { width: 224, height: 130 };
const COMPACT = { width: 164, height: 103 };
const CORE = 66;
const DT = 1 / 60;
const MAX_RETURN_STEPS = 180; // 3 s at 60 fps
const MAX_START_STEPS = 6; // 100 ms at 60 fps
const OTHER_STEP_CAP = 3.01;

function groupedScene(groups: number, perGroup: number): OrbitNode[] {
  const nodes: OrbitNode[] = [];
  for (let g = 0; g < groups; g += 1) {
    for (let i = 0; i < perGroup; i += 1) {
      nodes.push({ id: `g${g}-${i}`, satellite: false, size: NORMAL, groupId: `g${g}` });
    }
  }
  return nodes;
}

function sizeOf(node: OrbitNode, frame: OrbitFrame): OrbitSize {
  return frame.compact && !node.satellite ? COMPACT : node.size;
}

function assertArrivedFrame(frame: OrbitFrame, nodes: readonly OrbitNode[], tolerance = 0.5): void {
  const scale = frame.scale;
  const rects = nodes.map((node) => {
    const p = frame.points[node.id] as OrbitPoint;
    const s = sizeOf(node, frame);
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    return { node, x: p.x, y: p.y, hw: (s.width * scale) / 2, hh: (s.height * scale) / 2 };
  });
  const hubs = Object.entries(frame.hubs).map(([id, p]) => ({
    id, x: p.x, y: p.y, hw: (ORBIT_HUB_SIZE.width * scale) / 2, hh: (ORBIT_HUB_SIZE.height * scale) / 2,
  }));
  const all = [
    ...rects.map((r) => ({ id: r.node.id, x: r.x, y: r.y, hw: r.hw, hh: r.hh, node: r.node })),
    ...hubs.map((h) => ({ id: `hub:${h.id}`, x: h.x, y: h.y, hw: h.hw, hh: h.hh, node: undefined })),
  ];
  for (let i = 0; i < all.length; i += 1) {
    const a = all[i]!;
    expect(a.x - a.hw, `${a.id} left`).toBeGreaterThanOrEqual(-tolerance);
    expect(a.x + a.hw, `${a.id} right`).toBeLessThanOrEqual(frame.content.width + tolerance);
    expect(a.y - a.hh, `${a.id} top`).toBeGreaterThanOrEqual(-tolerance);
    expect(a.y + a.hh, `${a.id} bottom`).toBeLessThanOrEqual(frame.content.height + tolerance);
    const coreOv = Math.min(a.hw + CORE - Math.abs(a.x - frame.core.x), a.hh + CORE - Math.abs(a.y - frame.core.y));
    expect(coreOv, `${a.id} core`).toBeLessThanOrEqual(tolerance);
    const ctrlOv = Math.min(336 - (a.x - a.hw), 60 - (a.y - a.hh));
    expect(ctrlOv, `${a.id} controls`).toBeLessThanOrEqual(tolerance);
    for (let j = i + 1; j < all.length; j += 1) {
      const b = all[j]!;
      const ov = Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y));
      expect(ov, `${a.id} vs ${b.id}`).toBeLessThanOrEqual(tolerance);
    }
    if (a.node && !a.node.satellite && hubs.length > 1) {
      const own = hubs.find((h) => h.id === (a.node!.groupId ?? ""))!;
      const ownDist = Math.hypot(a.x - own.x, a.y - own.y);
      for (const other of hubs) {
        if (other.id !== own.id) expect(ownDist, `${a.id} ownership`).toBeLessThan(Math.hypot(a.x - other.x, a.y - other.y));
      }
    }
  }
}

function dropAndVerify(
  nodes: OrbitNode[],
  stage: OrbitSize,
  dragId: string,
  dropPoint: (frame: OrbitFrame) => OrbitPoint,
  moving = true,
  checkNoTeleport = true,
): { frame: OrbitFrame; steps: number; startedAt: number; maxJump: number } {
  const engine = createOrbitEngine();
  engine.setStage(stage);
  engine.setNodes(nodes);
  const f0 = engine.step(0, { moving, speed: 1 });
  const target = dropPoint(f0);
  const home = f0.points[dragId] as OrbitPoint;
  engine.setDrag({ id: dragId, point: target });
  const fd = engine.step(DT, { moving, speed: 1 });
  const start = fd.points[dragId] as OrbitPoint;
  engine.setDrag(null);
  const initialDist = Math.hypot(home.x - start.x, home.y - start.y);

  let prev = fd;
  let frame = fd;
  let startedAt = -1;
  let maxJump = 0;
  let steps = 0;
  while (engine.settling() && steps < MAX_RETURN_STEPS) {
    frame = engine.step(DT, { moving, speed: 1 });
    steps += 1;
    const p = frame.points[dragId] as OrbitPoint;
    const q = prev.points[dragId] as OrbitPoint;
    const jump = Math.hypot(p.x - q.x, p.y - q.y);
    if (jump > maxJump) maxJump = jump;
    if (startedAt < 0 && Math.hypot(p.x - start.x, p.y - start.y) > 1) startedAt = steps;
    for (const node of nodes) {
      if (node.id === dragId) continue;
      const a = prev.points[node.id] as OrbitPoint;
      const b = frame.points[node.id] as OrbitPoint;
      expect(Math.hypot(b.x - a.x, b.y - a.y), `${node.id} step cap at frame ${steps}`).toBeLessThanOrEqual(OTHER_STEP_CAP);
    }
    prev = frame;
  }
  expect(engine.settling(), `settled within ${MAX_RETURN_STEPS} frames`).toBe(false);
  if (initialDist > 10) {
    expect(startedAt, "started moving within 100 ms").toBeGreaterThan(0);
    expect(startedAt, "started moving within 100 ms").toBeLessThanOrEqual(MAX_START_STEPS);
    if (checkNoTeleport) {
      expect(maxJump, "did not teleport on release").toBeLessThan(initialDist * 0.5);
    }
  }
  assertArrivedFrame(frame, nodes);
  return { frame, steps, startedAt, maxJump };
}

describe("orbit engine immediate drop return", () => {
  const stage = { width: 960, height: 790 };
  const twelve = groupedScene(4, 3);

  const dropPoints: { name: string; point: (f: OrbitFrame) => OrbitPoint }[] = [
    { name: "a foreign card", point: (f) => ({ ...(f.points["g2-0"] as OrbitPoint) }) },
    { name: "a foreign hub", point: (f) => ({ ...(f.hubs.g2 as OrbitPoint) }) },
    { name: "the core", point: (f) => ({ ...f.core }) },
    { name: "the top-left corner", point: () => ({ x: 0, y: 0 }) },
    { name: "the top-right corner", point: () => ({ x: stage.width, y: 0 }) },
    { name: "the bottom-left corner", point: () => ({ x: 0, y: stage.height }) },
    { name: "the bottom-right corner", point: () => ({ x: stage.width, y: stage.height }) },
    { name: "the top edge", point: () => ({ x: stage.width / 2, y: 0 }) },
    { name: "the bottom edge", point: () => ({ x: stage.width / 2, y: stage.height }) },
    { name: "the left edge", point: () => ({ x: 0, y: stage.height / 2 }) },
    { name: "the right edge", point: () => ({ x: stage.width, y: stage.height / 2 }) },
  ];

  for (const dp of dropPoints) {
    it(`returns within 3 s without teleporting when dropped over ${dp.name}`, () => {
      dropAndVerify(twelve, stage, "g0-0", dp.point, true);
    });
  }

  it("returns within 3 s while paused when dropped over a foreign card and a foreign hub", () => {
    dropAndVerify(twelve, stage, "g0-0", (f) => ({ ...(f.points["g2-0"] as OrbitPoint) }), false);
    dropAndVerify(twelve, stage, "g0-0", (f) => ({ ...(f.hubs.g2 as OrbitPoint) }), false);
  });

  it("snaps to its group immediately with reduced motion", () => {
    const engine = createOrbitEngine();
    engine.setStage(stage);
    engine.setNodes(twelve);
    const f0 = engine.step(0, { moving: false, speed: 1 });
    const foreign = f0.points["g2-0"] as OrbitPoint;
    engine.setDrag({ id: "g0-0", point: { x: foreign.x, y: foreign.y } });
    engine.step(DT, { moving: false, speed: 1 });
    engine.setDrag(null);
    const frame = engine.step(60, { moving: false, speed: 1 });
    expect(engine.settling()).toBe(false);
    assertArrivedFrame(frame, twelve);
  });

  it("handles a second drag of the same card during return", () => {
    const engine = createOrbitEngine();
    engine.setStage(stage);
    engine.setNodes(twelve);
    const f0 = engine.step(0, { moving: true, speed: 1 });
    const foreignA = f0.points["g2-0"] as OrbitPoint;
    const corner = { x: stage.width, y: 0 };
    engine.setDrag({ id: "g0-0", point: foreignA });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 10; i += 1) engine.step(DT, { moving: true, speed: 1 });
    expect(engine.settling()).toBe(true);

    engine.setDrag({ id: "g0-0", point: corner });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    let frame = f0;
    let steps = 0;
    while (engine.settling() && steps < MAX_RETURN_STEPS) {
      frame = engine.step(DT, { moving: true, speed: 1 });
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertArrivedFrame(frame, twelve);
  });

  it("handles dragging a second card during the first card's return", () => {
    const engine = createOrbitEngine();
    engine.setStage(stage);
    engine.setNodes(twelve);
    const f0 = engine.step(0, { moving: true, speed: 1 });
    const foreign = f0.points["g2-0"] as OrbitPoint;
    engine.setDrag({ id: "g0-0", point: foreign });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 5; i += 1) engine.step(DT, { moving: true, speed: 1 });
    // Drag g1-0 onto g0-0's home slot and release
    const g0Home = f0.points["g0-0"] as OrbitPoint;
    engine.setDrag({ id: "g1-0", point: g0Home });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    let frame = f0;
    let steps = 0;
    while (engine.settling() && steps < MAX_RETURN_STEPS) {
      frame = engine.step(DT, { moving: true, speed: 1 });
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertArrivedFrame(frame, twelve);
  });

  it("handles stage resize during return", () => {
    const engine = createOrbitEngine();
    engine.setStage(stage);
    engine.setNodes(twelve);
    const f0 = engine.step(0, { moving: true, speed: 1 });
    engine.setDrag({ id: "g0-0", point: { ...(f0.points["g2-0"] as OrbitPoint) } });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 10; i += 1) engine.step(DT, { moving: true, speed: 1 });
    engine.setStage({ width: 1440, height: 800 });
    let frame = f0;
    let steps = 0;
    while (engine.settling() && steps < MAX_RETURN_STEPS) {
      frame = engine.step(DT, { moving: true, speed: 1 });
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertArrivedFrame(frame, twelve);
  });

  it("handles group removal during return", () => {
    const engine = createOrbitEngine();
    engine.setStage(stage);
    const twoGroups = groupedScene(2, 2);
    engine.setNodes(twoGroups);
    const f0 = engine.step(0, { moving: true, speed: 1 });
    engine.setDrag({ id: "g0-0", point: { ...(f0.points["g1-0"] as OrbitPoint) } });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 8; i += 1) engine.step(DT, { moving: true, speed: 1 });
    // Remove g1 so only one group remains (no hubs)
    const remaining: OrbitNode[] = twoGroups
      .filter((n) => n.groupId === "g0")
      .map(({ groupId: _g, ...rest }) => rest);
    engine.setNodes(remaining);
    let frame = f0;
    let steps = 0;
    while (engine.settling() && steps < MAX_RETURN_STEPS) {
      frame = engine.step(DT, { moving: true, speed: 1 });
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    expect(frame.hubs).toEqual({});
    assertArrivedFrame(frame, remaining);
  });

  it("handles removing a foreign group while keeping other hubs during return", () => {
    const engine = createOrbitEngine();
    engine.setStage(stage);
    const threeGroups = groupedScene(3, 2);
    engine.setNodes(threeGroups);
    const f0 = engine.step(0, { moving: true, speed: 1 });
    engine.setDrag({ id: "g0-0", point: { ...(f0.points["g2-0"] as OrbitPoint) } });
    engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 8; i += 1) engine.step(DT, { moving: true, speed: 1 });
    const remaining = threeGroups.filter((n) => n.groupId !== "g2");
    engine.setNodes(remaining);
    let frame = f0;
    let steps = 0;
    while (engine.settling() && steps < MAX_RETURN_STEPS) {
      frame = engine.step(DT, { moving: true, speed: 1 });
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertArrivedFrame(frame, remaining);
  });

  it("works for 1, 4, 12, and 40 cards", () => {
    // 1 card (no hubs)
    dropAndVerify([{ id: "solo", satellite: false, size: NORMAL }], stage, "solo", () => ({ x: 50, y: 50 }), true);
    // 4 cards (2x2)
    dropAndVerify(groupedScene(2, 2), stage, "g0-0", (f) => ({ ...(f.points["g1-0"] as OrbitPoint) }), true);
    // 12 cards (4x3)
    dropAndVerify(groupedScene(4, 3), stage, "g0-0", (f) => ({ ...(f.points["g2-0"] as OrbitPoint) }), true);
    // 40 cards (4x10)
    dropAndVerify(groupedScene(4, 10), stage, "g0-0", (f) => ({ ...(f.points["g2-0"] as OrbitPoint) }), true);
  });
});
