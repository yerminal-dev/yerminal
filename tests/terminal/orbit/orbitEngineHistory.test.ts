import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import { ORBIT_HUB_SIZE } from "../../../src/features/terminal/orbit/orbitTypes";
import type { OrbitFrame, OrbitNode, OrbitPoint, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";

const NORMAL: OrbitSize = { width: 224, height: 130 };
const LATE_SHORT: OrbitSize = { width: 224, height: 105 };
const COMPACT: OrbitSize = { width: 164, height: 103 };
const SAT: OrbitSize = { width: 164, height: 103 };
const STAGE: OrbitSize = { width: 960, height: 790 };
const CORE = 66;
const SPEED = 0.055;
const DT = 1 / 60;
const MAX_SETTLE_FRAMES = 180;
const OTHER_CAP = 3.01;

function grouped(groups: number, per: number, size: OrbitSize = NORMAL): OrbitNode[] {
  const nodes: OrbitNode[] = [];
  for (let g = 0; g < groups; g += 1) {
    for (let i = 0; i < per; i += 1) {
      nodes.push({ id: `g${g}-${i}`, satellite: false, size, groupId: `g${g}` });
    }
  }
  return nodes;
}

function sizeOf(node: OrbitNode, frame: OrbitFrame): OrbitSize {
  return frame.compact && !node.satellite ? COMPACT : node.size;
}

function assertSettledValid(frame: OrbitFrame, nodes: readonly OrbitNode[], tolerance = 0.5): void {
  const s = frame.scale;
  const rects = nodes.map((node) => {
    const p = frame.points[node.id] as OrbitPoint;
    const sz = sizeOf(node, frame);
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    return { node, x: p.x, y: p.y, hw: (sz.width * s) / 2, hh: (sz.height * s) / 2 };
  });
  const hubs = Object.entries(frame.hubs).map(([id, p]) => ({
    id, x: p.x, y: p.y, hw: (ORBIT_HUB_SIZE.width * s) / 2, hh: (ORBIT_HUB_SIZE.height * s) / 2,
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
        if (other.id !== own.id) {
          expect(ownDist, `${a.id} nearer to ${own.id} than ${other.id}`).toBeLessThan(Math.hypot(a.x - other.x, a.y - other.y));
        }
      }
    }
  }
}

function settleWithin(engine: ReturnType<typeof createOrbitEngine>, nodes: readonly OrbitNode[], dt = DT, moving = true): OrbitFrame {
  let frame = engine.step(0, { moving, speed: 1 });
  let steps = 0;
  while (engine.settling() && steps < MAX_SETTLE_FRAMES) {
    frame = engine.step(dt, { moving, speed: 1 });
    steps += 1;
  }
  expect(engine.settling(), `settled within ${MAX_SETTLE_FRAMES} frames`).toBe(false);
  assertSettledValid(frame, nodes);
  return frame;
}

function verifyRevolution(engine: ReturnType<typeof createOrbitEngine>, nodes: readonly OrbitNode[], dt: number | readonly number[]): void {
  const total = (Math.PI * 2) / SPEED;
  let elapsed = 0, idx = 0;
  let prev = engine.step(0, { moving: true, speed: 1 });
  while (elapsed < total) {
    const stepDt = typeof dt === "number" ? dt : dt[idx++ % dt.length]!;
    const frame = engine.step(stepDt, { moving: true, speed: 1 });
    assertSettledValid(frame, nodes);
    const limit = 3 * Math.max(1, stepDt * 60) + 0.01;
    for (const node of nodes) {
      const a = prev.points[node.id] as OrbitPoint, b = frame.points[node.id] as OrbitPoint;
      expect(Math.hypot(b.x - a.x, b.y - a.y), `${node.id} step`).toBeLessThanOrEqual(limit);
    }
    for (const id of Object.keys(frame.hubs)) {
      const a = prev.hubs[id]!, b = frame.hubs[id]!;
      expect(Math.hypot(b.x - a.x, b.y - a.y), `hub:${id} step`).toBeLessThanOrEqual(limit);
    }
    prev = frame;
    elapsed += stepDt;
  }
}

describe("orbit engine group ownership and history independence", () => {
  it("keeps 4x3 cards with their own hubs when added one by one from no-hub group with late heights", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    let nodes: OrbitNode[] = [];
    for (let i = 0; i < 3; i += 1) {
      nodes = [...nodes, { id: `g0-${i}`, satellite: false, size: LATE_SHORT }];
      engine.setNodes(nodes);
      for (let f = 0; f < 18; f += 1) engine.step(DT, { moving: true, speed: 1 });
    }
    nodes = nodes.map((n) => ({ ...n, groupId: "g0" }));
    for (let g = 1; g < 4; g += 1) {
      for (let i = 0; i < 3; i += 1) {
        nodes = [...nodes, { id: `g${g}-${i}`, satellite: false, size: LATE_SHORT, groupId: `g${g}` }];
        engine.setNodes(nodes);
        for (let f = 0; f < 18; f += 1) engine.step(DT, { moving: true, speed: 1 });
      }
    }
    nodes = nodes.map((n) => ({ ...n, size: NORMAL }));
    engine.setNodes(nodes);
    settleWithin(engine, nodes);
    verifyRevolution(engine, nodes, DT);
  }, 120_000);

  it("keeps 6x2 cards with their own hubs when added one by one", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    let nodes: OrbitNode[] = [];
    for (let g = 0; g < 6; g += 1) {
      for (let i = 0; i < 2; i += 1) {
        nodes = [...nodes, { id: `g${g}-${i}`, satellite: false, size: NORMAL, groupId: `g${g}` }];
        engine.setNodes(nodes);
        for (let f = 0; f < 15; f += 1) engine.step(DT, { moving: true, speed: 1 });
      }
    }
    settleWithin(engine, nodes);
    verifyRevolution(engine, nodes, DT);
  }, 120_000);

  it("transitions from one ungrouped group to two groups cleanly", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    const first: OrbitNode[] = [0, 1, 2].map((i) => ({ id: `g0-${i}`, satellite: false, size: NORMAL }));
    engine.setNodes(first);
    for (let f = 0; f < 30; f += 1) {
      const fr = engine.step(DT, { moving: true, speed: 1 });
      expect(fr.hubs).toEqual({});
    }
    const twoGroups: OrbitNode[] = [
      ...first.map((n) => ({ ...n, groupId: "g0" })),
      { id: "g1-0", satellite: false, size: NORMAL, groupId: "g1" },
      { id: "g1-1", satellite: false, size: NORMAL, groupId: "g1" },
    ];
    engine.setNodes(twoGroups);
    settleWithin(engine, twoGroups);
    verifyRevolution(engine, twoGroups, 0.25);
  });

  it("handles late card heights changing one by one", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    let nodes = grouped(4, 3, LATE_SHORT);
    engine.setNodes(nodes);
    settleWithin(engine, nodes);
    for (let i = 0; i < nodes.length; i += 1) {
      nodes = nodes.map((n, idx) => (idx === i ? { ...n, size: NORMAL } : n));
      engine.setNodes(nodes);
      for (let f = 0; f < 6; f += 1) engine.step(DT, { moving: true, speed: 1 });
    }
    settleWithin(engine, nodes);
    verifyRevolution(engine, nodes, 0.25);
  }, 120_000);

  it("settles within 3 s when a card is reassigned or a group is stripped during a return", () => {
    const modes: ("reassign" | "strip-both" | "strip-returning" | "remove-foreign")[] = [
      "reassign", "strip-both", "strip-returning", "remove-foreign",
    ];
    for (const mode of modes) {
      const engine = createOrbitEngine();
      engine.setStage(STAGE);
      const nodes = grouped(3, 2);
      engine.setNodes(nodes);
      const f0 = engine.step(0, { moving: true, speed: 1 });
      engine.setDrag({ id: "g0-0", point: { ...(f0.points["g2-0"] as OrbitPoint) } });
      engine.step(DT, { moving: true, speed: 1 });
      engine.setDrag(null);
      for (let i = 0; i < 8; i += 1) engine.step(DT, { moving: true, speed: 1 });
      let next: OrbitNode[];
      if (mode === "reassign") next = nodes.map((n) => (n.id === "g0-0" ? { ...n, groupId: "g1" } : n));
      else if (mode === "strip-both") next = nodes.map((n) => { if (n.groupId !== "g0") return n; const { groupId: _g, ...rest } = n; return rest; });
      else if (mode === "strip-returning") next = nodes.map((n) => { if (n.id !== "g0-0") return n; const { groupId: _g, ...rest } = n; return rest; });
      else next = nodes.filter((n) => n.groupId !== "g2");
      engine.setNodes(next);
      settleWithin(engine, next);
    }
  });

  it("settles within 3 s when resizing 960x790->1440x800 and 1440x800->800x560 during a return", () => {
    for (const [from, to] of [
      [{ width: 960, height: 790 }, { width: 1440, height: 800 }],
      [{ width: 1440, height: 800 }, { width: 800, height: 560 }],
    ] as [OrbitSize, OrbitSize][]) {
      const engine = createOrbitEngine();
      engine.setStage(from);
      const nodes = grouped(3, 3);
      engine.setNodes(nodes);
      const f0 = engine.step(0, { moving: true, speed: 1 });
      engine.setDrag({ id: "g0-0", point: { ...(f0.points["g2-0"] as OrbitPoint) } });
      engine.step(DT, { moving: true, speed: 1 });
      engine.setDrag(null);
      for (let i = 0; i < 10; i += 1) engine.step(DT, { moving: true, speed: 1 });
      engine.setStage(to);
      settleWithin(engine, nodes);
    }
  });

  it("keeps 1 card beside 5 valid over a full revolution", () => {
    const nodes: OrbitNode[] = [
      { id: "g0-0", satellite: false, size: NORMAL, groupId: "g0" },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `g1-${i}`, satellite: false, size: NORMAL, groupId: "g1" })),
    ];
    for (const stage of [STAGE, { width: 1440, height: 800 }, { width: 1900, height: 980 }]) {
      const engine = createOrbitEngine();
      engine.setStage(stage);
      engine.setNodes(nodes);
      settleWithin(engine, nodes);
      verifyRevolution(engine, nodes, 0.25);
    }
  });

  for (const groups of [2, 3, 4, 5, 6]) {
    it(`keeps ${groups} groups x2 valid over a full revolution at dt=1/60 and irregular dt`, () => {
      const nodes = grouped(groups, 2);
      const regular = createOrbitEngine();
      regular.setStage(STAGE);
      regular.setNodes(nodes);
      settleWithin(regular, nodes);
      verifyRevolution(regular, nodes, DT);

      const irregular = createOrbitEngine();
      irregular.setStage(STAGE);
      irregular.setNodes(nodes);
      settleWithin(irregular, nodes);
      verifyRevolution(irregular, nodes, [0.016, 0.033, 0.12, 0.02, 0.08, 0.05, 0.016, 0.1, 0.04]);
    }, 120_000);
  }

  it("fits 2 groups with 5 main cards and 3 satellites without blowing up content", () => {
    const nodes: OrbitNode[] = [
      { id: "c0", satellite: false, size: NORMAL, groupId: "g0" },
      { id: "c1", satellite: false, size: NORMAL, groupId: "g0" },
      { id: "c2", satellite: false, size: NORMAL, groupId: "g0" },
      { id: "c3", parentId: "c0", satellite: true, size: SAT, groupId: "g0" },
      { id: "c4", parentId: "c1", satellite: true, size: SAT, groupId: "g0" },
      { id: "c5", satellite: false, size: NORMAL, groupId: "g1" },
      { id: "c6", satellite: false, size: NORMAL, groupId: "g1" },
      { id: "c7", parentId: "c5", satellite: true, size: SAT, groupId: "g1" },
    ];
    for (const stage of [STAGE, { width: 1440, height: 800 }, { width: 1900, height: 980 }]) {
      const engine = createOrbitEngine();
      engine.setStage(stage);
      engine.setNodes(nodes);
      const settled = settleWithin(engine, nodes);
      expect(settled.content.width).toBeLessThanOrEqual(stage.width * 1.1);
      expect(settled.content.height).toBeLessThanOrEqual(stage.height * 1.1);
      verifyRevolution(engine, nodes, 0.25);
    }
  });

  it("keeps 40 cards in 4 groups settled and separated with correct ownership", () => {
    const nodes = grouped(4, 10);
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    engine.setNodes(nodes);
    settleWithin(engine, nodes);
    verifyRevolution(engine, nodes, 0.25);
  }, 120_000);

  it("converges to the same settled arrangement regardless of add order and resize history", () => {
    const nodes = grouped(4, 3);
    const fresh = createOrbitEngine();
    fresh.setStage(STAGE);
    fresh.setNodes(nodes);
    const ref = settleWithin(fresh, nodes, DT, false);

    const reversedResized = createOrbitEngine();
    reversedResized.setStage({ width: 1440, height: 800 });
    let cur: OrbitNode[] = [];
    for (const node of [...nodes].reverse()) {
      cur = [...cur, { ...node, size: LATE_SHORT }];
      reversedResized.setNodes(cur);
      for (let f = 0; f < 10; f += 1) reversedResized.step(DT, { moving: false, speed: 1 });
    }
    reversedResized.setStage(STAGE);
    reversedResized.setNodes(nodes);
    const got = settleWithin(reversedResized, nodes, DT, false);

    expect(got.scale).toBeCloseTo(ref.scale, 3);
    expect(got.compact).toBe(ref.compact);
    for (const id of Object.keys(ref.hubs)) {
      const rh = ref.hubs[id]!, gh = got.hubs[id]!;
      expect(Math.hypot(gh.x - rh.x, gh.y - rh.y)).toBeLessThanOrEqual(1);
    }
    for (const node of nodes) {
      const rp = ref.points[node.id]!, rh = ref.hubs[node.groupId!]!;
      const gp = got.points[node.id]!, gh = got.hubs[node.groupId!]!;
      expect(Math.hypot((gp.x - gh.x) - (rp.x - rh.x), (gp.y - gh.y) - (rp.y - rh.y))).toBeLessThanOrEqual(1);
    }
  });

  it("keeps non-returning cards under the 3.01 px/frame cap during drop return", () => {
    const nodes = grouped(3, 3);
    const engine = createOrbitEngine();
    engine.setStage({ width: 1440, height: 800 });
    engine.setNodes(nodes);
    const f0 = engine.step(0, { moving: true, speed: 1 });
    engine.setDrag({ id: "g0-0", point: { ...(f0.points["g2-0"] as OrbitPoint) } });
    let prev = engine.step(DT, { moving: true, speed: 1 });
    engine.setDrag(null);
    let steps = 0;
    while (engine.settling() && steps < MAX_SETTLE_FRAMES) {
      const frame = engine.step(DT, { moving: true, speed: 1 });
      for (const node of nodes) {
        if (node.id === "g0-0") continue;
        const a = prev.points[node.id] as OrbitPoint, b = frame.points[node.id] as OrbitPoint;
        expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThanOrEqual(OTHER_CAP);
      }
      prev = frame;
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertSettledValid(prev, nodes);
  });
});
