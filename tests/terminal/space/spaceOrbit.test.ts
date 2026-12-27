import { describe, expect, it } from "vitest";
import type { SpaceMotion, SpacePose, SpaceQuat, SpaceTileInput } from "../../../src/features/terminal/space/spaceModel";
import { morphProgress } from "../../../src/features/terminal/space/spaceMorph";
import {
  advanceOrbitPhase,
  computeOrbitPlan,
  orbitFitCamera,
  orbitPhaseSpeeds,
  orbitPoses,
  ORBIT_TILE_SIZES,
  type SpaceOrbitPlan,
  type SpaceOrbitPoseOptions,
} from "../../../src/features/terminal/space/spaceOrbit";
import {
  openingOrientation,
  quatAxisAngle,
  quatIdentity,
  quatMultiply,
  quatNormalize,
  quatSlerp,
} from "../../../src/features/terminal/space/spaceTrackball";

type TermSpec = { id: string; group: string; parentId?: string; isAgent: boolean };

function buildInput(specs: TermSpec[], groupOrder?: string[]): SpaceTileInput {
  const groupIds = groupOrder ?? [...new Set(specs.map((spec) => spec.group))];
  return {
    groups: groupIds.map((id) => ({
      id,
      terminalIds: specs.filter((spec) => spec.group === id).map((spec) => spec.id),
    })),
    terminals: specs.map((spec) => ({ id: spec.id, parentId: spec.parentId, isAgent: spec.isAgent })),
  };
}

function fixture6(): SpaceTileInput {
  return buildInput([
    { id: "api-lead", group: "api", isAgent: false },
    { id: "api-tests", group: "api", parentId: "api-lead", isAgent: true },
    { id: "api-lint", group: "api", parentId: "api-lead", isAgent: true },
    { id: "web-lead", group: "web", isAgent: false },
    { id: "web-e2e", group: "web", parentId: "web-lead", isAgent: true },
    { id: "data-shell", group: "data", isAgent: false },
  ]);
}

function fixture22(): SpaceTileInput {
  return buildInput([
    { id: "api-lead", group: "api", isAgent: false },
    { id: "api-tests", group: "api", parentId: "api-lead", isAgent: true },
    { id: "api-lint", group: "api", parentId: "api-lead", isAgent: true },
    { id: "api-build", group: "api", parentId: "api-lead", isAgent: true },
    { id: "api-polish", group: "api", parentId: "api-lead", isAgent: true },
    { id: "api-fmt", group: "api", parentId: "api-lint", isAgent: true },
    { id: "api-types", group: "api", parentId: "api-lint", isAgent: true },
    { id: "api-shell", group: "api", isAgent: false },
    { id: "web-lead", group: "web", isAgent: false },
    { id: "web-ui", group: "web", parentId: "web-lead", isAgent: true },
    { id: "web-e2e", group: "web", parentId: "web-lead", isAgent: true },
    { id: "web-a11y", group: "web", parentId: "web-lead", isAgent: true },
    { id: "web-mobile", group: "web", parentId: "web-lead", isAgent: true },
    { id: "web-shell", group: "web", isAgent: false },
    { id: "infra-lead", group: "infra", isAgent: false },
    { id: "infra-deploy", group: "infra", parentId: "infra-lead", isAgent: true },
    { id: "infra-plan", group: "infra", parentId: "infra-lead", isAgent: true },
    { id: "infra-shell", group: "infra", isAgent: false },
    { id: "data-lead", group: "data", isAgent: false },
    { id: "data-audit", group: "data", parentId: "data-lead", isAgent: true },
    { id: "data-schema", group: "data", parentId: "data-lead", isAgent: true },
    { id: "data-shell", group: "data", isAgent: false },
  ]);
}

