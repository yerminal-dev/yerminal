import { boundsOfRects, fitRectInViewport } from "./spaceCamera";
import { DEFAULT_WINDOW_SIZE, MORPH_SPREAD_X, MORPH_SPREAD_Y, easedProgress, fitSpaceCamera, morphProgress, spacePose } from "./spaceMorph";
import type { SpacePose, SpaceQuat, SpaceTileInput, SpaceTileLayout } from "./spaceModel";
import type { SpaceOrbitLabel, SpaceOrbitPhase, SpaceOrbitPlan, SpaceOrbitRing } from "./spaceOrbit";
import { orbitFitCamera, orbitPoses } from "./spaceOrbitAdapter";
import { computeSpaceTiles } from "./spaceTiles";
import type { SpaceGroupInfo } from "./spaceLayouts";
import type { SpaceCamera, SpaceLayoutKind, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

export const UNGROUPED_GROUP_ID = "__ungrouped__";

export type SpacePoseSource = {
  layout: SpaceLayoutKind;
  tiles: SpaceTileLayout | null;
  orbitPlan: SpaceOrbitPlan | null;
  z: number;
  windowSizes?: Readonly<Record<string, SpaceSize>>;
  tileOffsets?: Readonly<Record<string, SpacePoint>>;
  orbit?: SpaceQuat;
  phase?: SpaceOrbitPhase;
};

export type SpacePoseResult = {
  poses: Record<string, SpacePose>;
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
  groupOf: Record<string, string>;
};

const DEFAULT_PHASE: SpaceOrbitPhase = { shared: 0, group: 0 };
const IDENTITY_QUAT: SpaceQuat = { x: 0, y: 0, z: 0, w: 1 };

export function spaceTileInput(
  groups: readonly { id: string; terminalIds: readonly string[] }[],
  terminals: readonly { id: string; parentId?: string }[],
): SpaceTileInput {
  return {
    groups,
    terminals: terminals.map((terminal) => ({
      id: terminal.id,
      ...(terminal.parentId !== undefined ? { parentId: terminal.parentId } : {}),
      isAgent: Boolean(terminal.parentId),
    })),
  };
}

export function makeSpaceTileLayout(input: SpaceTileInput, layout: SpaceLayoutKind): SpaceTileLayout {
  return computeSpaceTiles(input, layout === "lanes" ? "lanes" : "constellations");
}

function normalizeGroupId(id: string): string {
  return id === "__ungrouped" ? UNGROUPED_GROUP_ID : id;
}

export function buildSpacePoses(source: SpacePoseSource): SpacePoseResult {
  const poses: Record<string, SpacePose> = {};
  const groupOf: Record<string, string> = {};
  if (source.layout === "orbit") {
    if (!source.orbitPlan) return { poses, rings: [], labels: [], groupOf };
    const result = orbitPoses(source.orbitPlan, {
      phase: source.phase ?? DEFAULT_PHASE,
      orientation: source.orbit ?? IDENTITY_QUAT,
      z: source.z,
      windowSizes: source.windowSizes,
      tileOffsets: source.tileOffsets,
    });
    for (const [id, pose] of Object.entries(result.poses)) poses[id] = pose;
    for (const tile of Object.values(source.orbitPlan.tiles)) groupOf[tile.id] = normalizeGroupId(tile.groupId);
    const labels = result.labels.map((label) => ({ ...label, groupId: normalizeGroupId(label.groupId) }));
    const rings = result.rings.map((ring) => (ring.groupId ? { ...ring, groupId: normalizeGroupId(ring.groupId) } : ring));
    return { poses, rings, labels, groupOf };
  }
  if (!source.tiles) return { poses, rings: [], labels: [], groupOf };
  for (const id of source.tiles.order) {
    const tile = source.tiles.tiles[id];
    if (!tile) continue;
    const windowSize = source.windowSizes?.[id] ?? DEFAULT_WINDOW_SIZE;
    poses[id] = spacePose(tile, source.tiles, source.z, windowSize, source.tileOffsets?.[id]);
    groupOf[id] = normalizeGroupId(tile.groupId);
  }
  return { poses, rings: [], labels: [], groupOf };
}

export function buildSpacePoseForId(source: SpacePoseSource, id: string, z: number): SpacePose | null {
  if (source.layout === "orbit") {
    if (!source.orbitPlan) return null;
    const result = orbitPoses(source.orbitPlan, {
      phase: source.phase ?? DEFAULT_PHASE,
      orientation: source.orbit ?? IDENTITY_QUAT,
      z,
      windowSizes: source.windowSizes,
      tileOffsets: source.tileOffsets,
    });
    return result.poses[id] ?? null;
  }
  const tile = source.tiles?.tiles[id];
  if (!source.tiles || !tile) return null;
  return spacePose(tile, source.tiles, z, source.windowSizes?.[id] ?? DEFAULT_WINDOW_SIZE, source.tileOffsets?.[id]);
}

export function rectsFromPoses(poses: Readonly<Record<string, SpacePose>>): Record<string, SpaceRect> {
  const rects: Record<string, SpaceRect> = {};
  for (const [id, pose] of Object.entries(poses)) {
    rects[id] = { x: pose.x, y: pose.y, width: pose.width, height: pose.height };
  }
  return rects;
}

export function buildSpaceGroupInfo(
  groups: readonly { id: string; terminalIds: readonly string[] }[],
  terminalIds: readonly string[],
  groupOf: Readonly<Record<string, string>>,
  poses: Readonly<Record<string, SpacePose>>,
): { groupBounds: Record<string, SpaceRect>; groups: SpaceGroupInfo[]; worldBounds: SpaceRect } {
  const order: string[] = [];
  for (const group of groups) {
    const id = normalizeGroupId(group.id);
    if (!order.includes(id)) order.push(id);
  }
  if (terminalIds.some((id) => poses[id] && groupOf[id] === UNGROUPED_GROUP_ID) && !order.includes(UNGROUPED_GROUP_ID)) {
    order.push(UNGROUPED_GROUP_ID);
  }
  for (const id of terminalIds) {
    const groupId = groupOf[id];
    if (groupId && poses[id] && !order.includes(groupId)) order.push(groupId);
  }
  const groupBounds: Record<string, SpaceRect> = {};
  const info: SpaceGroupInfo[] = [];
  for (const id of order) {
    const members = terminalIds.filter((terminalId) => poses[terminalId] && groupOf[terminalId] === id);
    if (members.length === 0) continue;
    const bounds = boundsOfRects(members.map((terminalId) => poses[terminalId]));
    groupBounds[id] = bounds;
    info.push({ id, bounds, label: { x: bounds.x, y: bounds.y }, terminalIds: members });
  }
  const worldBounds = boundsOfRects(Object.values(poses));
  return { groupBounds, groups: info, worldBounds };
}

/** Screen/world drag deltas map into tile-space offsets through the same spread as the poses. */
export function worldDeltaToTileOffset(layout: SpaceLayoutKind, z: number, dx: number, dy: number): SpacePoint {
  if (layout === "orbit") return { x: dx, y: dy };
  const ease = easedProgress(morphProgress(z));
  const factorX = 1 + (MORPH_SPREAD_X - 1) * ease;
  const factorY = 1 + (MORPH_SPREAD_Y - 1) * ease;
  return { x: dx / factorX, y: dy / factorY };
}

export function minimapRect(viewport: SpaceSize): SpaceRect {
  const width = Math.min(180, Math.max(100, viewport.width * 0.2));
  const height = Math.min(134, Math.max(86, viewport.height * 0.18));
  return { x: viewport.width - width - 10, y: viewport.height - height - 10, width, height };
}

export function fitCameraForSource(source: SpacePoseSource, viewport: SpaceSize, orientation?: SpaceQuat): SpaceCamera {
  if (source.layout === "orbit" && source.orbitPlan) {
    return orbitFitCamera(source.orbitPlan, viewport, orientation ?? source.orbit ?? IDENTITY_QUAT);
  }
  if (source.tiles) {
    return fitSpaceCamera(source.tiles, viewport, minimapRect(viewport), source.tileOffsets);
  }
  return { x: 0, y: 0, z: 1 };
}

export function fitGroupCamera(
  source: SpacePoseSource,
  groupId: string,
  viewport: SpaceSize,
): SpaceCamera | null {
  if (source.layout !== "orbit" && source.tiles) {
    const members = Object.values(source.tiles.tiles).filter((tile) => normalizeGroupId(tile.groupId) === groupId);
    if (members.length === 0) return null;
    const bounds = boundsOfRects(members.map((tile) => {
      const offset = source.tileOffsets?.[tile.id];
      const x = tile.rect.x + (offset?.x ?? 0);
      const y = tile.rect.y + (offset?.y ?? 0);
      return { x, y, width: tile.rect.width, height: tile.rect.height };
    }));
    const padding = Math.min(90, Math.max(36, Math.min(viewport.width, viewport.height) * 0.05));
    return fitRectInViewport(bounds, viewport, padding, Math.max(0.354, 1));
  }
  return null;
}
