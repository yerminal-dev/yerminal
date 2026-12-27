import { describe, expect, it } from "vitest";
import type { SpaceMotion, SpacePose, SpaceQuat, SpaceTileInput } from "../../../src/features/terminal/space/spaceModel";
import {
  advanceOrbitPhase,
  computeOrbitPlan,
  orbitFitZoom,
  orbitPhaseSpeeds,
  orbitPoses,
  type SpaceOrbitPlan,
} from "../../../src/features/terminal/space/spaceOrbit";
import {
  quatAxisAngle,
  quatIdentity,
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

const TOP = quatIdentity();
const SIDE = quatAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI / 2);
const BEHIND = quatAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI * 0.82);

describe("orbit plan geometry", () => {
  it.each(FIXTURES)("has no overlapping cards from the top for %s terminals at many phases", (_name, make) => {
    const input = make();
    const plan = computeOrbitPlan(input);
    expect(Object.keys(plan.tiles)).toHaveLength(input.terminals.length);
    expect(plan.order).toHaveLength(input.terminals.length);
    for (let step = 0; step < 30; step++) {
      const phase = { shared: step * 0.73 + 0.11, group: step * 1.17 + 0.07 };
      const result = orbitPoses(plan, phase, TOP, 0.2);
      const ids = Object.keys(result.poses);
      expect(ids).toHaveLength(input.terminals.length);
      for (const id of ids) {
        expect(result.poses[id].scale).toBeCloseTo(1, 6);
        expect(result.poses[id].fade).toBeCloseTo(0, 6);
        expect(result.poses[id].progress).toBe(0);
      }
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          expect(overlaps(result.poses[ids[i]], result.poses[ids[j]]), `${ids[i]} vs ${ids[j]} @ ${step}`).toBe(false);
        }
      }
    }
  });

  it("keeps all cards and group labels inside fit bounds at random orientations", () => {
    const rand = lcg(0x51f15e);
    for (const [, make] of FIXTURES) {
      const plan = computeOrbitPlan(make());
      expect(plan.fit.radius).toBeGreaterThan(0);
      expect(plan.fit.x).toBe(0);
      expect(plan.fit.y).toBe(0);
      expect(plan.bounds.width).toBeCloseTo(plan.fit.radius * 2);
      expect(plan.bounds.height).toBeCloseTo(plan.fit.radius * 2);
      for (let n = 0; n < 45; n++) {
        const orientation = randomQuat(rand);
        const result = orbitPoses(plan, { shared: rand() * 6.28, group: rand() * 6.28 }, orientation, 0.2);
        for (const pose of Object.values(result.poses)) {
          const corners = [
            [pose.x, pose.y],
            [pose.x + pose.width, pose.y],
            [pose.x, pose.y + pose.height],
            [pose.x + pose.width, pose.y + pose.height],
          ];
          for (const [x, y] of corners) {
            expect(Math.hypot(x, y)).toBeLessThanOrEqual(plan.fit.radius + 1e-4);
          }
        }
        for (const ring of result.rings) {
          for (const point of ring.points) {
            expect(Math.hypot(point.x, point.y)).toBeLessThanOrEqual(plan.fit.radius + 1e-4);
          }
        }
        for (const label of result.labels) {
          expect(Math.hypot(label.x, label.y)).toBeLessThanOrEqual(plan.fit.radius + 1e-4);
        }
      }
    }
  });

  it("projects ring curves and group label anchors", () => {
    const plan = computeOrbitPlan(fixture22());
    const result = orbitPoses(plan, { shared: 0.4, group: 1.2 }, TOP, 0.2);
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

  it("reports a finite fit zoom in the card range for 6, 22 and 40 terminals", () => {
    for (const [, make] of FIXTURES) {
      const plan = computeOrbitPlan(make());
      const zoom = orbitFitZoom(plan, { width: 1440, height: 900 });
      expect(zoom).toBeGreaterThanOrEqual(0.08);
      expect(zoom).toBeLessThanOrEqual(0.354);
    }
  });
});

