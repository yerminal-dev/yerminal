import type { SpaceMotion, SpacePose, SpaceTileInput, SpaceTileKind, SpaceTileTerminal } from "./spaceModel";
import type { SpacePoint, SpaceRect } from "./spaceTypes";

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
/** `groups` holds the angle of single wheels; the others stand at `group`. */
export type SpaceOrbitPhase = { shared: number; group: number; groups?: Readonly<Record<string, number>> };
export type SpaceOrbitSpeeds = { shared: number; group: number };
export type SpaceOrbitRing = { id: string; kind: "shared" | "lead"; groupId?: string; points: readonly SpacePoint[] };
export type SpaceOrbitLabel = { groupId: string; x: number; y: number; count: number };
export type SpaceOrbitPoseResult = {
  poses: Readonly<Record<string, SpacePose>>;
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
  /** 1 when the disc faces the viewer, 0 when it is seen from the side. */
  facing: number;
};

export const ORBIT_TILE_SIZES: Readonly<Record<SpaceTileKind, { width: number; height: number }>> = {
  lead: { width: 720, height: 288 }, shell: { width: 620, height: 224 },
  agent: { width: 660, height: 244 }, grand: { width: 620, height: 224 },
};
export const ORBIT_TURN_SECONDS = {
  shared: { calm: 380, lively: 240 }, group: { calm: 170, lively: 105 },
} as const;
const TAU = Math.PI * 2, GROUP_ANGLE_STEP = 0.37;
/** Smallest distance between two card centres; also keeps the spread terminal windows apart. */
const MIN_CARD_DISTANCE = 722;
const MIN_RING_RADIUS = 752;
const OUTER_RING_STEP = 724;
const GROUP_GAP = 30;
/** Half the diagonal of the largest card, rounded up. */
const CARD_REACH = 390;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
function mod(value: number, period: number): number {
  return ((value % period) + period) % period;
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

/** Pushes neighbours apart until every pair keeps its distance; an over-full ring is spaced evenly. */
function spreadAngles(tiles: SpaceOrbitTile[], separation: number): void {
  const count = tiles.length;
  if (count < 2) return;
  for (const tile of tiles) tile.angle = mod(tile.angle, TAU);
  tiles.sort((a, b) => a.angle - b.angle);
  const tight = () => tiles.some((tile, i) => mod(tiles[(i + 1) % count].angle - tile.angle, TAU) < separation - 1e-9);
  for (let pass = 0; pass < 200 && tight(); pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const first = tiles[i];
      const second = tiles[(i + 1) % count];
      const gap = mod(second.angle - first.angle, TAU);
      if (gap >= separation) continue;
      const push = (separation - gap) / 2;
      first.angle -= push;
      second.angle += push;
    }
  }
  if (!tight()) return;
  const start = tiles[0].angle;
  tiles.forEach((tile, i) => { tile.angle = start + (TAU * i) / count; });
}

type BuiltGroup = {
  group: SpaceOrbitGroup;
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
  const innerTerms: SpaceTileTerminal[] = [];
  const outerTerms: SpaceTileTerminal[] = [];
  for (const term of terms) {
    if (term.id === lead.id) continue;
    const parentInGroup = Boolean(term.parentId && term.parentId !== term.id && idSet.has(term.parentId));
    if (parentInGroup && term.parentId !== lead.id) outerTerms.push(term);
    else innerTerms.push(term);
  }
  const isShell = (term: SpaceTileTerminal) => tiles.get(term.id)!.kind === "shell";
  const agents = orderInner(innerTerms.filter((term) => !isShell(term)), outerTerms);
  const shells = innerTerms.filter(isShell);
  const ring = agents.slice();
  shells.forEach((shell, index) => {
    ring.splice(Math.min(ring.length, Math.round(((index + 0.6) * innerTerms.length) / shells.length)), 0, shell);
  });
  const innerAngle = new Map<string, number>();
  let innerRadius = 0;
  if (ring.length > 0) {
    // One spare slot, so a newly started sub-agent does not push the ring outward.
    innerRadius = Math.max(MIN_RING_RADIUS, MIN_CARD_DISTANCE / (2 * Math.sin(Math.PI / Math.max(2, ring.length + 1))));
    ring.forEach((term, index) => {
      const tile = tiles.get(term.id)!;
      tile.angle = -Math.PI / 2 + (TAU * (index + 0.5)) / ring.length;
      tile.radius = innerRadius;
      innerAngle.set(term.id, tile.angle);
    });
  }

  let outerRadius = 0;
  if (outerTerms.length > 0) {
    // Enough room for every grandchild side by side, however many there are.
    outerRadius = Math.max(innerRadius + OUTER_RING_STEP, outerTerms.length > 1 ? (MIN_CARD_DISTANCE / (2 * Math.sin(Math.PI / outerTerms.length))) * 1.001 : 0);
    const separation = 2 * Math.asin(clamp(MIN_CARD_DISTANCE / (2 * outerRadius), 0, 1));
    const ancestorAngle = (term: SpaceTileTerminal): number => {
      const seen = new Set<string>([term.id]);
      let parentId = term.parentId;
      while (parentId && idSet.has(parentId) && !seen.has(parentId)) {
        if (innerAngle.has(parentId)) return innerAngle.get(parentId)!;
        seen.add(parentId);
        parentId = byId.get(parentId)?.parentId;
      }
      return 0;
    };
    const siblings = new Map<string, SpaceTileTerminal[]>();
    for (const term of outerTerms) {
      const key = term.parentId ?? "";
      const list = siblings.get(key);
      if (list) list.push(term);
      else siblings.set(key, [term]);
    }
    const placed: SpaceOrbitTile[] = [];
    for (const list of siblings.values()) {
      const base = ancestorAngle(list[0]);
      list.forEach((term, index) => {
        const tile = tiles.get(term.id)!;
        tile.angle = base + (index - (list.length - 1) / 2) * separation;
        tile.radius = outerRadius;
        placed.push(tile);
      });
    }
    spreadAngles(placed, separation);
  }

  let disc = CARD_REACH;
  for (const tile of tiles.values()) disc = Math.max(disc, tile.radius + CARD_REACH);

  return {
    group: {
      id, leadId: lead.id, tileIds: terms.map((term) => term.id), innerRadius,
      outerRadius, disc, offset: 0,
      theta: groupIndex * GROUP_ANGLE_STEP,
    },
    tiles, terms,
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
        if (chord > 1e-9) orbitRadius = Math.max(orbitRadius, ((a.disc + b.disc + GROUP_GAP) / chord) * 1.01);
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
export {
  orbitPoses, orbitFitCamera, orbitZoomMaps, ORBIT_MAX_SHRINK, ORBIT_MAX_FADE,
  ORBIT_FIT_MAX_ZOOM, ORBIT_FIT_MIN_ZOOM, ORBIT_FIT_PADDING,
  type SpaceOrbitPoseOptions,
} from "./spaceOrbitPose";
