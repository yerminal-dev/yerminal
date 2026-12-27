import { arrangeConstellations } from "./spaceTilesConstellations";
import { arrangeLanes } from "./spaceTilesLanes";
import type { SpaceTile, SpaceTileInput, SpaceTileKind, SpaceTileLayout } from "./spaceModel";
import type { SpaceRect, SpaceSize } from "./spaceTypes";

export type SpaceTileLayoutMode = "constellations" | "lanes";

export const SPACE_WINDOW_WIDTH = 960;
export const SPACE_WINDOW_HEIGHT = 540;

export const SPACE_TILE_SIZES: Readonly<Record<SpaceTileKind, SpaceSize>> = {
  lead: { width: 960, height: 296 },
  agent: { width: 748, height: 214 },
  grand: { width: 690, height: 178 },
  shell: { width: 726, height: 194 },
};

export function tileSizeForKind(kind: SpaceTileKind): SpaceSize {
  return { ...SPACE_TILE_SIZES[kind] };
}

export type SpacePreparedTile = {
  id: string;
  groupId: string;
  parentId?: string;
  depth: number;
  kind: SpaceTileKind;
  width: number;
  height: number;
};

export type SpacePreparedGroup = {
  id: string;
  members: readonly SpacePreparedTile[];
};

export type SpaceArrangement = {
  rects: Record<string, SpaceRect>;
  groupBounds: Record<string, SpaceRect>;
};

type BaseTile = {
  id: string;
  parentId?: string;
  depth: number;
  isAgent: boolean;
};

function computeDepth(id: string, byId: ReadonlyMap<string, { id: string; parentId?: string }>): number {
  let depth = 0;
  const seen = new Set<string>([id]);
  let current = byId.get(id);
  while (current?.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    current = byId.get(current.parentId);
    depth += 1;
  }
  return depth;
}

function makeBase(id: string, parentId: string | undefined, isAgent: boolean, byId: ReadonlyMap<string, { id: string; parentId?: string }>): BaseTile {
  const normalizedParent = parentId !== undefined && parentId !== id ? parentId : undefined;
  return {
    id,
    ...(normalizedParent !== undefined ? { parentId: normalizedParent } : {}),
    depth: computeDepth(id, byId),
    isAgent,
  };
}

function prepareGroup(groupId: string, bases: readonly BaseTile[]): SpacePreparedGroup {
  const memberIds = new Set(bases.map((base) => base.id));
  const parentPresent = (base: BaseTile) => base.parentId !== undefined && memberIds.has(base.parentId);
  return {
    id: groupId,
    members: bases.map((base) => {
      const hasParentInGroup = parentPresent(base);
      const hasChildren = bases.some((child) => child.parentId === base.id && child.id !== base.id);
      const topLevel = !hasParentInGroup;
      let kind: SpaceTileKind;
      if (hasChildren && topLevel) kind = "lead";
      else if (topLevel && !base.isAgent) kind = "shell";
      else kind = base.depth >= 2 ? "grand" : "agent";
      const size = SPACE_TILE_SIZES[kind];
      return {
        id: base.id,
        groupId,
        ...(base.parentId !== undefined ? { parentId: base.parentId } : {}),
        depth: base.depth,
        kind,
        width: size.width,
        height: size.height,
      };
    }),
  };
}