describe("orbit orientation and depth", () => {
  it("puts every card centre on one line in side view", () => {
    const plan = computeOrbitPlan(fixture22());
    const result = orbitPoses(plan, { shared: 0.8, group: 1.7 }, SIDE, 0.2);
    for (const pose of Object.values(result.poses)) {
      expect(Math.abs(pose.y + pose.height / 2)).toBeLessThan(1e-5);
    }
  });

  it("keeps cards upright and never mirrored, also from behind", () => {
    const plan = computeOrbitPlan(fixture22());
    for (const orientation of [TOP, SIDE, BEHIND]) {
      const result = orbitPoses(plan, { shared: 1.4, group: 2.3 }, orientation, 0.2);
      for (const pose of Object.values(result.poses)) {
        expect(pose.width).toBeGreaterThan(0);
        expect(pose.height).toBeGreaterThan(0);
        expect(pose.width).toBeLessThanOrEqual(960 + 1e-5);
        expect(pose.height).toBeLessThanOrEqual(296 + 1e-5);
        expect(pose.scale).toBeGreaterThanOrEqual(0.8);
        expect(pose.scale).toBeLessThanOrEqual(1);
      }
    }
    // Positive width/height on the same rect keeps the card unmirrored when the disk turns over.
    const front = orbitPoses(plan, { shared: 1.4, group: 2.3 }, quatSlerp(TOP, BEHIND, 0.2), 0.2);
    const back = orbitPoses(plan, { shared: 1.4, group: 2.3 }, quatSlerp(TOP, BEHIND, 0.9), 0.2);
    for (const id of Object.keys(front.poses)) {
      expect(front.poses[id].width).toBeGreaterThan(0);
      expect(back.poses[id].width).toBeGreaterThan(0);
      expect(front.poses[id].height).toBeGreaterThan(0);
      expect(back.poses[id].height).toBeGreaterThan(0);
    }
  });

  it("bounds depth shrink and fade, and removes them at progress 1", () => {
    const plan = computeOrbitPlan(fixture22());
    const top = orbitPoses(plan, { shared: 0.5, group: 1.1 }, TOP, 0.2);
    for (const pose of Object.values(top.poses)) {
      expect(pose.scale).toBe(1);
      expect(pose.fade).toBe(0);
    }
    const tilted = orbitPoses(plan, { shared: 0.5, group: 1.1 }, SIDE, 0.2);
    const poses = Object.values(tilted.poses);
    expect(poses.some((pose) => pose.scale < 0.99)).toBe(true);
    expect(poses.some((pose) => pose.fade > 0.01)).toBe(true);
    for (const pose of poses) {
      expect(pose.scale).toBeGreaterThanOrEqual(0.8);
      expect(pose.scale).toBeLessThanOrEqual(1);
      expect(pose.fade).toBeGreaterThanOrEqual(0);
      expect(pose.fade).toBeLessThanOrEqual(0.25);
    }
    for (const progress of [0.5, 1]) {
      const faded = orbitPoses(plan, { shared: 0.5, group: 1.1 }, SIDE, 0.2, progress);
      for (const pose of Object.values(faded.poses)) {
        expect(pose.scale).toBeGreaterThanOrEqual(0.8);
        expect(pose.fade).toBeLessThan(0.2501);
      }
    }
    const off = orbitPoses(plan, { shared: 0.5, group: 1.1 }, SIDE, 0.2, 1);
    for (const pose of Object.values(off.poses)) {
      expect(pose.scale).toBe(1);
      expect(pose.fade).toBe(0);
    }
    // A small tilt shrinks less than an edge-on view.
    const slightlyTilted = orbitPoses(plan, { shared: 0.5, group: 1.1 }, quatAxisAngle({ x: 1, y: 0, z: 0 }, 0.12), 0.2);
    const maxShrink = (result: ReturnType<typeof orbitPoses>) =>
      Math.max(...Object.values(result.poses).map((pose) => 1 - pose.scale));
    expect(maxShrink(slightlyTilted)).toBeLessThan(maxShrink(tilted));
    // Zooming into the terminal also fades depth away.
    const zoomed = orbitPoses(plan, { shared: 0.5, group: 1.1 }, SIDE, 0.8);
    for (const pose of Object.values(zoomed.poses)) {
      expect(pose.scale).toBe(1);
      expect(pose.fade).toBe(0);
      expect(pose.progress).toBe(0);
    }
  });

  it("orders cards by depth, far first and near last", () => {
    const plan = computeOrbitPlan(fixture22());
    const home = quatAxisAngle({ x: 1, y: 0, z: 0 }, -55 * (Math.PI / 180));
    const result = orbitPoses(plan, { shared: 0.7, group: 1.5 }, home, 0.2);
    const entries = Object.entries(result.poses);
    const sortedOrders = entries.map(([, pose]) => pose.order).sort((a, b) => a - b);
    expect(sortedOrders).toEqual(entries.map((_, i) => i));
    const byOrder = [...entries].sort((a, b) => a[1].order - b[1].order);
    for (let i = 1; i < byOrder.length; i++) {
      const prevY = byOrder[i - 1][1].y + byOrder[i - 1][1].height / 2;
      const nextY = byOrder[i][1].y + byOrder[i][1].height / 2;
      expect(prevY).toBeLessThanOrEqual(nextY + 1e-5);
    }
    const side = orbitPoses(plan, { shared: 0.7, group: 1.5 }, SIDE, 0.2);
    const sideOrders = Object.values(side.poses).map((pose) => pose.order).sort((a, b) => a - b);
    expect(sideOrders).toEqual(entries.map((_, i) => i));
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
    const kept = advanceOrbitPhase(phase, "off", 10);
    expect(kept).toEqual(phase);
    const moved = advanceOrbitPhase(phase, "lively", 2);
    expect(moved.shared - phase.shared).toBeCloseTo((TAU / 240) * 2);
    expect(moved.group - phase.group).toBeCloseTo((TAU / 105) * 2);
    const calm = advanceOrbitPhase(phase, "calm", 2);
    expect(calm.shared - phase.shared).toBeLessThan(moved.shared - phase.shared);
  });

  it("keeps poses identical for the same phase, including a numeric phase", () => {
    const plan = computeOrbitPlan(fixture6());
    const a = orbitPoses(plan, { shared: 2.1, group: 0.7 }, TOP, 0.2);
    const b = orbitPoses(plan, { shared: 2.1, group: 0.7 }, TOP, 0.2);
    expect(a).toEqual(b);
    const numeric = orbitPoses(plan, 0.9, TOP, 0.2);
    const moved = orbitPoses(plan, 1.4, TOP, 0.2);
    expect(numeric.poses["api-lead"].x).not.toBeCloseTo(moved.poses["api-lead"].x, 1);
  });
});