function fixture40(): SpaceTileInput {
  const base = fixture22();
  const extra: TermSpec[] = [
    { id: "api-cache", group: "api", parentId: "api-build", isAgent: true },
    { id: "api-worker", group: "api", parentId: "api-build", isAgent: true },
    { id: "api-query", group: "api", parentId: "api-lead", isAgent: true },
    { id: "api-shell-2", group: "api", isAgent: false },
    { id: "web-perf", group: "web", parentId: "web-lead", isAgent: true },
    { id: "web-css", group: "web", parentId: "web-ui", isAgent: true },
    { id: "web-i18n", group: "web", parentId: "web-ui", isAgent: true },
    { id: "web-shell-2", group: "web", isAgent: false },
    { id: "infra-cache", group: "infra", parentId: "infra-lead", isAgent: true },
    { id: "infra-ci", group: "infra", parentId: "infra-plan", isAgent: true },
    { id: "infra-dns", group: "infra", parentId: "infra-lead", isAgent: true },
    { id: "infra-shell-2", group: "infra", isAgent: false },
    { id: "data-etl", group: "data", parentId: "data-lead", isAgent: true },
    { id: "data-backfill", group: "data", parentId: "data-etl", isAgent: true },
    { id: "data-quality", group: "data", parentId: "data-lead", isAgent: true },
    { id: "data-export", group: "data", parentId: "data-etl", isAgent: true },
    { id: "data-shell-2", group: "data", isAgent: false },
    { id: "data-sync", group: "data", parentId: "data-lead", isAgent: true },
  ];
  const terminals = [...base.terminals, ...extra.map((term) => ({ id: term.id, parentId: term.parentId, isAgent: term.isAgent }))];
  const groups = base.groups.map((group) => ({
    id: group.id,
    terminalIds: [...group.terminalIds, ...extra.filter((term) => term.group === group.id).map((term) => term.id)],
  }));
  return { groups, terminals };
}

const FIXTURES: Array<[string, () => SpaceTileInput]> = [
  ["6", fixture6],
  ["22", fixture22],
  ["40", fixture40],
];

const VIEWPORT = { width: 1440, height: 900 };
const ZOOMS = [0.2, 0.36, 0.5, 0.74, 1] as const;

function overlaps(a: SpacePose, b: SpacePose, eps = 1e-6): boolean {
  return a.x < b.x + b.width - eps && a.x + a.width > b.x + eps
    && a.y < b.y + b.height - eps && a.y + a.height > b.y + eps;
}

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function randomQuat(rand: () => number): SpaceQuat {
  const axis = { x: rand() * 2 - 1, y: rand() * 2 - 1, z: rand() * 2 - 1 };
  if (Math.hypot(axis.x, axis.y, axis.z) < 0.05) axis.x = 1;
  return quatNormalize(quatAxisAngle(axis, rand() * Math.PI * 2));
}

function posesAt(
  plan: SpaceOrbitPlan,
  phase: { shared: number; group: number },
  orientation: SpaceQuat,
  z: number,
  extra: Partial<SpaceOrbitPoseOptions> = {},
) {
  return orbitPoses(plan, { phase, orientation, z, ...extra });
}

function expectNoOverlap(result: { poses: Readonly<Record<string, SpacePose>> }, label: string) {
  const ids = Object.keys(result.poses);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      expect(overlaps(result.poses[ids[i]], result.poses[ids[j]]), `${label}: ${ids[i]} vs ${ids[j]}`).toBe(false);
    }
  }
}

function expectPoseClose(a: SpacePose, b: SpacePose, eps: number) {
  expect(Math.abs(a.x - b.x)).toBeLessThan(eps);
  expect(Math.abs(a.y - b.y)).toBeLessThan(eps);
  expect(Math.abs(a.width - b.width)).toBeLessThan(eps);
  expect(Math.abs(a.height - b.height)).toBeLessThan(eps);
  expect(Math.abs(a.scale - b.scale)).toBeLessThan(eps);
  expect(Math.abs(a.fade - b.fade)).toBeLessThan(eps);
  expect(Math.abs(a.progress - b.progress)).toBeLessThan(eps);
}

