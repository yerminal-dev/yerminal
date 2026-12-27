import { boundsOfRects, fitRectInViewport } from "./spaceCamera";
import { DEFAULT_WINDOW_SIZE, MORPH_SPREAD_X, MORPH_SPREAD_Y, SPACE_FIT_MAX_ZOOM, easedProgress, fitSpaceCamera, morphEase, morphProgress, spacePose, spreadPoint, unspreadPoint } from "./spaceMorph";
import type { SpaceOverviewFrame } from "./spaceFrame";
import type { SpacePose, SpaceQuat, SpaceTileInput, SpaceTileLayout } from "./spaceModel";
import { orbitFitCamera, orbitPoses, orbitZoomMaps, type SpaceOrbitLabel, type SpaceOrbitPhase, type SpaceOrbitPlan, type SpaceOrbitRing } from "./spaceOrbit";
import { computeSpaceTiles } from "./spaceTiles";
import type { SpaceCamera, SpaceLayoutKind, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

const UNGROUPED_GROUP_ID = "__ungrouped__";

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

type SpacePoseResult = {
  poses: Record<string, SpacePose>;
  rings: readonly SpaceOrbitRing[];
  labels: readonly SpaceOrbitLabel[];
  groupOf: Record<string, string>;
  facing: number;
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
    if (!source.orbitPlan) return { poses, rings: [], labels: [], groupOf, facing: 1 };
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
    return { poses, rings, labels, groupOf, facing: result.facing };
  }
  if (!source.tiles) return { poses, rings: [], labels: [], groupOf, facing: 1 };
  for (const id of source.tiles.order) {
    const tile = source.tiles.tiles[id];
    if (!tile) continue;
    const windowSize = source.windowSizes?.[id] ?? DEFAULT_WINDOW_SIZE;
    poses[id] = spacePose(tile, source.tiles, source.z, windowSize, source.tileOffsets?.[id]);
    groupOf[id] = normalizeGroupId(tile.groupId);
  }
  return { poses, rings: [], labels: [], groupOf, facing: 1 };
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
      rings: false,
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

/** Screen/world drag deltas map into tile-space offsets through the same spread as the poses. */
export function worldDeltaToTileOffset(layout: SpaceLayoutKind, z: number, dx: number, dy: number): SpacePoint {
  if (layout === "orbit") return { x: dx, y: dy };
  const ease = easedProgress(morphProgress(z));
  const factorX = 1 + (MORPH_SPREAD_X - 1) * ease;
  const factorY = 1 + (MORPH_SPREAD_Y - 1) * ease;
  return { x: dx / factorX, y: dy / factorY };
}

const overviewRects = new WeakMap<SpaceTileLayout, { offsets: SpacePoseSource["tileOffsets"]; rects: Record<string, SpaceRect> }>();

/** The fully zoomed-out arrangement behind the current frame, for the minimap and the lane rules. */
export function overviewForSource(source: SpacePoseSource, camera: SpaceCamera, viewport: SpaceSize): SpaceOverviewFrame {
  let rects: Record<string, SpaceRect> = {};
  let toWorld = (point: SpacePoint) => point;
  let toOverview = (point: SpacePoint) => point;
  if (source.layout === "orbit") {
    if (source.orbitPlan) rects = rectsFromPoses(buildSpacePoses({ ...source, z: SPACE_FIT_MAX_ZOOM }).poses);
    ({ toWorld, toOverview } = orbitZoomMaps(source.orbit ?? IDENTITY_QUAT, camera.z));
  } else if (source.tiles) {
    const { tiles } = source;
    const known = overviewRects.get(tiles);
    if (known && known.offsets === source.tileOffsets) rects = known.rects;
    else {
      for (const id of tiles.order) {
        const offset = source.tileOffsets?.[id];
        const rect = tiles.tiles[id].rect;
        rects[id] = { ...rect, x: rect.x + (offset?.x ?? 0), y: rect.y + (offset?.y ?? 0) };
      }
      overviewRects.set(tiles, { offsets: source.tileOffsets, rects });
    }
    const ease = morphEase(camera.z);
    toWorld = (point) => spreadPoint(point, tiles, ease);
    toOverview = (point) => unspreadPoint(point, tiles, ease);
  }
  const halfWidth = viewport.width / camera.z / 2;
  const halfHeight = viewport.height / camera.z / 2;
  const centre = { x: camera.x + halfWidth, y: camera.y + halfHeight };
  const middle = toOverview(centre);
  const side = toOverview({ x: centre.x + halfWidth, y: centre.y });
  const below = toOverview({ x: centre.x, y: centre.y + halfHeight });
  const width = Math.hypot(side.x - middle.x, side.y - middle.y) * 2;
  const height = Math.hypot(below.x - middle.x, below.y - middle.y) * 2;
  return { rects, view: { x: middle.x - width / 2, y: middle.y - height / 2, width, height }, toWorld };
}

function minimapRect(viewport: SpaceSize): SpaceRect {
  const width = Math.min(180, Math.max(100, viewport.width * 0.2));
  const height = Math.min(134, Math.max(86, viewport.height * 0.18));
  return { x: viewport.width - width - 10, y: viewport.height - height - 10, width, height };
}

export function fitCameraForSource(
  source: SpacePoseSource,
  viewport: SpaceSize,
  topReservePx?: number,
): SpaceCamera {
  if (source.layout === "orbit" && source.orbitPlan) {
    return orbitFitCamera(source.orbitPlan, viewport, topReservePx, minimapRect(viewport));
  }
  if (source.tiles) {
    return fitSpaceCamera(source.tiles, viewport, minimapRect(viewport), source.tileOffsets, topReservePx);
  }
  return { x: 0, y: 0, z: 1 };
}

export function fitGroupCamera(
  source: SpacePoseSource,
  groupId: string,
  viewport: SpaceSize,
  topReservePx = 0,
): SpaceCamera | null {
  // Below the morph start every layout is unspread, so the camera and the cards agree.
  const { poses, groupOf } = buildSpacePoses({ ...source, z: SPACE_FIT_MAX_ZOOM });
  const members = Object.keys(poses).filter((id) => groupOf[id] === groupId).map((id) => poses[id]);
  if (members.length === 0) return null;
  const padding = Math.min(76, Math.min(viewport.width, viewport.height) * 0.2);
  const reserve = Number.isFinite(topReservePx) && topReservePx > 0 ? topReservePx : 0;
  if (reserve <= 0) return fitRectInViewport(boundsOfRects(members), viewport, padding, SPACE_FIT_MAX_ZOOM);
  const base = fitRectInViewport(boundsOfRects(members), { width: viewport.width, height: Math.max(1, viewport.height - reserve) }, padding, SPACE_FIT_MAX_ZOOM);
  return { ...base, y: base.y - reserve / (2 * base.z) };
}