function prepareGroups(input: SpaceTileInput): SpacePreparedGroup[] {
  const terminalById = new Map<string, SpaceTileInput["terminals"][number]>();
  for (const terminal of input.terminals) {
    if (!terminalById.has(terminal.id)) terminalById.set(terminal.id, terminal);
  }
  const seen = new Set<string>();
  const basesByGroup: Array<{ id: string; bases: BaseTile[] }> = [];
  for (const group of input.groups) {
    const bases: BaseTile[] = [];
    for (const id of group.terminalIds) {
      const terminal = terminalById.get(id);
      if (!terminal || seen.has(id)) continue;
      seen.add(id);
      bases.push(makeBase(terminal.id, terminal.parentId, terminal.isAgent, terminalById));
    }
    basesByGroup.push({ id: group.id, bases });
  }
  const ungrouped = input.terminals.filter((terminal) => !seen.has(terminal.id));
  const uniqueUngrouped = new Map<string, SpaceTileInput["terminals"][number]>();
  for (const terminal of ungrouped) {
    if (seen.has(terminal.id)) continue;
    seen.add(terminal.id);
    uniqueUngrouped.set(terminal.id, terminal);
  }
  if (uniqueUngrouped.size > 0) {
    const existing = basesByGroup.find((group) => group.bases.length === 0);
    const target = existing ?? { id: "__ungrouped__", bases: [] };
    if (!existing) basesByGroup.push(target);
    for (const terminal of uniqueUngrouped.values()) {
      target.bases.push(makeBase(terminal.id, terminal.parentId, terminal.isAgent, terminalById));
    }
  }
  return basesByGroup.map((group) => prepareGroup(group.id, group.bases));
}

function orderGroup(group: SpacePreparedGroup): SpacePreparedTile[] {
  const members = group.members;
  if (members.length <= 1) return members.slice();
  const byId = new Map(members.map((member) => [member.id, member]));
  const children = new Map<string, SpacePreparedTile[]>();
  const roots: SpacePreparedTile[] = [];
  for (const member of members) {
    const parent = member.parentId !== undefined ? byId.get(member.parentId) : undefined;
    if (parent && parent.id !== member.id) {
      const list = children.get(parent.id) ?? [];
      list.push(member);
      children.set(parent.id, list);
    } else {
      roots.push(member);
    }
  }
  const ordered: SpacePreparedTile[] = [];
  const visited = new Set<string>();
  const visit = (member: SpacePreparedTile) => {
    if (visited.has(member.id)) return;
    visited.add(member.id);
    ordered.push(member);
    for (const child of children.get(member.id) ?? []) visit(child);
  };
  for (const root of roots) visit(root);
  for (const member of members) visit(member);
  return ordered;
}

function unionRect(rects: readonly SpaceRect[]): SpaceRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/** Builds the tile-space arrangement for one of the overview layouts. */
export function computeSpaceTiles(input: SpaceTileInput, layout: SpaceTileLayoutMode): SpaceTileLayout {
  const groups = prepareGroups(input);
  const totalTerminals = groups.reduce((sum, group) => sum + group.members.length, 0);
  const arrangement = layout === "lanes"
    ? arrangeLanes(groups, totalTerminals)
    : arrangeConstellations(groups, totalTerminals);
  const tiles: Record<string, SpaceTile> = {};
  const order: string[] = [];
  for (const group of groups) {
    for (const member of orderGroup(group)) {
      const rect = arrangement.rects[member.id];
      if (!rect) continue;
      tiles[member.id] = {
        id: member.id,
        groupId: member.groupId,
        ...(member.parentId !== undefined ? { parentId: member.parentId } : {}),
        depth: member.depth,
        kind: member.kind,
        rect: { ...rect },
      };
      order.push(member.id);
    }
  }
  const groupBounds: Record<string, SpaceRect> = {};
  for (const group of groups) {
    const bounds = arrangement.groupBounds[group.id];
    groupBounds[group.id] = bounds
      ? { ...bounds }
      : { x: 0, y: 0, width: 0, height: 0 };
  }
  const bounds = unionRect(order.map((id) => tiles[id].rect));
  return { tiles, order, groupBounds, bounds };
}

/** Returns the layout rects shifted by the original tile-space manual offsets. */
export function offsetTileRect(tile: SpaceTile, tileOffset?: { x: number; y: number }): SpaceRect {
  const dx = tileOffset && Number.isFinite(tileOffset.x) ? tileOffset.x : 0;
  const dy = tileOffset && Number.isFinite(tileOffset.y) ? tileOffset.y : 0;
  return { x: tile.rect.x + dx, y: tile.rect.y + dy, width: tile.rect.width, height: tile.rect.height };
}
