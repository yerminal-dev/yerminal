import { describe, expect, it } from "vitest";
import { createOrbitEngine } from "../../../src/features/terminal/orbit/orbitEngine";
import { ORBIT_HUB_SIZE } from "../../../src/features/terminal/orbit/orbitTypes";
import type { OrbitFrame, OrbitNode, OrbitPoint, OrbitSize } from "../../../src/features/terminal/orbit/orbitTypes";

const NORMAL: OrbitSize = { width: 224, height: 130 };
const WAITING: OrbitSize = { width: 224, height: 215 };
const LATE: OrbitSize = { width: 224, height: 105 };
const SAT: OrbitSize = { width: 164, height: 103 };
const COMPACT: OrbitSize = { width: 164, height: 103 };
const STAGE: OrbitSize = { width: 960, height: 790 };
const CORE = 66, SPEED = 0.055, DT = 1 / 60, MAX_SETTLE = 180;

function grouped(groups: number, per: number, size: OrbitSize = NORMAL): OrbitNode[] {
  const nodes: OrbitNode[] = [];
  for (let g = 0; g < groups; g += 1) {
    for (let i = 0; i < per; i += 1) nodes.push({ id: `g${g}-${i}`, satellite: false, size, groupId: `g${g}` });
  }
  return nodes;
}

function sizeOf(node: OrbitNode, frame: OrbitFrame): OrbitSize {
  return frame.compact && !node.satellite ? COMPACT : node.size;
}

function assertValid(frame: OrbitFrame, nodes: readonly OrbitNode[], tolerance = 0.5): void {
  const s = frame.scale;
  const cards = nodes.map((node) => {
    const p = frame.points[node.id] as OrbitPoint, sz = sizeOf(node, frame);
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    return { id: node.id, node, x: p.x, y: p.y, hw: (sz.width * s) / 2, hh: (sz.height * s) / 2 };
  });
  const hubs = Object.entries(frame.hubs).map(([id, p]) => ({
    id, x: p.x, y: p.y, hw: (ORBIT_HUB_SIZE.width * s) / 2, hh: (ORBIT_HUB_SIZE.height * s) / 2,
  }));
  const all = [
    ...cards.map((c) => ({ id: c.id, x: c.x, y: c.y, hw: c.hw, hh: c.hh, node: c.node })),
    ...hubs.map((h) => ({ id: `hub:${h.id}`, x: h.x, y: h.y, hw: h.hw, hh: h.hh, node: undefined })),
  ];
  for (let i = 0; i < all.length; i += 1) {
    const a = all[i]!;
    expect(a.x - a.hw, `${a.id} left`).toBeGreaterThanOrEqual(-tolerance);
    expect(a.x + a.hw, `${a.id} right`).toBeLessThanOrEqual(frame.content.width + tolerance);
    expect(a.y - a.hh, `${a.id} top`).toBeGreaterThanOrEqual(-tolerance);
    expect(a.y + a.hh, `${a.id} bottom`).toBeLessThanOrEqual(frame.content.height + tolerance);
    expect(Math.min(a.hw + CORE - Math.abs(a.x - frame.core.x), a.hh + CORE - Math.abs(a.y - frame.core.y)), `${a.id} core`).toBeLessThanOrEqual(tolerance);
    expect(Math.min(336 - (a.x - a.hw), 60 - (a.y - a.hh)), `${a.id} ctrl`).toBeLessThanOrEqual(tolerance);
    for (let j = i + 1; j < all.length; j += 1) {
      const b = all[j]!;
      expect(Math.min(a.hw + b.hw - Math.abs(a.x - b.x), a.hh + b.hh - Math.abs(a.y - b.y)), `${a.id} vs ${b.id}`).toBeLessThanOrEqual(tolerance);
    }
    if (a.node && !a.node.satellite && hubs.length > 1) {
      const own = hubs.find((h) => h.id === (a.node!.groupId ?? ""))!;
      const od = Math.hypot(a.x - own.x, a.y - own.y);
      for (const other of hubs) if (other.id !== own.id) {
        expect(od, `${a.id} own ${own.id} vs ${other.id}`).toBeLessThan(Math.hypot(a.x - other.x, a.y - other.y));
      }
    }
  }
}

