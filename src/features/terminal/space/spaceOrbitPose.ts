import { DEFAULT_WINDOW_SIZE, MORPH_SPREAD_X, MORPH_SPREAD_Y, easedProgress, morphProgress } from "./spaceMorph";
import type { SpacePose, SpaceQuat } from "./spaceModel";
import type { SpaceCamera, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";
import type {
  SpaceOrbitLabel,
  SpaceOrbitPlan,
  SpaceOrbitPoseResult,
  SpaceOrbitRing,
  SpaceOrbitPhase,
} from "./spaceOrbit";
import { quatNormalize, quatRotatePoint } from "./spaceTrackball";

export type SpaceOrbitPoseOptions = {
  phase: SpaceOrbitPhase;
  orientation: SpaceQuat;
  z: number;
  windowSizes?: Readonly<Record<string, SpaceSize>>;
  tileOffsets?: Readonly<Record<string, SpacePoint>>;
  /** False skips the ring curves when only the cards matter. */
  rings?: boolean;
};

export const ORBIT_MAX_SHRINK = 0.2;
export const ORBIT_MAX_FADE = 0.25;
export const ORBIT_FIT_MAX_ZOOM = 0.354;
export const ORBIT_FIT_MIN_ZOOM = 0.04;
export const ORBIT_FIT_PADDING = { side: 14, top: 22, bottom: 10 } as const;

const TAU = Math.PI * 2;
const SHARED_SEGMENTS = 128;
const RING_SEGMENTS = 96;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function finitePositive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function windowSizeFor(
  id: string,
  sizes: Readonly<Record<string, SpaceSize>> | undefined,
): SpaceSize {
  const size = sizes?.[id];
  return {
    width: finitePositive(size?.width, DEFAULT_WINDOW_SIZE.width),
    height: finitePositive(size?.height, DEFAULT_WINDOW_SIZE.height),
  };
}

function offsetFor(
  id: string,
  offsets: Readonly<Record<string, SpacePoint>> | undefined,
): SpacePoint {
  const offset = offsets?.[id];
  return {
    x: offset && Number.isFinite(offset.x) ? offset.x : 0,
    y: offset && Number.isFinite(offset.y) ? offset.y : 0,
  };
}

type Basis = { xx: number; xy: number; xz: number; yx: number; yy: number; yz: number };

/** Images of the plane's right and down axes; every plane point is a sum of these two. */
function planeBasis(q: SpaceQuat): Basis {
  const right = quatRotatePoint(q, { x: 1, y: 0, z: 0 });
  const down = quatRotatePoint(q, { x: 0, y: -1, z: 0 });
  return { xx: right.x, xy: -right.y, xz: right.z, yx: down.x, yy: -down.y, yz: down.z };
}

export function orbitPoses(plan: SpaceOrbitPlan, options: SpaceOrbitPoseOptions): SpaceOrbitPoseResult {
  const q = quatNormalize(options.orientation);
  const phase = options.phase;
  const shared = Number.isFinite(phase?.shared) ? phase.shared : 0;
  const groupPhase = Number.isFinite(phase?.group) ? phase.group : 0;
  const progress = morphProgress(options.z);
  const ease = easedProgress(progress);
  const depthWeight = 1 - ease;
  const basis = planeBasis(q);
  const facing = clamp(Math.abs(quatRotatePoint(q, { x: 0, y: 0, z: 1 }).z), 0, 1);
  const tilt = 1 - facing;
  const depthDenominator = Math.max(1e-6, plan.fit.radius);

  const windowSizes = new Map<string, SpaceSize>();
  let maxWindowWidth = 1;
  let maxWindowHeight = 1;
  for (const id of plan.order) {
    const size = windowSizeFor(id, options.windowSizes);
    windowSizes.set(id, size);
    maxWindowWidth = Math.max(maxWindowWidth, size.width);
    maxWindowHeight = Math.max(maxWindowHeight, size.height);
  }
  const spreadX = MORPH_SPREAD_X * (maxWindowWidth / DEFAULT_WINDOW_SIZE.width);
  const spreadY = MORPH_SPREAD_Y * (maxWindowHeight / DEFAULT_WINDOW_SIZE.height);

  const blendCenter = (planeX: number, planeY: number) => {
    const oriented = {
      x: planeX * basis.xx + planeY * basis.yx,
      y: planeX * basis.xy + planeY * basis.yy,
      depth: planeX * basis.xz + planeY * basis.yz,
    };
    if (ease >= 1) return { x: planeX * spreadX, y: planeY * spreadY, depth: oriented.depth };
    return {
      x: oriented.x + (planeX * spreadX - oriented.x) * ease,
      y: oriented.y + (planeY * spreadY - oriented.y) * ease,
      depth: oriented.depth,
    };
  };

  const poses: Record<string, SpacePose> = {};
  const entries: Array<{ id: string; index: number; depth: number; pose: SpacePose }> = [];
  let index = 0;
  const groupCentres = new Map<string, { x: number; y: number }>();

  for (const group of plan.groups) {
    const psi = group.offset + shared;
    const cx = plan.orbitRadius * Math.cos(psi);
    const cy = plan.orbitRadius * Math.sin(psi);
    groupCentres.set(group.id, { x: cx, y: cy });
    const wheel = group.theta + (phase?.groups?.[group.id] ?? groupPhase);
    for (const id of group.tileIds) {
      const tile = plan.tiles[id];
      if (!tile) continue;
      const angle = tile.angle + wheel;
      const px = cx + Math.cos(angle) * tile.radius;
      const py = cy + Math.sin(angle) * tile.radius;
      const point = blendCenter(px, py);
      const offset = offsetFor(id, options.tileOffsets);
      const centreX = point.x + offset.x;
      const centreY = point.y + offset.y;

      const depthNorm = clamp(point.depth / depthDenominator, -1, 1);
      const back = clamp((1 - depthNorm) * 0.5, 0, 1) * tilt;
      const scale = 1 - ORBIT_MAX_SHRINK * back * depthWeight;
      const fade = ORBIT_MAX_FADE * back * depthWeight;
      const win = windowSizes.get(id) ?? DEFAULT_WINDOW_SIZE;
      const width = tile.width * scale + (win.width - tile.width * scale) * ease;
      const height = tile.height * scale + (win.height - tile.height * scale) * ease;
      const pose: SpacePose = {
        x: centreX - width / 2,
        y: centreY - height / 2,
        width,
        height,
        scale,
        fade,
        order: 0,
        progress,
      };
      entries.push({ id, index: index++, depth: point.depth, pose });
    }
  }

  const ordered = entries.slice().sort(
    (a, b) => a.depth * depthWeight - b.depth * depthWeight || a.index - b.index,
  );
  ordered.forEach((entry, rank) => {
    entry.pose.order = rank;
  });
  for (const entry of entries) poses[entry.id] = entry.pose;

  const labels: SpaceOrbitLabel[] = [];
  for (const group of plan.groups) {
    const lead = poses[group.leadId];
    if (!lead) continue;
    labels.push({
      groupId: group.id,
      x: lead.x + lead.width / 2,
      y: lead.y,
      count: group.tileIds.length,
    });
  }

  const rings: SpaceOrbitRing[] = [];
  if (options.rings === false) return { poses, rings, labels, facing };
  if (plan.groups.length > 1 && plan.orbitRadius > 1e-6) {
    const points: SpacePoint[] = [];
    for (let i = 0; i <= SHARED_SEGMENTS; i++) {
      const angle = (TAU * i) / SHARED_SEGMENTS;
      const point = blendCenter(plan.orbitRadius * Math.cos(angle), plan.orbitRadius * Math.sin(angle));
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
      const point = blendCenter(px, py);
      points.push({ x: point.x, y: point.y });
    }
    rings.push({ id: `${group.id}:ring`, kind: "lead", groupId: group.id, points });
  }

  return { poses, rings, labels, facing };
}

/**
 * Frames the circle that holds every card at every phase and angle, clear of the minimap. The zoom is the
 * same however the disc is turned, so turning the scene never pushes cards out of the window.
 */
export function orbitFitCamera(
  plan: SpaceOrbitPlan,
  viewport: SpaceSize,
  topPadding: number = ORBIT_FIT_PADDING.top,
  minimap?: SpaceRect | null,
): SpaceCamera {
  const width = finitePositive(viewport.width, 1);
  const height = finitePositive(viewport.height, 1);
  const top = Number.isFinite(topPadding) && topPadding >= 0 ? topPadding : ORBIT_FIT_PADDING.top;
  const availWidth = Math.max(1, width - ORBIT_FIT_PADDING.side * 2);
  const availHeight = Math.max(1, height - top - ORBIT_FIT_PADDING.bottom);
  const radius = plan.fit.radius;
  const centreX = width / 2;
  const centreY = top + availHeight / 2;
  let z = radius > 1e-6 ? clamp(Math.min(availWidth, availHeight) / (2 * radius), ORBIT_FIT_MIN_ZOOM, ORBIT_FIT_MAX_ZOOM) : ORBIT_FIT_MAX_ZOOM;
  if (minimap) {
    const nearX = clamp(centreX, minimap.x, minimap.x + minimap.width);
    const nearY = clamp(centreY, minimap.y, minimap.y + minimap.height);
    const room = Math.hypot(centreX - nearX, centreY - nearY) - 4;
    if (room > 0 && radius * z > room) z = clamp(room / radius, ORBIT_FIT_MIN_ZOOM, ORBIT_FIT_MAX_ZOOM);
  }
  return { x: -centreX / z, y: -centreY / z, z };
}

/** Linear maps between the turned disc fully zoomed out and the world at the current zoom. */
export function orbitZoomMaps(orientation: SpaceQuat, z: number): {
  toWorld(point: SpacePoint): SpacePoint;
  toOverview(point: SpacePoint): SpacePoint;
} {
  const basis = planeBasis(quatNormalize(orientation));
  const ease = easedProgress(morphProgress(z));
  const mix = (from: number, to: number) => from + (to - from) * ease;
  const far = [basis.xx, basis.yx, basis.xy, basis.yy];
  const near = [mix(far[0], MORPH_SPREAD_X), mix(far[1], 0), mix(far[2], 0), mix(far[3], MORPH_SPREAD_Y)];
  const apply = (from: number[], to: number[]) => ({ x, y }: SpacePoint): SpacePoint => {
    const det = from[0] * from[3] - from[1] * from[2];
    // From the side the disc is a line and cannot be mapped back; both arrangements then count as equal.
    if (Math.abs(det) < 1e-6) return { x, y };
    const planeX = (from[3] * x - from[1] * y) / det;
    const planeY = (from[0] * y - from[2] * x) / det;
    return { x: to[0] * planeX + to[1] * planeY, y: to[2] * planeX + to[3] * planeY };
  };
  return { toWorld: apply(far, near), toOverview: apply(near, far) };
}