describe("orbit edge inputs", () => {
  it("handles empty, single-group and orphan inputs", () => {
    const emptyPlan = computeOrbitPlan({ groups: [], terminals: [] });
    expect(emptyPlan.groups).toEqual([]);
    expect(emptyPlan.order).toEqual([]);
    expect(emptyPlan.tiles).toEqual({});
    expect(orbitFitZoom(emptyPlan, { width: 1440, height: 900 })).toBeGreaterThan(0);
    const emptyPoses = orbitPoses(emptyPlan, 0, TOP, 0.2);
    expect(emptyPoses).toEqual({ poses: {}, rings: [], labels: [] });

    const singleInput = buildInput([
      { id: "lead", group: "solo", isAgent: false },
      { id: "kid", group: "solo", parentId: "lead", isAgent: true },
    ]);
    const singlePlan = computeOrbitPlan(singleInput);
    expect(singlePlan.groups).toHaveLength(1);
    expect(singlePlan.orbitRadius).toBe(0);
    expect(singlePlan.fit.radius).toBeGreaterThan(0);
    const single = orbitPoses(singlePlan, { shared: 0.3, group: 0.9 }, TOP, 0.2);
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
    expect(orphanPlan.groups.map((group) => group.id)).toEqual(["g", "__ungrouped"]);
    expect(Object.keys(orphanPlan.tiles)).toHaveLength(3);
    expect(orphanPlan.tiles.agent.kind).toBe("agent");
    expect(orphanPlan.tiles.lonely.kind).toBe("shell");
    const orphanPoses = orbitPoses(orphanPlan, { shared: 1.1, group: 2.7 }, TOP, 0.2);
    expect(Object.keys(orphanPoses.poses).sort()).toEqual(["agent", "kid", "lonely"]);
    expect(overlaps(orphanPoses.poses.agent, orphanPoses.poses.lonely)).toBe(false);
    expect(overlaps(orphanPoses.poses.kid, orphanPoses.poses.lonely)).toBe(false);

    const cycleInput = buildInput([
      { id: "a", group: "loop", parentId: "b", isAgent: true },
      { id: "b", group: "loop", parentId: "a", isAgent: true },
    ]);
    const cyclePlan = computeOrbitPlan(cycleInput);
    const cyclePoses = orbitPoses(cyclePlan, 0.4, TOP, 0.2);
    expect(Object.keys(cyclePoses.poses).sort()).toEqual(["a", "b"]);
    expect(Number.isFinite(cyclePoses.poses.a.x)).toBe(true);
    expect(Number.isFinite(cyclePoses.poses.b.x)).toBe(true);
  });
});
