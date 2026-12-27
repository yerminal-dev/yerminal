import type { SpaceMotion, SpacePose, SpaceQuat, SpaceTileInput, SpaceTileKind, SpaceTileTerminal } from "./spaceModel";
import type { SpacePoint, SpaceRect } from "./spaceTypes";
import { quatNormalize, quatRotatePoint } from "./spaceTrackball";

export type SpaceOrbitTile = {
  id: string; groupId: string; parentId?: string; depth: number; kind: SpaceTileKind;
  width: number; height: number; radius: number; angle: number;
};
export type SpaceOrbitGroup = {
  id: string; leadId: string; tileIds: readonly string[];
  innerRadius: number; outerRadius: number; disc: number; offset: number; theta: number;
};
export type SpaceOrbitFit = { x: number; y: number; radius: number };
export type SpaceOrbitPlan = {
  tiles: Readonly<Record<string, SpaceOrbitTile>>;
  groups: readonly SpaceOrbitGroup[];
  order: readonly string[];
  orbitRadius: number;
  fit: SpaceOrbitFit;
  bounds: SpaceRect;
};
export type SpaceOrbitPhase = { shared: number; group: number };
export type SpaceOrbitSpeeds = { shared: number; group: number };
export type SpaceOrbitPhaseInput = number | Partial<SpaceOrbitPhase>;
export type SpaceOrbitRing = { id: string; kind: "shared" | "lead"; groupId?: string; points: readonly SpacePoint[] };
export type SpaceOrbitLabel = { groupId: string; x: number; y: number; count: number };
export type SpaceOrbitPoseResult = {
  poses: Readonly<Record<string, SpacePose>>;
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
};

export const ORBIT_TILE_SIZES: Readonly<Record<SpaceTileKind, { width: number; height: number }>> = {
  lead: { width: 960, height: 296 }, shell: { width: 726, height: 194 },
  agent: { width: 748, height: 214 }, grand: { width: 690, height: 178 },
};
export const ORBIT_TURN_SECONDS = {
  shared: { calm: 380, lively: 240 }, group: { calm: 170, lively: 105 },
} as const;
export const ORBIT_MAX_SHRINK = 0.2;
export const ORBIT_MAX_FADE = 0.25;
export const ORBIT_FIT_MAX_ZOOM = 0.354;
export const ORBIT_FIT_MIN_ZOOM = 0.08;
export const ORBIT_FIT_PADDING = { side: 14, top: 22, bottom: 10 } as const;
export const ORBIT_Z0 = 0.36;
export const ORBIT_Z1 = 0.74;
const TAU = Math.PI * 2, CARD_GAP = 6, GROUP_GAP = 20, GROUP_ANGLE_STEP = 0.37;
const SHARED_SEGMENTS = 128, RING_SEGMENTS = 96;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
function mod(value: number, period: number): number {
  return ((value % period) + period) % period;
}

function pairNeed(a: SpaceOrbitTile, b: SpaceOrbitTile): number {
  return Math.hypot((a.width + b.width) / 2, (a.height + b.height) / 2) + CARD_GAP;
}

function computeDepths(byId: Map<string, SpaceTileTerminal>): Map<string, number> {
  const depths = new Map<string, number>();
  for (const id of byId.keys()) {
    const seen = new Set<string>([id]);
    let current = byId.get(id);
    let depth = 0;
    let guard = 0;
    while (current?.parentId && guard++ < 32) {
      const parentId = current.parentId;
      if (seen.has(parentId)) break;
      seen.add(parentId);
      depth++;
      const parent = byId.get(parentId);
      if (!parent) break;
      current = parent;
    }
    depths.set(id, depth);
  }
  return depths;
}

function kindFor(term: SpaceTileTerminal, depth: number, hasChildren: boolean): SpaceTileKind {
  const hasParent = Boolean(term.parentId && term.parentId !== term.id);
  if (!hasParent && !term.isAgent && hasChildren) return "lead";
  if (hasParent || term.isAgent) return depth >= 2 ? "grand" : "agent";
  return "shell";
}

