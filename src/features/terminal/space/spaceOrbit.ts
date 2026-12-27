import type { SpaceMotion, SpacePose, SpaceTileInput, SpaceTileKind, SpaceTileTerminal } from "./spaceModel";
import type { SpacePoint, SpaceRect } from "./spaceTypes";
import { DEFAULT_WINDOW_SIZE, MORPH_SPREAD_X, MORPH_SPREAD_Y } from "./spaceMorph";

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
export type SpaceOrbitRing = { id: string; kind: "shared" | "lead"; groupId?: string; points: readonly SpacePoint[] };
export type SpaceOrbitLabel = { groupId: string; x: number; y: number; count: number };
export type SpaceOrbitPoseResult = {
  poses: Readonly<Record<string, SpacePose>>;
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
};

export const ORBIT_TILE_SIZES: Readonly<Record<SpaceTileKind, { width: number; height: number }>> = {
  lead: { width: 720, height: 288 }, shell: { width: 620, height: 224 },
  agent: { width: 660, height: 244 }, grand: { width: 620, height: 224 },
};
export const ORBIT_TURN_SECONDS = {
  shared: { calm: 380, lively: 240 }, group: { calm: 170, lively: 105 },
} as const;
const TAU = Math.PI * 2, CARD_GAP = 6, GROUP_GAP = 48, GROUP_ANGLE_STEP = 0.37;
const FLAT_MIN_CENTER_DIST = Math.hypot(
  DEFAULT_WINDOW_SIZE.width / MORPH_SPREAD_X,
  DEFAULT_WINDOW_SIZE.height / MORPH_SPREAD_Y,
) + 1;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
function mod(value: number, period: number): number {
  return ((value % period) + period) % period;
}

function pairNeed(a: SpaceOrbitTile, b: SpaceOrbitTile): number {
  const tileNeed = Math.hypot((a.width + b.width) / 2, (a.height + b.height) / 2) + CARD_GAP;
  return Math.max(tileNeed, FLAT_MIN_CENTER_DIST);
}

function computeDepths(byId: Map<string, SpaceTileTerminal>): Map<string, number> {
  const depths = new Map<string, number>();
  for (const id of byId.keys()) {
    const seen = new Set<string>([id]);
    let current = byId.get(id);
    let depth = 0;
    while (current?.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
      seen.add(current.parentId);
      current = byId.get(current.parentId);
      depth += 1;
    }
    depths.set(id, depth);
  }
  return depths;
}

function kindFor(term: SpaceTileTerminal, depth: number, hasParentInGroup: boolean, hasChildren: boolean): SpaceTileKind {
  const topLevel = !hasParentInGroup;
  if (hasChildren && topLevel) return "lead";
  if (topLevel && !term.isAgent) return "shell";
  return depth >= 2 ? "grand" : "agent";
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
  byId: Map<string, SpaceTileTerminal>, depths: Map<string, number>,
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
    const parentInGroup = Boolean(term.parentId && term.parentId !== term.id && idSet.has(term.parentId));
    const kind = kindFor(term, depth, parentInGroup, childrenInGroup.has(term.id));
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
    let orphanId = "__ungrouped__";
    let suffix = 2;
    while (usedGroupIds.has(orphanId)) orphanId = `__ungrouped__-${suffix++}`;
    for (const term of ungrouped) assigned.add(term.id);
    groups.push({ id: orphanId, terms: ungrouped });
  }

  const built = groups.map((entry, index) =>
    buildGroupShape(entry.id, index, entry.terms, byId, depths),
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

export {
  orbitPoses, orbitFitCamera, ORBIT_MAX_SHRINK, ORBIT_MAX_FADE,
  ORBIT_FIT_MAX_ZOOM, ORBIT_FIT_MIN_ZOOM, ORBIT_FIT_PADDING,
  type SpaceOrbitPoseOptions,
} from "./spaceOrbitPose";