function settle(engine: ReturnType<typeof createOrbitEngine>, nodes: readonly OrbitNode[], moving = false): OrbitFrame {
  let frame = engine.step(0, { moving, speed: 1 });
  let steps = 0;
  while (engine.settling() && steps < MAX_SETTLE) {
    frame = engine.step(DT, { moving, speed: 1 });
    steps += 1;
  }
  expect(engine.settling(), `settled in <= ${MAX_SETTLE} frames`).toBe(false);
  assertValid(frame, nodes);
  return frame;
}

function verifyFullRev(engine: ReturnType<typeof createOrbitEngine>, nodes: readonly OrbitNode[], dt = DT): void {
  const total = (Math.PI * 2) / SPEED;
  let elapsed = 0, prev = engine.step(0, { moving: true, speed: 1 });
  const limit = 3.01 * Math.max(1, dt * 60);
  while (elapsed < total) {
    const frame = engine.step(dt, { moving: true, speed: 1 });
    assertValid(frame, nodes);
    for (const node of nodes) {
      const a = prev.points[node.id] as OrbitPoint, b = frame.points[node.id] as OrbitPoint;
      expect(Math.hypot(b.x - a.x, b.y - a.y), `${node.id} step`).toBeLessThanOrEqual(limit);
    }
    for (const id of Object.keys(frame.hubs)) {
      const a = prev.hubs[id]!, b = frame.hubs[id]!;
      expect(Math.hypot(b.x - a.x, b.y - a.y), `hub:${id} step`).toBeLessThanOrEqual(limit);
    }
    prev = frame;
    elapsed += dt;
  }
}

