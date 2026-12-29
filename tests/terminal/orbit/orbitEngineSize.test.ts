import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import { ORBIT_HUB_SIZE } from "../../../src/features/terminal/orbit/orbitTypes";
import type { OrbitFrame, OrbitNode, OrbitPoint, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";
import { wallClockBudget } from "../../support/wallClockBudget";

const NORMAL = { width: 224, height: 130 };
const WAITING = { width: 224, height: 215 };
const COMPACT = { width: 164, height: 103 };
const CORE = 66;
const SPEED = 0.055;
const STAGES: OrbitSize[] = [
  { width: 960, height: 790 },
  { width: 1440, height: 800 },
  { width: 1900, height: 980 },
];

type CardKind = "n" | "w";
type GroupSpec = { id: string; cards: readonly CardKind[] };

function scene(groups: readonly GroupSpec[]): OrbitNode[] {
  const nodes: OrbitNode[] = [];
  let id = 0;
  for (const group of groups) {
    for (const kind of group.cards) {
      nodes.push({ id: `c${id++}`, satellite: false, size: kind === "w" ? WAITING : NORMAL, groupId: group.id });
    }
  }
  return nodes;
}

function sizeOf(node: OrbitNode, frame: OrbitFrame): OrbitSize {
  return frame.compact ? COMPACT : node.size;
}

function checkFrame(frame: OrbitFrame, nodes: readonly OrbitNode[]): void {
  const tolerance = 0.5, eps = 1e-6, scale = frame.scale;
  expect(scale).toBeGreaterThanOrEqual(0.6 - 1e-9);
  expect(scale).toBeLessThanOrEqual(1 + 1e-9);
  expect(frame.content.width).toBeGreaterThan(0);
  expect(frame.content.height).toBeGreaterThan(0);
  expect(frame.core.x).toBeCloseTo(frame.content.width / 2, 5);
  expect(frame.core.y).toBeCloseTo(frame.content.height / 2, 5);
  expect(Object.keys(frame.points).sort()).toEqual(nodes.map((n) => n.id).sort());
  const groupIds = [...new Set(nodes.map((n) => n.groupId ?? ""))].sort();
  expect(Object.keys(frame.hubs).sort()).toEqual(groupIds);
  const cards = nodes.map((node) => {
    const point = frame.points[node.id] as OrbitPoint;
    const size = sizeOf(node, frame);
    expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    return { node, x: point.x, y: point.y, hw: (size.width * scale) / 2, hh: (size.height * scale) / 2 };
  });
  const hubs = Object.entries(frame.hubs).map(([id, point]) => ({
    id, x: point.x, y: point.y, hw: (ORBIT_HUB_SIZE.width * scale) / 2, hh: (ORBIT_HUB_SIZE.height * scale) / 2,
  }));
  let maxOverlap = -Infinity, maxBound = -Infinity, maxControls = -Infinity, maxOwnership = -Infinity;
  const all = [
    ...cards.map((c) => ({ ...c, id: c.node.id, kind: "card" as const })),
    ...hubs.map((h) => ({ ...h, kind: "hub" as const })),
  ];
  for (let i = 0; i < all.length; i += 1) {
    const a = all[i]!;
    maxBound = Math.max(maxBound, -a.x - a.hw, a.x + a.hw - frame.content.width, -a.y - a.hh, a.y + a.hh - frame.content.height);
    maxOverlap = Math.max(maxOverlap, Math.min(a.hw + CORE - Math.abs(a.x - frame.core.x), a.hh + CORE - Math.abs(a.y - frame.core.y)));
    maxControls = Math.max(maxControls, Math.min(336 - (a.x - a.hw), 60 - (a.y - a.hh)));
    for (let j = i + 1; j < all.length; j += 1) {
      const b = all[j]!;
      maxOverlap = Math.max(maxOverlap, Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y)));
    }
    if (a.kind === "card" && !a.node.satellite && hubs.length > 1) {
      const own = hubs.find((h) => h.id === (a.node.groupId ?? ""))!;
      const ownDistance = Math.hypot(a.x - own.x, a.y - own.y);
      for (const other of hubs) if (other.id !== own.id) maxOwnership = Math.max(maxOwnership, ownDistance - Math.hypot(a.x - other.x, a.y - other.y));
    }
  }
  expect(maxOverlap).toBeLessThanOrEqual(tolerance + eps);
  expect(maxBound).toBeLessThanOrEqual(tolerance + eps);
  expect(maxControls).toBeLessThanOrEqual(tolerance + eps);
  if (hubs.length > 1) expect(maxOwnership).toBeLessThan(0);
}