const TOP = quatIdentity();
const SIDE = quatAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI / 2);
const BEHIND = quatAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI * 0.82);

describe("orbit plan geometry", () => {
  it.each(FIXTURES)("uses the approved orbit card sizes for %s terminals", (_name, make) => {
    expect(ORBIT_TILE_SIZES).toEqual({
      lead: { width: 720, height: 288 },
      shell: { width: 620, height: 224 },
      agent: { width: 660, height: 244 },
      grand: { width: 620, height: 224 },
    });
    const plan = computeOrbitPlan(make());
    for (const tile of Object.values(plan.tiles)) {
      expect({ width: tile.width, height: tile.height }).toEqual(ORBIT_TILE_SIZES[tile.kind]);
    }
    const top = posesAt(plan, { shared: 0.2, group: 0.4 }, TOP, 0.2);
    for (const tile of Object.values(plan.tiles)) {
      expect(top.poses[tile.id].width).toBeCloseTo(tile.width, 5);
      expect(top.poses[tile.id].height).toBeCloseTo(tile.height, 5);
    }
  });

  it("makes a root agent with children a lead, like spaceTiles", () => {
    const plan = computeOrbitPlan(buildInput([
      { id: "lead-agent", group: "g", isAgent: true },
      { id: "kid", group: "g", parentId: "lead-agent", isAgent: true },
      { id: "plain-shell", group: "g", isAgent: false },
    ]));
    expect(plan.tiles["lead-agent"].kind).toBe("lead");
    expect(plan.tiles.kid.kind).toBe("agent");
    expect(plan.tiles["plain-shell"].kind).toBe("shell");
    expect(plan.groups[0].leadId).toBe("lead-agent");
  });

  it.each(FIXTURES)("has no overlapping cards at z .2/.36/.5/.74/1 from the top for %s terminals", (_name, make) => {
    const input = make();
    const plan = computeOrbitPlan(input);
    expect(Object.keys(plan.tiles)).toHaveLength(input.terminals.length);
    expect(plan.order).toHaveLength(input.terminals.length);
    for (const z of ZOOMS) {
      for (let step = 0; step < 20; step++) {
        const phase = { shared: step * 0.73 + 0.11, group: step * 1.17 + 0.07 };
        const result = posesAt(plan, phase, TOP, z);
        expect(Object.keys(result.poses)).toHaveLength(input.terminals.length);
        expectNoOverlap(result, `${_name} z=${z} step=${step}`);
      }
    }
  });

  it.each(FIXTURES)("spreads windows without overlap at z>=.74 at any orientation and phase for %s terminals", (_name, make) => {
    const plan = computeOrbitPlan(make());
    const rand = lcg(0x1234 + _name.length);
    const orientations = [TOP, openingOrientation(), SIDE, BEHIND];
    for (let i = 0; i < 8; i++) orientations.push(randomQuat(rand));
    for (const z of [0.74, 1]) {
      for (const orientation of orientations) {
        for (let step = 0; step < 12; step++) {
          const phase = { shared: rand() * Math.PI * 2, group: rand() * Math.PI * 2 };
          const result = posesAt(plan, phase, orientation, z);
          expectNoOverlap(result, `${_name} z=${z} step=${step}`);
          for (const pose of Object.values(result.poses)) {
            expect(pose.scale).toBe(1);
            expect(pose.fade).toBe(0);
            expect(pose.progress).toBe(1);
            expect(pose.width).toBeCloseTo(960, 5);
            expect(pose.height).toBeCloseTo(540, 5);
          }
        }
      }
    }
  });

  it("fits the projected phase envelope centered in the viewport", () => {
    const rand = lcg(0x51f15e);
    for (const [name, make] of FIXTURES) {
      const plan = computeOrbitPlan(make());
      const opening = orbitFitCamera(plan, VIEWPORT, openingOrientation());
      const target = name === "6" ? [0.30, 0.34] : name === "22" ? [0.18, 0.21] : [0.145, 0.175];
      expect(opening.z).toBeGreaterThanOrEqual(target[0]);
      expect(opening.z).toBeLessThanOrEqual(target[1]);
      for (let n = 0; n < 24; n++) {
        const orientation = n === 0 ? openingOrientation() : randomQuat(rand);
        const camera = orbitFitCamera(plan, VIEWPORT, orientation);
        for (let step = 0; step < 6; step++) {
          const phase = { shared: rand() * Math.PI * 2, group: rand() * Math.PI * 2 };
          const result = posesAt(plan, phase, orientation, 0.2);
          for (const pose of Object.values(result.poses)) {
            const left = (pose.x - camera.x) * camera.z;
            const top = (pose.y - camera.y) * camera.z;
            const right = left + pose.width * camera.z;
            const bottom = top + pose.height * camera.z;
            expect(left).toBeGreaterThanOrEqual(13 - 1e-3);
            expect(top).toBeGreaterThanOrEqual(21 - 1e-3);
            expect(right).toBeLessThanOrEqual(VIEWPORT.width - 13 + 1e-3);
            expect(bottom).toBeLessThanOrEqual(VIEWPORT.height - 9 + 1e-3);
          }
        }
      }
    }
    const plan = computeOrbitPlan(fixture6());
    const huge: SpaceOrbitPlan = { ...plan, orbitRadius: 1e7 };
    expect(orbitFitCamera(huge, VIEWPORT, TOP).z).toBeCloseTo(0.04, 6);
  });

  it("projects ring curves and group label anchors", () => {
    const plan = computeOrbitPlan(fixture22());
    const result = posesAt(plan, { shared: 0.4, group: 1.2 }, TOP, 0.2);
    expect(result.labels).toHaveLength(4);
    expect(result.rings.filter((ring) => ring.kind === "shared")).toHaveLength(1);
    expect(result.rings.filter((ring) => ring.kind === "lead")).toHaveLength(4);
    for (const group of plan.groups) {
      const label = result.labels.find((item) => item.groupId === group.id)!;
      expect(label.count).toBe(group.tileIds.length);
      const lead = result.poses[group.leadId];
      expect(label.x).toBeCloseTo(lead.x + lead.width / 2, 5);
      expect(label.y).toBeCloseTo(lead.y, 5);
    }
    expect(result.rings[0].points.length).toBeGreaterThan(64);
    for (const ring of result.rings) {
      expect(ring.points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
    }
  });
});

describe("orbit morph and orientation", () => {
  it("grows cards from tile to window size continuously and applies offsets", () => {
    const plan = computeOrbitPlan(fixture22());
    const phase = { shared: 0.8, group: 1.4 };
    for (const z of ZOOMS) {
      const result = posesAt(plan, phase, TOP, z);
      for (const pose of Object.values(result.poses)) {
        expect(pose.progress).toBeCloseTo(morphProgress(z), 6);
      }
    }
    const grown = posesAt(plan, phase, TOP, 1, {
      windowSizes: { "api-lead": { width: 1000, height: 620 } },
    });
    expect(grown.poses["api-lead"].width).toBe(1000);
    expect(grown.poses["api-lead"].height).toBe(620);
    expect(grown.poses["web-lead"].width).toBe(960);
    expect(grown.poses["web-lead"].height).toBe(540);

    const base = posesAt(plan, phase, TOP, 0.5);
    const shifted = posesAt(plan, phase, TOP, 0.5, {
      tileOffsets: { "api-lead": { x: 37, y: -19 } },
    });
    const baseCx = base.poses["api-lead"].x + base.poses["api-lead"].width / 2;
    const baseCy = base.poses["api-lead"].y + base.poses["api-lead"].height / 2;
    const shiftedCx = shifted.poses["api-lead"].x + shifted.poses["api-lead"].width / 2;
    const shiftedCy = shifted.poses["api-lead"].y + shifted.poses["api-lead"].height / 2;
    expect(shiftedCx - baseCx).toBeCloseTo(37, 5);
    expect(shiftedCy - baseCy).toBeCloseTo(-19, 5);
    const shiftedLabel = shifted.labels.find((item) => item.groupId === "api")!;
    expect(shiftedLabel.x - base.labels.find((item) => item.groupId === "api")!.x).toBeCloseTo(37, 5);

    const flatTop = posesAt(plan, phase, TOP, 1);
    const flatSide = posesAt(plan, phase, SIDE, 1);
    expect(flatSide).toEqual(flatTop);
  });

  it("is continuous in z, phase and orientation", () => {
    const plan = computeOrbitPlan(fixture22());
    const phase = { shared: 0.8, group: 1.4 };
    const orientation = quatAxisAngle({ x: 1, y: 1, z: 0.4 }, 0.7);
    const delta = 1e-6;
    for (const z of [0.35, 0.36, 0.5, 0.74, 0.9, 1]) {
      const left = posesAt(plan, phase, orientation, z - delta);
      const right = posesAt(plan, phase, orientation, z + delta);
      for (const id of Object.keys(left.poses)) {
        expectPoseClose(left.poses[id], right.poses[id], 0.5);
      }
    }
    const base = posesAt(plan, phase, orientation, 0.5);
    const movedPhase = posesAt(plan, { shared: phase.shared + delta, group: phase.group + delta }, orientation, 0.5);
    const turned = posesAt(plan, phase, quatMultiply(quatAxisAngle({ x: 0.2, y: 1, z: 0.3 }, delta), orientation), 0.5);
    for (const id of Object.keys(base.poses)) {
      expectPoseClose(base.poses[id], movedPhase.poses[id], 0.5);
      expectPoseClose(base.poses[id], turned.poses[id], 0.5);
    }
  });

  it("puts every card centre on one line in side view", () => {
    const plan = computeOrbitPlan(fixture22());
    const result = posesAt(plan, { shared: 0.8, group: 1.7 }, SIDE, 0.2);
    for (const pose of Object.values(result.poses)) {
      expect(Math.abs(pose.y + pose.height / 2)).toBeLessThan(1e-5);
    }
  });

  it("keeps cards upright and never mirrored, also from behind", () => {
    const plan = computeOrbitPlan(fixture22());
    for (const orientation of [TOP, SIDE, BEHIND]) {
      const result = posesAt(plan, { shared: 1.4, group: 2.3 }, orientation, 0.2);
      for (const pose of Object.values(result.poses)) {
        expect(pose.width).toBeGreaterThan(0);
        expect(pose.height).toBeGreaterThan(0);
        expect(pose.width).toBeLessThanOrEqual(720 + 1e-5);
        expect(pose.height).toBeLessThanOrEqual(288 + 1e-5);
        expect(pose.scale).toBeGreaterThanOrEqual(0.8);
        expect(pose.scale).toBeLessThanOrEqual(1);
      }
    }
    const front = posesAt(plan, { shared: 1.4, group: 2.3 }, quatSlerp(TOP, BEHIND, 0.2), 0.2);
    const back = posesAt(plan, { shared: 1.4, group: 2.3 }, quatSlerp(TOP, BEHIND, 0.9), 0.2);
    for (const id of Object.keys(front.poses)) {
      expect(front.poses[id].width).toBeGreaterThan(0);
      expect(back.poses[id].width).toBeGreaterThan(0);
      expect(front.poses[id].height).toBeGreaterThan(0);
      expect(back.poses[id].height).toBeGreaterThan(0);
    }
  });

  it("bounds depth shrink and fade and fades them out as the disk flattens", () => {
    const plan = computeOrbitPlan(fixture22());
    const phase = { shared: 0.5, group: 1.1 };
    const top = posesAt(plan, phase, TOP, 0.2);
    for (const pose of Object.values(top.poses)) {
      expect(pose.scale).toBe(1);
      expect(pose.fade).toBe(0);
    }
    const tilted = posesAt(plan, phase, SIDE, 0.2);
    const poses = Object.values(tilted.poses);
    expect(poses.some((pose) => pose.scale < 0.99)).toBe(true);
    expect(poses.some((pose) => pose.fade > 0.01)).toBe(true);
    for (const pose of poses) {
      expect(pose.scale).toBeGreaterThanOrEqual(0.8);
      expect(pose.scale).toBeLessThanOrEqual(1);
      expect(pose.fade).toBeGreaterThanOrEqual(0);
      expect(pose.fade).toBeLessThanOrEqual(0.25);
    }
    const half = posesAt(plan, phase, SIDE, 0.5);
    const maxFade = (result: { poses: Readonly<Record<string, SpacePose>> }) =>
      Math.max(...Object.values(result.poses).map((pose) => pose.fade));
    expect(maxFade(half)).toBeLessThan(maxFade(tilted));
    for (const z of [0.74, 1]) {
      const flat = posesAt(plan, phase, SIDE, z);
      for (const pose of Object.values(flat.poses)) {
        expect(pose.scale).toBe(1);
        expect(pose.fade).toBe(0);
        expect(pose.progress).toBe(1);
      }
    }
    const slightlyTilted = posesAt(plan, phase, quatAxisAngle({ x: 1, y: 0, z: 0 }, 0.12), 0.2);
    const maxShrink = (result: { poses: Readonly<Record<string, SpacePose>> }) =>
      Math.max(...Object.values(result.poses).map((pose) => 1 - pose.scale));
    expect(maxShrink(slightlyTilted)).toBeLessThan(maxShrink(tilted));
  });

  it("orders cards by depth while cards are small", () => {
    const plan = computeOrbitPlan(fixture22());
    const result = posesAt(plan, { shared: 0.7, group: 1.5 }, openingOrientation(), 0.2);
    const entries = Object.entries(result.poses);
    const sortedOrders = entries.map(([, pose]) => pose.order).sort((a, b) => a - b);
    expect(sortedOrders).toEqual(entries.map((_, i) => i));
    const byOrder = [...entries].sort((a, b) => a[1].order - b[1].order);
    for (let i = 1; i < byOrder.length; i++) {
      const prevY = byOrder[i - 1][1].y + byOrder[i - 1][1].height / 2;
      const nextY = byOrder[i][1].y + byOrder[i][1].height / 2;
      expect(prevY).toBeLessThanOrEqual(nextY + 1e-5);
    }
  });
});

describe("orbit phase motion", () => {
  it("matches the mock speeds and keeps the phase when motion is off", () => {
    const TAU = Math.PI * 2;
    expect(orbitPhaseSpeeds("lively")).toEqual({ shared: TAU / 240, group: TAU / 105 });
    expect(orbitPhaseSpeeds("calm")).toEqual({ shared: TAU / 380, group: TAU / 170 });
    expect(orbitPhaseSpeeds("off")).toEqual({ shared: 0, group: 0 });
    const motions: SpaceMotion[] = ["off", "calm", "lively"];
    expect(motions.map((motion) => orbitPhaseSpeeds(motion).shared)).toEqual([0, TAU / 380, TAU / 240]);
    const phase = { shared: 1.25, group: 2.5 };
    const kept = advanceOrbitPhase(phase, "off", 2);
    expect(kept).toEqual(phase);
    const moved = advanceOrbitPhase(phase, "lively", 2);
    expect(moved.shared - phase.shared).toBeCloseTo((TAU / 240) * 2);
    expect(moved.group - phase.group).toBeCloseTo((TAU / 105) * 2);
    const calm = advanceOrbitPhase(phase, "calm", 2);
    expect(calm.shared - phase.shared).toBeLessThan(moved.shared - phase.shared);
  });

  it("keeps poses identical for the same phase and changes them when phase moves", () => {
    const plan = computeOrbitPlan(fixture6());
    const a = posesAt(plan, { shared: 2.1, group: 0.7 }, TOP, 0.2);
    const b = posesAt(plan, { shared: 2.1, group: 0.7 }, TOP, 0.2);
    expect(a).toEqual(b);
    const moved = posesAt(plan, { shared: 2.6, group: 0.9 }, TOP, 0.2);
    expect(a.poses["api-lead"].x).not.toBeCloseTo(moved.poses["api-lead"].x, 1);
  });
});

describe("orbit edge inputs", () => {
  it("handles empty, single-group and orphan inputs", () => {
    const emptyPlan = computeOrbitPlan({ groups: [], terminals: [] });
    expect(emptyPlan.groups).toEqual([]);
    expect(emptyPlan.order).toEqual([]);
    expect(emptyPlan.tiles).toEqual({});
    expect(orbitFitCamera(emptyPlan, VIEWPORT, TOP).z).toBeGreaterThan(0);
    const emptyPoses = posesAt(emptyPlan, { shared: 0, group: 0 }, TOP, 0.2);
    expect(emptyPoses).toEqual({ poses: {}, rings: [], labels: [] });

    const singleInput = buildInput([
      { id: "lead", group: "solo", isAgent: false },
      { id: "kid", group: "solo", parentId: "lead", isAgent: true },
    ]);
    const singlePlan = computeOrbitPlan(singleInput);
    expect(singlePlan.groups).toHaveLength(1);
    expect(singlePlan.orbitRadius).toBe(0);
    expect(singlePlan.fit.radius).toBeGreaterThan(0);
    const single = posesAt(singlePlan, { shared: 0.3, group: 0.9 }, TOP, 0.2);
    expect(Object.keys(single.poses)).toHaveLength(2);
    expect(single.rings.some((ring) => ring.kind === "shared")).toBe(false);
    expect(single.rings.some((ring) => ring.kind === "lead")).toBe(true);
    expect(single.labels).toHaveLength(1);
    expect(single.labels[0].count).toBe(2);
    expect(overlaps(single.poses.lead, single.poses.kid)).toBe(false);

    const orphanInput: SpaceTileInput = {
      groups: [{ id: "g", terminalIds: ["missing", "agent"] }, { id: "empty", terminalIds: [] }],
      terminals: [
        { id: "agent", parentId: "ghost", isAgent: true },
        { id: "lonely", isAgent: false },
        { id: "kid", parentId: "missing-parent", isAgent: true },
      ],
    };
    const orphanPlan: SpaceOrbitPlan = computeOrbitPlan(orphanInput);
    expect(orphanPlan.groups.map((group) => group.id)).toEqual(["g", "__ungrouped__"]);
    expect(Object.keys(orphanPlan.tiles)).toHaveLength(3);
    expect(orphanPlan.tiles.agent.kind).toBe("agent");
    expect(orphanPlan.tiles.lonely.kind).toBe("shell");
    const orphanPoses = posesAt(orphanPlan, { shared: 1.1, group: 2.7 }, TOP, 0.2);
    expect(Object.keys(orphanPoses.poses).sort()).toEqual(["agent", "kid", "lonely"]);
    expect(overlaps(orphanPoses.poses.agent, orphanPoses.poses.lonely)).toBe(false);
    expect(overlaps(orphanPoses.poses.kid, orphanPoses.poses.lonely)).toBe(false);

    const cycleInput = buildInput([
      { id: "a", group: "loop", parentId: "b", isAgent: true },
      { id: "b", group: "loop", parentId: "a", isAgent: true },
    ]);
    const cyclePlan = computeOrbitPlan(cycleInput);
    const cyclePoses = posesAt(cyclePlan, { shared: 0.4, group: 0.4 }, TOP, 0.2);
    expect(Object.keys(cyclePoses.poses).sort()).toEqual(["a", "b"]);
    expect(Number.isFinite(cyclePoses.poses.a.x)).toBe(true);
    expect(Number.isFinite(cyclePoses.poses.b.x)).toBe(true);
  });
});