// Deterministic generator matching review seeds (900003, 900010, 900012, 900014, 900017, 900018, 900021, 900242, 900435).
function replayReviewSeed(seed: number, fromFrame = 1, toFrame = Number.POSITIVE_INFINITY): number {
  let a = seed >>> 0;
  const rng = () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  type Card = { id: string; group?: string; size: OrbitSize; satParent?: string; hidden: boolean };
  const buildNodes = (cards: readonly Card[]): OrbitNode[] => {
    const byId = new Map(cards.map((c) => [c.id, c]));
    const visible = cards.filter((c) => !c.hidden);
    const groupIds = new Set<string>();
    for (const c of visible) if (c.group !== undefined) groupIds.add(c.group);
    const passGroups = groupIds.size >= 2;
    return visible.map((c) => {
      const parent = c.satParent ? byId.get(c.satParent) : undefined;
      const isSat = Boolean(parent && !parent.hidden && c.satParent !== c.id);
      const node: OrbitNode = { id: c.id, satellite: isSat, size: { ...c.size } };
      if (isSat && c.satParent) node.parentId = c.satParent;
      if (passGroups && c.group !== undefined) node.groupId = c.group;
      return node;
    });
  };
  const initialCount = 1 + Math.floor(rng() * 8);
  let groupCount = 1 + Math.floor(rng() * Math.min(6, initialCount));
  if (rng() < 0.7) groupCount = Math.max(2, groupCount);
  const groupNames = Array.from({ length: groupCount }, (_, i) => `g${i}`);
  let cards: Card[] = [];
  const mainsByGroup: string[][] = groupNames.map(() => []);
  let id = 0;
  const sizes = [NORMAL, NORMAL, WAITING, LATE];
  for (let g = 0; g < groupCount; g += 1) {
    const mainId = `c${id++}`;
    cards.push({ id: mainId, group: groupNames[g], size: sizes[Math.floor(rng() * sizes.length)]!, hidden: false });
    mainsByGroup[g]!.push(mainId);
  }
  while (cards.length < initialCount) {
    const g = Math.floor(rng() * groupCount);
    const isSat = rng() < 0.22 && mainsByGroup[g]!.length > 0;
    const newId = `c${id++}`;
    if (isSat) {
      const parent = mainsByGroup[g]![Math.floor(rng() * mainsByGroup[g]!.length)]!;
      cards.push({ id: newId, group: groupNames[g], size: { ...SAT }, satParent: parent, hidden: false });
    } else {
      cards.push({ id: newId, group: groupNames[g], size: { ...sizes[Math.floor(rng() * sizes.length)]! }, hidden: false });
      mainsByGroup[g]!.push(newId);
    }
  }
  for (let i = cards.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j]!, cards[i]!];
  }
  let stage: OrbitSize = { width: 800 + Math.floor(rng() * 1101), height: 560 + Math.floor(rng() * 421) };
  const irregular = rng() < 0.5;
  const engine = createOrbitEngine();
  engine.setStage(stage);
  engine.setNodes(buildNodes(cards));
  const nextDt = () => (irregular ? 0.016 + rng() * (0.12 - 0.016) : DT);
  const runFrames = (n: number, moving = true) => { for (let i = 0; i < n; i += 1) engine.step(nextDt(), { moving, speed: 1 }); };
  runFrames(3 + Math.floor(rng() * 12));
  const randomGroup = () => {
    const used = new Set<string>();
    for (const c of cards) if (c.group !== undefined) used.add(c.group);
    if (used.size < 6 && rng() < 0.35) for (let i = 0; i < 6; i += 1) if (!used.has(`g${i}`)) return `g${i}`;
    const arr = [...used].filter((g) => /^g\d$/.test(g));
    return arr.length === 0 ? "g0" : arr[Math.floor(rng() * arr.length)]!;
  };
  const totalCount = cards.length;
  const opTypes = ["add", "remove", "resize-card", "resize-stage", "regroup", "strip-group", "minimize-restore", "drag-drop", "pause"];
  const opCount = 8 + Math.floor(rng() * 11);
  for (let e = 0; e < opCount; e += 1) {
    const type = opTypes[Math.floor(rng() * opTypes.length)]!;
    const vis = cards.filter((c) => !c.hidden);
    if (type === "add" && totalCount < 14) {
      const newId = `n${seed.toString(36)}_${e}`;
      if (rng() < 0.25 && vis.some((c) => c.satParent === undefined)) {
        const parents = vis.filter((c) => c.satParent === undefined);
        const parent = parents[Math.floor(rng() * parents.length)]!;
        cards.push({ id: newId, group: parent.group, size: { ...SAT }, satParent: parent.id, hidden: false });
      } else {
        const group = randomGroup(), pick = rng();
        const size = pick < 0.15 ? { ...WAITING } : pick < 0.35 ? { ...LATE } : { ...NORMAL };
        cards.push({ id: newId, group, size, hidden: false });
      }
      engine.setNodes(buildNodes(cards));
    } else if (type === "remove" && cards.length > 1 && vis.length > 0) {
      const target = vis.length > 1 ? vis[Math.floor(rng() * vis.length)]! : vis[0]!;
      cards = cards.filter((c) => c.id !== target.id);
      engine.setNodes(buildNodes(cards));
    } else if (type === "resize-card" && vis.length > 0) {
      const target = vis[Math.floor(rng() * vis.length)]!;
      target.size = target.satParent ? { ...SAT } : { ...([NORMAL, WAITING, LATE][Math.floor(rng() * 3)]!) };
      engine.setNodes(buildNodes(cards));
    } else if (type === "resize-stage") {
      stage = { width: 800 + Math.floor(rng() * 1101), height: 560 + Math.floor(rng() * 421) };
      engine.setStage(stage);
    } else if (type === "regroup" && vis.length > 0) {
      const mains = vis.filter((c) => c.satParent === undefined || cards.every((x) => x.id !== c.satParent || x.hidden));
      const target = (mains.length > 0 ? mains : vis)[Math.floor(rng() * (mains.length > 0 ? mains.length : vis.length))]!;
      const group = randomGroup();
      target.group = group;
      for (const c of cards) if (c.satParent === target.id) c.group = group;
      engine.setNodes(buildNodes(cards));
    } else if (type === "strip-group") {
      const groups = [...new Set(vis.filter((c) => c.group !== undefined).map((c) => c.group!))];
      if (groups.length > 0) {
        const group = groups[Math.floor(rng() * groups.length)]!;
        for (const c of cards) if (c.group === group) c.group = undefined;
        engine.setNodes(buildNodes(cards));
      }
    } else if (type === "minimize-restore") {
      const hidden = cards.filter((c) => c.hidden);
      if (hidden.length > 0 && (rng() < 0.5 || vis.length <= 1)) {
        const target = hidden[Math.floor(rng() * hidden.length)]!;
        target.hidden = false;
        const parent = target.satParent ? cards.find((c) => c.id === target.satParent) : undefined;
        if (parent && !parent.hidden) target.group = parent.group;
        for (const c of cards) if (c.satParent === target.id) c.group = target.group;
      } else if (vis.length > 1) {
        vis[Math.floor(rng() * vis.length)]!.hidden = true;
      }
      engine.setNodes(buildNodes(cards));
    } else if (type === "drag-drop" && vis.length > 0) {
      const target = vis[Math.floor(rng() * vis.length)]!;
      const p1 = { x: 30 + rng() * (stage.width - 60), y: 30 + rng() * (stage.height - 60) };
      const holdFrames = 1 + Math.floor(rng() * 5);
      engine.setDrag({ id: target.id, point: p1 });
      const dtDrag = nextDt();
      for (let i = 0; i < holdFrames; i += 1) engine.step(dtDrag, { moving: true, speed: 1 });
      if (rng() >= 0.5) {
        engine.setDrag({ id: target.id, point: { x: 20 + rng() * (stage.width - 40), y: 20 + rng() * (stage.height - 40) } });
        engine.step(dtDrag, { moving: true, speed: 1 });
      }
      engine.setDrag(null);
    } else if (type === "pause") {
      const frames = 1 + Math.floor(rng() * 25), zero = rng() < 0.5, moving = rng() < 0.5;
      for (let i = 0; i < frames; i += 1) engine.step(zero ? 0 : nextDt(), { moving: zero ? moving : false, speed: 1 });
    }
    const spacing = Math.floor(rng() * 18);
    if (spacing > 0) runFrames(spacing, rng() < 0.75);
  }
  const visGroups = () => new Set(cards.filter((c) => !c.hidden && c.group !== undefined).map((c) => c.group!));
  let guard = 0;
  while (visGroups().size < 2 && guard < 8) {
    guard += 1;
    const vis = cards.filter((c) => !c.hidden), used = visGroups();
    let fresh = "g0";
    for (let k = 0; k < 6; k += 1) if (!used.has(`g${k}`)) { fresh = `g${k}`; break; }
    const byIdNow = new Map(cards.map((c) => [c.id, c]));
    const roots = vis.filter((c) => { const p = c.satParent ? byIdNow.get(c.satParent) : undefined; return !p || p.hidden; });
    if (roots.length >= 2) {
      const target = roots.find((c) => c.group === undefined || !used.has(c.group)) ?? roots[0]!;
      target.hidden = false; target.group = fresh;
      for (const c of cards) if (c.satParent === target.id) c.group = fresh;
    } else if (cards.length < 14) {
      cards.push({ id: `fin_${seed}_${guard}`, group: vis.length === 0 && used.size === 0 ? "g0" : fresh, size: { ...NORMAL }, hidden: false });
    }
    engine.setNodes(buildNodes(cards));
    runFrames(1 + Math.floor(rng() * 8), true);
  }
  const finalNodes = buildNodes(cards);
  settle(engine, finalNodes, true);
  const total = (Math.PI * 2) / SPEED;
  let elapsed = 0, prev = engine.step(0, { moving: true, speed: 1 }), frameNumber = 0;
  while (elapsed < total && frameNumber < toFrame) {
    const dt = irregular ? 0.016 + rng() * (0.12 - 0.016) : DT;
    const frame = engine.step(dt, { moving: true, speed: 1 });
    frameNumber += 1;
    if (frameNumber >= fromFrame) {
      assertValid(frame, finalNodes);
      const limit = 3.01 * Math.max(1, dt * 60);
      for (const node of finalNodes) {
        const p0 = prev.points[node.id] as OrbitPoint, p1 = frame.points[node.id] as OrbitPoint;
        expect(Math.hypot(p1.x - p0.x, p1.y - p0.y)).toBeLessThanOrEqual(limit);
      }
      for (const hId of Object.keys(frame.hubs)) {
        const h0 = prev.hubs[hId]!, h1 = frame.hubs[hId]!;
        expect(Math.hypot(h1.x - h0.x, h1.y - h0.y)).toBeLessThanOrEqual(limit);
      }
    }
    prev = frame;
    elapsed += dt;
  }
  return frameNumber;
}