function runProof(nodes: readonly OrbitNode[], stage: OrbitSize): OrbitFrame {
  const engine = createOrbitEngine();
  engine.setStage(stage);
  engine.setNodes(nodes);
  const dt = 0.25, total = 30 + (Math.PI * 2) / SPEED, steps = Math.ceil(total / dt);
  let frame = engine.step(0, { moving: true, speed: 1 });
  checkFrame(frame, nodes);
  let maxStep = 0;
  const limit = 3 * Math.max(1, dt * 60) + 2;
  for (let i = 0; i < steps; i += 1) {
    const previous = frame;
    frame = engine.step(dt, { moving: true, speed: 1 });
    checkFrame(frame, nodes);
    for (const node of nodes) {
      const a = previous.points[node.id] as OrbitPoint, b = frame.points[node.id] as OrbitPoint;
      maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y));
    }
    for (const id of Object.keys(frame.hubs)) {
      const a = previous.hubs[id], b = frame.hubs[id];
      if (a && b) maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y));
    }
    expect(maxStep).toBeLessThanOrEqual(limit);
  }
  return frame;
}

const targets: { name: string; groups: GroupSpec[]; ok: (frame: OrbitFrame) => boolean; label: string }[] = [
  {
    name: "2 groups x 2 cards with one waiting",
    groups: [{ id: "g0", cards: ["n", "w"] }, { id: "g1", cards: ["n", "n"] }],
    ok: (frame) => !frame.compact && frame.scale >= 0.8 - 1e-9,
    label: "full cards at scale >= 0.8",
  },
  {
    name: "2 groups with 3 and 2 cards",
    groups: [{ id: "g0", cards: ["n", "n", "n"] }, { id: "g1", cards: ["n", "n"] }],
    ok: (frame) => !frame.compact && frame.scale >= 0.72 - 1e-9,
    label: "full cards at scale >= 0.72",
  },
  {
    name: "3 groups x 2 cards",
    groups: [{ id: "g0", cards: ["n", "n"] }, { id: "g1", cards: ["n", "n"] }, { id: "g2", cards: ["n", "n"] }],
    ok: (frame) => !frame.compact || frame.scale >= 0.9 - 1e-9,
    label: "full cards, or compact cards at scale >= 0.9",
  },
  {
    name: "4 groups x 3 cards",
    groups: ["g0", "g1", "g2", "g3"].map((id) => ({ id, cards: ["n", "n", "n"] as const })),
    ok: (frame) => frame.scale >= 0.8 - 1e-9,
    label: "scale >= 0.8, compact allowed",
  },
];