function orderInner(inner: SpaceTileTerminal[], outer: SpaceTileTerminal[]): SpaceTileTerminal[] {
  if (inner.length <= 2 || outer.length === 0) return inner.slice();
  const withGrand = new Set(outer.map((tile) => tile.parentId).filter(Boolean));
  const parents = inner.filter((tile) => withGrand.has(tile.id));
  const plain = inner.filter((tile) => !withGrand.has(tile.id));
  if (parents.length === 0 || plain.length === 0) return inner.slice();
  const n = inner.length;
  const slots: Array<SpaceTileTerminal | null> = new Array(n).fill(null);
  if (parents.length === 1) {
    slots[Math.min(n - 1, Math.max(1, Math.floor((n - 1) * 0.45)))] = parents[0];
  } else if (parents.length === 2 && n >= 4) {
    slots[1] = parents[0]; slots[Math.min(n - 1, 3)] = parents[1];
  } else {
    for (let i = 0; i < parents.length; i++) {
      let slot = Math.min(n - 1, Math.round(((i + 0.5) / parents.length) * (n - 1)));
      while (slot < n && slots[slot]) slot++;
      if (slot >= n) { slot = 0; while (slot < n && slots[slot]) slot++; }
      slots[slot] = parents[i];
    }
  }
  let nextPlain = 0;
  for (let i = 0; i < n; i++) if (!slots[i]) slots[i] = plain[nextPlain++];
  return slots as SpaceTileTerminal[];
}

type BuiltGroup = {
  group: SpaceOrbitGroup; leadTile: SpaceOrbitTile;
  tiles: Map<string, SpaceOrbitTile>; terms: SpaceTileTerminal[];
};