describe("orbit engine edge cases and review regressions", () => {
  it("settles paused no-hub-to-hub after drag release without transit sticking", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    engine.setNodes([{ id: "c0", satellite: false, size: NORMAL }, { id: "c1", satellite: false, size: NORMAL }]);
    engine.step(0, { moving: false, speed: 1 });
    engine.setDrag({ id: "c1", point: { x: 181, y: 615 } });
    engine.step(DT, { moving: false, speed: 1 });
    engine.setDrag(null);
    const final: OrbitNode[] = [
      { id: "c0", satellite: false, size: NORMAL, groupId: "g0" },
      { id: "c1", satellite: false, size: NORMAL, groupId: "g1" },
    ];
    engine.setNodes(final);
    settle(engine, final, false);
  });

  it("handles 2, 3, and 4 satellites on one card and across multiple groups within 2x stage", () => {
    for (const satCount of [2, 3, 4]) {
      const nodes: OrbitNode[] = [
        { id: "c0", satellite: false, size: NORMAL, groupId: "g0" },
        ...Array.from({ length: satCount }, (_, i) => ({ id: `s${i}`, parentId: "c0", satellite: true, size: SAT, groupId: "g0" })),
        { id: "c1", satellite: false, size: NORMAL, groupId: "g1" },
        { id: "s10", parentId: "c1", satellite: true, size: SAT, groupId: "g1" },
      ];
      for (const stage of [STAGE, { width: 1440, height: 800 }]) {
        const engine = createOrbitEngine();
        engine.setStage(stage);
        engine.setNodes(nodes);
        const frame = settle(engine, nodes, false);
        expect(frame.content.width).toBeLessThanOrEqual(stage.width * 2 + 1);
        expect(frame.content.height).toBeLessThanOrEqual(stage.height * 2 + 1);
        verifyFullRev(engine, nodes, 0.25);
      }
    }
  }, 120_000);

  it("handles adding a card and adding a group while paused, keeping untouched cards under step cap", () => {
    const base = grouped(4, 3);
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    engine.setNodes(base);
    let prev = settle(engine, base, false);

    const added = [...base, { id: "add0", satellite: false, size: NORMAL, groupId: "g0" }];
    engine.setNodes(added);
    let steps = 0;
    while (engine.settling() && steps < MAX_SETTLE) {
      const frame = engine.step(DT, { moving: false, speed: 1 });
      for (const n of base) {
        if (n.groupId === "g0") continue;
        const a = prev.points[n.id]!, b = frame.points[n.id]!;
        expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThanOrEqual(3.01);
      }
      prev = frame;
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertValid(prev, added);

    const withNewGroup = [...added, { id: "addG", satellite: false, size: NORMAL, groupId: "g4" }];
    engine.setNodes(withNewGroup);
    steps = 0;
    while (engine.settling() && steps < MAX_SETTLE) {
      const frame = engine.step(DT, { moving: false, speed: 1 });
      for (const n of added) {
        const a = prev.points[n.id]!, b = frame.points[n.id]!;
        expect(Math.hypot(b.x - a.x, b.y - a.y), `${n.id} new-group step`).toBeLessThanOrEqual(3.01);
      }
      prev = frame;
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertValid(prev, withNewGroup);
  });

  it("handles satellite whose parent is minimised/removed and parent changing group", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    const initial: OrbitNode[] = [
      { id: "p0", satellite: false, size: NORMAL, groupId: "g0" },
      { id: "s0", parentId: "p0", satellite: true, size: SAT, groupId: "g0" },
      { id: "s1", parentId: "p0", satellite: true, size: SAT, groupId: "g0" },
      { id: "p1", satellite: false, size: NORMAL, groupId: "g1" },
    ];
    engine.setNodes(initial);
    settle(engine, initial, false);

    // Parent changes group with satellites following.
    const moved: OrbitNode[] = [
      { id: "p0", satellite: false, size: NORMAL, groupId: "g1" },
      { id: "s0", parentId: "p0", satellite: true, size: SAT, groupId: "g1" },
      { id: "s1", parentId: "p0", satellite: true, size: SAT, groupId: "g1" },
      { id: "p1", satellite: false, size: NORMAL, groupId: "g1" },
      { id: "p2", satellite: false, size: NORMAL, groupId: "g0" },
    ];
    engine.setNodes(moved);
    settle(engine, moved, false);

    // Parent minimised/removed -> satellites become main cards.
    const parentRemoved: OrbitNode[] = [
      { id: "s0", satellite: false, size: SAT, groupId: "g1" },
      { id: "s1", satellite: false, size: SAT, groupId: "g1" },
      { id: "p1", satellite: false, size: NORMAL, groupId: "g1" },
      { id: "p2", satellite: false, size: NORMAL, groupId: "g0" },
    ];
    engine.setNodes(parentRemoved);
    settle(engine, parentRemoved, false);
  });

  it("handles drag onto foreign hub then add card, new change mid-settle, 0/1 cards, 1<->2 groups, and stage 960x790<->1440x800", () => {
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    // 0 and 1 cards
    engine.setNodes([]);
    expect(engine.step(0, { moving: false, speed: 1 }).points).toEqual({});
    engine.setNodes([{ id: "solo", satellite: false, size: NORMAL }]);
    settle(engine, [{ id: "solo", satellite: false, size: NORMAL }], false);

    // 1 <-> 2 groups
    const two: OrbitNode[] = [
      { id: "solo", satellite: false, size: NORMAL, groupId: "g0" },
      { id: "other", satellite: false, size: NORMAL, groupId: "g1" },
    ];
    engine.setNodes(two);
    const fTwo = settle(engine, two, false);
    expect(Object.keys(fTwo.hubs).sort()).toEqual(["g0", "g1"]);

    // Drag onto foreign hub then add a card before settling
    engine.setDrag({ id: "solo", point: { ...fTwo.hubs.g1! } });
    engine.step(DT, { moving: false, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 5; i += 1) engine.step(DT, { moving: false, speed: 1 });
    const three: OrbitNode[] = [...two, { id: "extra", satellite: false, size: NORMAL, groupId: "g0" }];
    engine.setNodes(three);
    for (let i = 0; i < 5; i += 1) engine.step(DT, { moving: false, speed: 1 });
    // Resize mid-settle 960x790 -> 1440x800 -> 960x790
    engine.setStage({ width: 1440, height: 800 });
    for (let i = 0; i < 5; i += 1) engine.step(DT, { moving: false, speed: 1 });
    engine.setStage(STAGE);
    settle(engine, three, false);

    // Back to 1 group (no hubs)
    const backOne: OrbitNode[] = [{ id: "solo", satellite: false, size: NORMAL }];
    engine.setNodes(backOne);
    const fBack = settle(engine, backOne, false);
    expect(fBack.hubs).toEqual({});
  });

  it("matches fresh settled arrangement after extra group and drag onto foreign hub", () => {
    const final = grouped(4, 3);
    const fresh = createOrbitEngine();
    fresh.setStage(STAGE);
    fresh.setNodes(final);
    const ref = settle(fresh, final, false);

    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    engine.setNodes([...final, { id: "extra", satellite: false, size: NORMAL, groupId: "gX" }]);
    const f1 = settle(engine, [...final, { id: "extra", satellite: false, size: NORMAL, groupId: "gX" }], false);
    engine.setDrag({ id: "g0-0", point: { ...f1.hubs.g1! } });
    engine.step(DT, { moving: false, speed: 1 });
    engine.setDrag(null);
    for (let i = 0; i < 5; i += 1) engine.step(DT, { moving: false, speed: 1 });
    engine.setNodes(final);
    const got = settle(engine, final, false);

    expect(Math.hypot(got.core.x - ref.core.x, got.core.y - ref.core.y)).toBeLessThanOrEqual(1);
    for (const [id, rh] of Object.entries(ref.hubs)) {
      const gh = got.hubs[id]!;
      expect(Math.hypot(gh.x - rh.x, gh.y - rh.y), `hub ${id}`).toBeLessThanOrEqual(1);
    }
    for (const node of final) {
      const rp = ref.points[node.id]!, rh = ref.hubs[node.groupId!]!;
      const gp = got.points[node.id]!, gh = got.hubs[node.groupId!]!;
      expect(Math.hypot(gp.x - rp.x, gp.y - rp.y), `card ${node.id}`).toBeLessThanOrEqual(1);
      expect(Math.hypot((gp.x - gh.x) - (rp.x - rh.x), (gp.y - gh.y) - (rp.y - rh.y))).toBeLessThanOrEqual(1);
    }
  });

  it("glides far drop returns smoothly within 60 frames without teleports", () => {
    for (const [groups, per] of [[2, 2], [4, 3]] as const) {
      const nodes = grouped(groups, per);
      const engine = createOrbitEngine();
      engine.setStage(STAGE);
      engine.setNodes(nodes);
      const s0 = settle(engine, nodes, false);
      const id = "g0-0";
      const home = s0.points[id]!;
      const corners = [{ x: 20, y: 20 }, { x: STAGE.width - 20, y: 20 }, { x: 20, y: STAGE.height - 20 }, { x: STAGE.width - 20, y: STAGE.height - 20 }];
      const far = corners.reduce((a, b) => Math.hypot(b.x - home.x, b.y - home.y) > Math.hypot(a.x - home.x, a.y - home.y) ? b : a);
      engine.setDrag({ id, point: far });
      let prev = engine.step(DT, { moving: false, speed: 1 });
      engine.setDrag(null);
      const steps: number[] = [];
      let startFrame = -1;
      while (engine.settling() && steps.length < 65) {
        const frame = engine.step(DT, { moving: false, speed: 1 });
        const d = Math.hypot(frame.points[id]!.x - prev.points[id]!.x, frame.points[id]!.y - prev.points[id]!.y);
        steps.push(d);
        if (startFrame < 0 && d > 0.5) startFrame = steps.length;
        prev = frame;
      }
      expect(engine.settling()).toBe(false);
      expect(steps.length).toBeLessThanOrEqual(60);
      expect(startFrame).toBeGreaterThanOrEqual(1);
      expect(startFrame).toBeLessThanOrEqual(2);
      const avg = steps.reduce((a, b) => a + b, 0) / steps.length;
      const maxStep = Math.max(...steps);
      expect(maxStep).toBeLessThanOrEqual(Math.max(2.2 * avg, 12));
      expect(steps[0]!).toBeLessThan(maxStep * 0.5);
      expect(steps[steps.length - 1]!).toBeLessThan(maxStep * 0.5);
    }
  });

  const maxCoreOverlap = (frame: OrbitFrame, nodes: readonly OrbitNode[]) => {
    const s = frame.scale;
    let worst = -Infinity;
    for (const n of nodes) {
      const p = frame.points[n.id]!, sz = sizeOf(n, frame);
      worst = Math.max(worst, Math.min((sz.width * s) / 2 + CORE - Math.abs(p.x - frame.core.x), (sz.height * s) / 2 + CORE - Math.abs(p.y - frame.core.y)));
    }
    for (const p of Object.values(frame.hubs)) {
      worst = Math.max(worst, Math.min((ORBIT_HUB_SIZE.width * s) / 2 + CORE - Math.abs(p.x - frame.core.x), (ORBIT_HUB_SIZE.height * s) / 2 + CORE - Math.abs(p.y - frame.core.y)));
    }
    return worst;
  };

  it.each([
    {
      label: "stage resize 960x790 to 1440x800",
      run: () => {
        const nodes = grouped(3, 3);
        const engine = createOrbitEngine();
        engine.setStage(STAGE);
        engine.setNodes(nodes);
        settle(engine, nodes, false);
        engine.setStage({ width: 1440, height: 800 });
        let frames = 0;
        while (engine.settling() && frames < 180) {
          expect(maxCoreOverlap(engine.step(DT, { moving: false, speed: 1 }), nodes)).toBeLessThanOrEqual(0.5);
          frames += 1;
        }
        expect(engine.settling()).toBe(false);
        expect(frames).toBeLessThanOrEqual(90);
      },
    },
    ...([
      [1, 15],
      [16, 30],
      [31, 45],
      [46, 60],
    ] as const).map(([from, to]) => ({
      label: `continuous edge drag frames ${from}-${to}`,
      run: () => {
        const nodes = grouped(3, 3);
        const engine = createOrbitEngine();
        engine.setStage(STAGE);
        engine.setNodes(nodes);
        settle(engine, nodes, true);
        for (let i = 1; i < from; i += 1) {
          engine.setStage({ width: Math.round(960 + (480 * i) / 60), height: Math.round(790 + (10 * i) / 60) });
          engine.step(DT, { moving: true, speed: 1 });
        }
        for (let i = from; i <= to; i += 1) {
          engine.setStage({ width: Math.round(960 + (480 * i) / 60), height: Math.round(790 + (10 * i) / 60) });
          expect(maxCoreOverlap(engine.step(DT, { moving: true, speed: 1 }), nodes)).toBeLessThanOrEqual(0.5);
        }
        if (to === 60) {
          let tail = 0;
          while (engine.settling() && tail < 180) {
            expect(maxCoreOverlap(engine.step(DT, { moving: true, speed: 1 }), nodes)).toBeLessThanOrEqual(0.5);
            tail += 1;
          }
          expect(engine.settling()).toBe(false);
          expect(tail).toBeLessThanOrEqual(90);
        }
      },
    })),
    {
      label: "resize during drop return",
      run: () => {
        const nodes = grouped(3, 3);
        const engine = createOrbitEngine();
        engine.setStage(STAGE);
        engine.setNodes(nodes);
        settle(engine, nodes, true);
        engine.setDrag({ id: "g0-0", point: { x: 20, y: 20 } });
        engine.step(DT, { moving: true, speed: 1 });
        engine.setDrag(null);
        for (let i = 0; i < 10; i += 1) engine.step(DT, { moving: true, speed: 1 });
        engine.setStage({ width: 1302, height: 790 });
        let dropFrames = 0;
        while (engine.settling() && dropFrames < 180) {
          expect(maxCoreOverlap(engine.step(DT, { moving: true, speed: 1 }), nodes)).toBeLessThanOrEqual(0.5);
          dropFrames += 1;
        }
        expect(engine.settling()).toBe(false);
        expect(dropFrames).toBeLessThanOrEqual(90);
      },
    },
  ])("keeps core clear during $label", ({ run }) => {
    run();
  }, 120_000);

  it("keeps untouched groups within 3.01 px/frame when adding a card to moving 4x3", () => {
    const base = grouped(4, 3);
    const engine = createOrbitEngine();
    engine.setStage(STAGE);
    engine.setNodes(base);
    let prev = settle(engine, base, false);
    const added = [...base, { id: "add0", satellite: false, size: NORMAL, groupId: "g0" }];
    engine.setNodes(added);
    let steps = 0;
    while (engine.settling() && steps < MAX_SETTLE) {
      const frame = engine.step(DT, { moving: true, speed: 1 });
      for (const n of base) {
        if (n.groupId === "g0") continue;
        const a = prev.points[n.id]!, b = frame.points[n.id]!;
        expect(Math.hypot(b.x - a.x, b.y - a.y), `${n.id} moving add step`).toBeLessThanOrEqual(3.01);
      }
      prev = frame;
      steps += 1;
    }
    expect(engine.settling()).toBe(false);
    assertValid(prev, added);
  });

  const splitSeeds = new Set([900014, 900018, 900435]);
  const seedRanges = [
    { from: 1, to: 1000, label: "1-1000" },
    { from: 1001, to: 2000, label: "1001-2000" },
    { from: 2001, to: 3000, label: "2001-3000" },
    { from: 3001, to: 4000, label: "3001-4000" },
    { from: 4001, to: 5000, label: "4001-5000" },
    { from: 5001, to: 6000, label: "5001-6000" },
    { from: 6001, to: Number.POSITIVE_INFINITY, label: "6001-end" },
  ];
  for (const seed of [900003, 900010, 900012, 900014, 900017, 900018, 900021, 900242, 900435]) {
    if (splitSeeds.has(seed)) {
      it.each(seedRanges)(`passes review regression seed ${seed} frames $label`, ({ from, to }) => {
        replayReviewSeed(seed, from, to);
      }, 120_000);
    } else {
      it(`passes review regression seed ${seed}`, () => {
        replayReviewSeed(seed);
      }, 120_000);
    }
  }
});