describe("orbit engine group card size targets", () => {
  for (const stage of STAGES) {
    for (const target of targets) {
      it(`${target.name} is valid for 30 s and one revolution at ${stage.width}x${stage.height}`, () => {
        const nodes = scene(target.groups);
        const frame = runProof(nodes, stage);
        expect(target.ok(frame), `${target.label} (compact=${frame.compact}, scale=${frame.scale.toFixed(3)})`).toBe(true);
      }, 120_000);
    }
  }

  for (const target of targets) {
    it(`${target.name} is not smaller on larger stages than at 960x790`, () => {
      const nodes = scene(target.groups);
      const frames = STAGES.map((stage) => {
        const engine = createOrbitEngine();
        engine.setStage(stage);
        engine.setNodes(nodes);
        return engine.step(0, { moving: true, speed: 1 });
      });
      const base = frames[0]!;
      for (let i = 1; i < frames.length; i += 1) {
        const f = frames[i]!;
        expect(f.scale, `${STAGES[i]!.width}x${STAGES[i]!.height} scale >= 960x790`).toBeGreaterThanOrEqual(base.scale - 1e-9);
        if (!base.compact) expect(f.compact, `${STAGES[i]!.width}x${STAGES[i]!.height} stays full`).toBe(false);
      }
    });
  }

  it("keeps card arrangement turning continuously around each hub", () => {
    const engine = createOrbitEngine();
    const nodes = scene([{ id: "g0", cards: ["n", "n"] }, { id: "g1", cards: ["n", "n"] }]);
    engine.setStage({ width: 960, height: 790 });
    engine.setNodes(nodes);
    let previous = engine.step(0, { moving: true, speed: 1 });
    for (let i = 0; i < 240; i += 1) {
      const frame = engine.step(1 / 60, { moving: true, speed: 1 });
      checkFrame(frame, nodes);
      for (const node of nodes) {
        const hub = frame.hubs[node.groupId ?? ""];
        const oldHub = previous.hubs[node.groupId ?? ""];
        if (!hub || !oldHub) continue;
        const point = frame.points[node.id] as OrbitPoint, oldPoint = previous.points[node.id] as OrbitPoint;
        const angle = Math.atan2(point.y - hub.y, point.x - hub.x);
        const oldAngle = Math.atan2(oldPoint.y - oldHub.y, oldPoint.x - oldHub.x);
        expect(Math.abs(Math.atan2(Math.sin(angle - oldAngle), Math.cos(angle - oldAngle)))).toBeLessThan(0.1);
        expect(Math.hypot(point.x - hub.x, point.y - hub.y)).toBeGreaterThan(10);
      }
      previous = frame;
    }
  });

  it("arranges cards perpendicular to the hub direction", () => {
    const engine = createOrbitEngine();
    const nodes = scene([{ id: "g0", cards: ["n", "n"] }, { id: "g1", cards: ["n", "n"] }]);
    engine.setStage({ width: 960, height: 790 });
    engine.setNodes(nodes);
    for (let i = 0; i < 400; i += 1) {
      const frame = engine.step(i === 0 ? 0 : 0.25, { moving: true, speed: 1 });
      for (const hubId of ["g0", "g1"]) {
        const hub = frame.hubs[hubId]!;
        const dx = hub.x - frame.core.x, dy = hub.y - frame.core.y;
        const cards = nodes.filter((n) => n.groupId === hubId).map((n) => frame.points[n.id] as OrbitPoint);
        const radial = cards.reduce((s, p) => s + Math.abs((p.x - hub.x) * dx + (p.y - hub.y) * dy), 0);
        const tangent = cards.reduce((s, p) => s + Math.abs((p.x - hub.x) * dy - (p.y - hub.y) * dx), 0);
        if (Math.abs(dy) > Math.abs(dx) + 40) expect(radial).toBeLessThanOrEqual(tangent * 0.75);
        if (Math.abs(dx) > Math.abs(dy) + 40) expect(radial).toBeLessThanOrEqual(tangent * 0.75);
      }
    }
  });

  it("preserves readable card widths for T1, T2, M2, and T4 across all three stages", () => {
    const cases: { name: string; groups: GroupSpec[]; minWidths: readonly [number, number, number] }[] = [
      { name: "T1 2x2(1w)", groups: [{ id: "g0", cards: ["n", "w"] }, { id: "g1", cards: ["n", "n"] }], minWidths: [224 * 0.97, 224 * 0.97, 224 * 0.97] },
      { name: "T2 2(3+2)", groups: [{ id: "g0", cards: ["n", "n", "n"] }, { id: "g1", cards: ["n", "n"] }], minWidths: [0.885 * 224 * 0.97, 224 * 0.97, 224 * 0.97] },
      { name: "M2 2waiting", groups: [{ id: "g0", cards: ["w", "w"] }, { id: "g1", cards: ["n", "n"] }], minWidths: [224 * 0.97, 224 * 0.97, 224 * 0.97] },
      { name: "T4 4x3", groups: ["g0", "g1", "g2", "g3"].map((id) => ({ id, cards: ["n", "n", "n"] as const })), minWidths: [0.8 * 164 * 0.97, 0.849 * 164 * 0.97, 0.885 * 224 * 0.97] },
    ];
    for (const item of cases) {
      const nodes = scene(item.groups);
      let prevWidth = 0;
      for (let i = 0; i < STAGES.length; i += 1) {
        const stage = STAGES[i]!;
        const engine = createOrbitEngine();
        engine.setStage(stage);
        engine.setNodes(nodes);
        const frame = engine.step(0, { moving: true, speed: 1 });
        const readableWidth = frame.scale * (frame.compact ? COMPACT.width : NORMAL.width);
        expect(readableWidth, `${item.name} at ${stage.width}x${stage.height}`).toBeGreaterThanOrEqual(item.minWidths[i]!);
        expect(readableWidth, `${item.name} monotonic at ${stage.width}x${stage.height}`).toBeGreaterThanOrEqual(prevWidth - 1e-6);
        prevWidth = readableWidth;
      }
    }
  });

  it("lays out forty cards in four groups within the performance budget", () => {
    const nodes: OrbitNode[] = [];
    for (let g = 0; g < 4; g += 1) for (let i = 0; i < 10; i += 1) {
      nodes.push({ id: `p${g}-${i}`, satellite: false, size: NORMAL, groupId: `pg${g}` });
    }
    const engine = createOrbitEngine();
    engine.setStage({ width: 960, height: 790 });
    engine.setNodes(nodes);
    const start = performance.now();
    let frame = engine.step(0, { moving: true, speed: 1 });
    const firstLayout = performance.now() - start;
    expect(firstLayout).toBeLessThanOrEqual(wallClockBudget(60));
    checkFrame(frame, nodes);
    const stepStart = performance.now();
    for (let i = 0; i < 120; i += 1) {
      frame = engine.step(0.25, { moving: true, speed: 1 });
      checkFrame(frame, nodes);
    }
    expect((performance.now() - stepStart) / 120).toBeLessThanOrEqual(wallClockBudget(1));
  }, 120_000);
});