function buildGroupShape(
  id: string, groupIndex: number, terms: SpaceTileTerminal[],
  byId: Map<string, SpaceTileTerminal>, depths: Map<string, number>, parentIds: Set<string>,
): BuiltGroup {
  const idSet = new Set(terms.map((tile) => tile.id));
  const childrenInGroup = new Map<string, number>();
  for (const tile of terms) {
    if (tile.parentId && tile.parentId !== tile.id && idSet.has(tile.parentId)) {
      childrenInGroup.set(tile.parentId, (childrenInGroup.get(tile.parentId) ?? 0) + 1);
    }
  }
  const roots = terms.filter((tile) => !tile.parentId || tile.parentId === tile.id || !idSet.has(tile.parentId));
  const lead = roots.find((tile) => (childrenInGroup.get(tile.id) ?? 0) > 0) ?? roots[0] ?? terms[0];

  const tiles = new Map<string, SpaceOrbitTile>();
  for (const term of terms) {
    const depth = depths.get(term.id) ?? 0;
    const kind = kindFor(term, depth, parentIds.has(term.id));
    const size = ORBIT_TILE_SIZES[kind];
    tiles.set(term.id, {
      id: term.id, groupId: id, parentId: term.parentId, depth, kind,
      width: size.width, height: size.height, radius: 0, angle: 0,
    });
  }
  const leadTile = tiles.get(lead.id)!;
  const innerTerms: SpaceTileTerminal[] = [];
  const outerTerms: SpaceTileTerminal[] = [];
  for (const term of terms) {
    if (term.id === lead.id) continue;
    const parentInGroup = Boolean(term.parentId && term.parentId !== term.id && idSet.has(term.parentId));
    if (parentInGroup && term.parentId !== lead.id) outerTerms.push(term);
    else innerTerms.push(term);
  }
  const orderedInner = orderInner(innerTerms, outerTerms);
  const innerAngle = new Map<string, number>();
  const innerTiles: SpaceOrbitTile[] = [];
  orderedInner.forEach((term, index) => {
    const tile = tiles.get(term.id)!;
    tile.angle = -Math.PI / 2 + (TAU * (index + 0.5)) / orderedInner.length;
    innerAngle.set(tile.id, tile.angle);
    innerTiles.push(tile);
  });

  let innerRadius = 0;
  if (innerTiles.length > 0) {
    for (const tile of innerTiles) {
      innerRadius = Math.max(innerRadius, pairNeed(leadTile, tile));
    }
    for (let i = 0; i < innerTiles.length; i++) {
      for (let j = i + 1; j < innerTiles.length; j++) {
        const a = innerTiles[i];
        const b = innerTiles[j];
        const chord = 2 * Math.abs(Math.sin((a.angle - b.angle) / 2));
        if (chord > 1e-6) innerRadius = Math.max(innerRadius, pairNeed(a, b) / chord);
      }
    }
    for (const tile of innerTiles) tile.radius = innerRadius;
  }

  const outerTiles: SpaceOrbitTile[] = outerTerms.map((term) => tiles.get(term.id)!);
  let outerRadius = 0;
  if (outerTiles.length > 0) {
    const leadOuter = Math.max(...outerTiles.map((tile) => pairNeed(leadTile, tile)));
    let innerOuter = 0;
    for (const a of innerTiles) {
      for (const b of outerTiles) innerOuter = Math.max(innerOuter, pairNeed(a, b));
    }
    let pairReq = 0;
    for (let i = 0; i < outerTiles.length; i++) {
      for (let j = i + 1; j < outerTiles.length; j++) {
        pairReq = Math.max(pairReq, pairNeed(outerTiles[i], outerTiles[j]));
      }
    }
    const pairRadius = outerTiles.length >= 2
      ? (pairReq / (2 * Math.sin(Math.PI / outerTiles.length))) * 1.001 : 0;
    outerRadius = Math.max(leadOuter, innerTiles.length > 0 ? innerRadius + innerOuter : 0, pairRadius);
    const minGap = outerTiles.length >= 2
      ? 2 * Math.asin(clamp(pairReq / (2 * outerRadius), 0, 1)) : 0;
    const ancestorAngle = (term: SpaceTileTerminal): number => {
      let current: SpaceTileTerminal | undefined = term;
      const seen = new Set<string>();
      let guard = 0;
      while (current && guard++ < 32 && !seen.has(current.id)) {
        seen.add(current.id);
        const parentId = current.parentId;
        if (!parentId || parentId === lead.id) return 0;
        if (innerAngle.has(parentId)) return innerAngle.get(parentId)!;
        if (!idSet.has(parentId)) return 0;
        current = byId.get(parentId);
      }
      return 0;
    };

    const siblings = new Map<string, SpaceTileTerminal[]>();
    for (const term of outerTerms) {
      const key = term.parentId ?? "";
      if (!siblings.has(key)) siblings.set(key, []);
      siblings.get(key)!.push(term);
    }
    const preferred = new Map<string, number>();
    const preferredGap = Math.max(minGap, 0.05);
    for (const list of siblings.values()) {
      const base = ancestorAngle(list[0]);
      list.forEach((term, index) => {
        preferred.set(term.id, mod(base + (index - (list.length - 1) / 2) * preferredGap, TAU));
      });
    }
    const entries = outerTiles.map((tile, index) => ({ tile, index, pref: preferred.get(tile.id) ?? 0 }));
    entries.sort((a, b) => a.pref - b.pref || a.index - b.index);
    if (entries.length === 1) {
      entries[0].tile.angle = entries[0].pref;
    } else {
      const gaps = entries.map((entry, i) => {
        const next = entries[(i + 1) % entries.length].pref + (i + 1 === entries.length ? TAU : 0);
        return next - entry.pref;
      });
      const slack = Math.max(0, TAU - entries.length * minGap);
      const scale = slack / TAU;
      let cursor = entries[0].pref;
      for (let i = 0; i < entries.length; i++) {
        entries[i].tile.angle = cursor;
        cursor += minGap + gaps[i] * scale;
      }
    }
    for (const tile of outerTiles) tile.radius = outerRadius;
  }

  let disc = 0;
  for (const tile of tiles.values()) {
    const reach = tile.radius + Math.hypot(tile.width / 2, tile.height / 2);
    if (reach > disc) disc = reach;
  }

  return {
    group: {
      id, leadId: lead.id, tileIds: terms.map((term) => term.id), innerRadius,
      outerRadius: outerTiles.length > 0 ? outerRadius : 0, disc, offset: 0,
      theta: groupIndex * GROUP_ANGLE_STEP,
    },
    leadTile, tiles, terms,
  };
}

export function computeOrbitPlan(input: SpaceTileInput): SpaceOrbitPlan {
  const byId = new Map<string, SpaceTileTerminal>();
  for (const terminal of input.terminals) if (!byId.has(terminal.id)) byId.set(terminal.id, terminal);
  const depths = computeDepths(byId);
  const parentIds = new Set<string>();
  for (const terminal of byId.values()) {
    if (terminal.parentId && terminal.parentId !== terminal.id) parentIds.add(terminal.parentId);
  }
  const assigned = new Set<string>();
  const groups: Array<{ id: string; terms: SpaceTileTerminal[] }> = [];
  const usedGroupIds = new Set<string>();
  for (const source of input.groups) {
    if (usedGroupIds.has(source.id)) continue;
    const terms: SpaceTileTerminal[] = [];
    for (const id of source.terminalIds) {
      const term = byId.get(id);
      if (!term || assigned.has(id)) continue;
      assigned.add(id); terms.push(term);
    }
    if (terms.length === 0) continue;
    usedGroupIds.add(source.id); groups.push({ id: source.id, terms });
  }
  const ungrouped = input.terminals.filter((term) => byId.get(term.id) === term && !assigned.has(term.id));
  if (ungrouped.length > 0) {
    let orphanId = "__ungrouped";
    let suffix = 1;
    while (usedGroupIds.has(orphanId)) orphanId = `__ungrouped-${suffix++}`;
    for (const term of ungrouped) assigned.add(term.id);
    groups.push({ id: orphanId, terms: ungrouped });
  }

  const built = groups.map((entry, index) =>
    buildGroupShape(entry.id, index, entry.terms, byId, depths, parentIds),
  );
  const tiles: Record<string, SpaceOrbitTile> = {};
  const order: string[] = [];
  for (const entry of built) {
    for (const term of entry.terms) {
      const tile = entry.tiles.get(term.id);
      if (!tile) continue;
      tiles[term.id] = tile; order.push(term.id);
    }
  }
  let orbitRadius = 0;
  if (built.length >= 2) {
    const total = built.reduce((sum, entry) => sum + entry.group.disc, 0) || 1;
    let acc = 0;
    for (const entry of built) {
      entry.group.offset = (TAU * (acc + entry.group.disc * 0.5)) / total;
      acc += entry.group.disc;
    }
    for (let i = 0; i < built.length; i++) {
      for (let j = i + 1; j < built.length; j++) {
        const a = built[i].group, b = built[j].group;
        const chord = 2 * Math.abs(Math.sin((a.offset - b.offset) / 2));
        if (chord > 1e-9) orbitRadius = Math.max(orbitRadius, (a.disc + b.disc + GROUP_GAP) / chord);
      }
    }
  }
  const maxDisc = built.reduce((max, entry) => Math.max(max, entry.group.disc), 0);
  const fitRadius = built.length > 0 ? orbitRadius + maxDisc : 0;
  return {
    tiles,
    groups: built.map((entry) => entry.group),
    order,
    orbitRadius,
    fit: { x: 0, y: 0, radius: fitRadius },
    bounds: { x: -fitRadius, y: -fitRadius, width: fitRadius * 2, height: fitRadius * 2 },
  };
}

export function orbitPhaseSpeeds(motion: SpaceMotion): SpaceOrbitSpeeds {
  if (motion === "off") return { shared: 0, group: 0 };
  const level = motion === "lively" ? "lively" : "calm";
  return {
    shared: TAU / ORBIT_TURN_SECONDS.shared[level],
    group: TAU / ORBIT_TURN_SECONDS.group[level],
  };
}
export function advanceOrbitPhase(phase: SpaceOrbitPhase, motion: SpaceMotion, dt: number): SpaceOrbitPhase {
  const speeds = orbitPhaseSpeeds(motion);
  if (motion === "off" || !Number.isFinite(dt) || dt === 0) return { shared: phase.shared, group: phase.group };
  return { shared: phase.shared + speeds.shared * dt, group: phase.group + speeds.group * dt };
}

function progressForZoom(z: number): number {
  if (!Number.isFinite(z) || z <= ORBIT_Z0) return 0;
  if (z >= ORBIT_Z1) return 1;
  return clamp(Math.log(z / ORBIT_Z0) / Math.log(ORBIT_Z1 / ORBIT_Z0), 0, 1);
}

function projectPlane(q: SpaceQuat, x: number, yDown: number): { x: number; y: number; depth: number } {
  const rotated = quatRotatePoint(q, { x, y: -yDown, z: 0 });
  return { x: rotated.x, y: -rotated.y, depth: rotated.z };
}

export function orbitPoses(
  plan: SpaceOrbitPlan, phase: SpaceOrbitPhaseInput, orientation: SpaceQuat,
  z: number, progress?: number,
): SpaceOrbitPoseResult {
  const q = quatNormalize(orientation);
  const resolved: SpaceOrbitPhase = typeof phase === "number"
    ? { shared: phase, group: phase * (ORBIT_TURN_SECONDS.shared.lively / ORBIT_TURN_SECONDS.group.lively) }
    : { shared: phase.shared ?? 0, group: phase.group ?? 0 };
  const depthProgress = progress === undefined ? progressForZoom(z) : clamp(progress, 0, 1);
  const depthBlend = 1 - depthProgress;
  const normal = quatRotatePoint(q, { x: 0, y: 0, z: 1 });
  const tilt = 1 - clamp(Math.abs(normal.z), 0, 1);
  const depthDenominator = Math.max(1e-6, plan.fit.radius);
  const poses: Record<string, SpacePose> = {};
  const entries: Array<{ id: string; index: number; depth: number; pose: SpacePose }> = [];
  let index = 0;
  const groupCentres = new Map<string, { x: number; y: number }>();

  for (const group of plan.groups) {
    const psi = group.offset + resolved.shared;
    const cx = plan.orbitRadius * Math.cos(psi);
    const cy = plan.orbitRadius * Math.sin(psi);
    groupCentres.set(group.id, { x: cx, y: cy });
    const wheel = group.theta + resolved.group;
    for (const id of group.tileIds) {
      const tile = plan.tiles[id];
      if (!tile) continue;
      const angle = tile.angle + wheel;
      const px = cx + Math.cos(angle) * tile.radius;
      const py = cy + Math.sin(angle) * tile.radius;
      const point = projectPlane(q, px, py);
      const depthNorm = clamp(point.depth / depthDenominator, -1, 1);
      const back = clamp((1 - depthNorm) * 0.5, 0, 1) * tilt;
      const scale = 1 - ORBIT_MAX_SHRINK * back * depthBlend;
      const fade = ORBIT_MAX_FADE * back * depthBlend;
      const width = tile.width * scale;
      const height = tile.height * scale;
      const pose: SpacePose = {
        x: point.x - width / 2, y: point.y - height / 2, width, height, scale, fade, order: 0, progress: 0,
      };
      entries.push({ id, index: index++, depth: point.depth, pose });
    }
  }

  const ordered = entries.slice().sort((a, b) => a.depth - b.depth || a.index - b.index);
  ordered.forEach((entry, rank) => { entry.pose.order = rank; });
  for (const entry of entries) poses[entry.id] = entry.pose;

  const labels: SpaceOrbitLabel[] = [];
  for (const group of plan.groups) {
    const lead = poses[group.leadId];
    if (!lead) continue;
    labels.push({ groupId: group.id, x: lead.x + lead.width / 2, y: lead.y, count: group.tileIds.length });
  }

  const rings: SpaceOrbitRing[] = [];
  if (plan.groups.length > 1 && plan.orbitRadius > 1e-6) {
    const points: SpacePoint[] = [];
    for (let i = 0; i <= SHARED_SEGMENTS; i++) {
      const angle = (TAU * i) / SHARED_SEGMENTS;
      const point = projectPlane(q, plan.orbitRadius * Math.cos(angle), plan.orbitRadius * Math.sin(angle));
      points.push({ x: point.x, y: point.y });
    }
    rings.push({ id: "shared", kind: "shared", points });
  }
  for (const group of plan.groups) {
    if (group.innerRadius <= 1e-6) continue;
    const centre = groupCentres.get(group.id);
    if (!centre) continue;
    const points: SpacePoint[] = [];
    for (let i = 0; i <= RING_SEGMENTS; i++) {
      const angle = (TAU * i) / RING_SEGMENTS;
      const px = centre.x + group.innerRadius * Math.cos(angle);
      const py = centre.y + group.innerRadius * Math.sin(angle);
      const point = projectPlane(q, px, py);
      points.push({ x: point.x, y: point.y });
    }
    rings.push({ id: `${group.id}:ring`, kind: "lead", groupId: group.id, points });
  }

  return { poses, rings, labels };
}

export function orbitFitZoom(plan: SpaceOrbitPlan, viewport: { width: number; height: number }): number {
  const radius = plan.fit.radius;
  if (!(radius > 1e-6)) return ORBIT_FIT_MAX_ZOOM;
  const pad = ORBIT_FIT_PADDING;
  const availWidth = Math.max(1, viewport.width - pad.side * 2);
  const availHeight = Math.max(1, viewport.height - pad.top - pad.bottom);
  const raw = Math.min(availWidth, availHeight) / (2 * radius);
  return clamp(raw, ORBIT_FIT_MIN_ZOOM, ORBIT_FIT_MAX_ZOOM);
}
