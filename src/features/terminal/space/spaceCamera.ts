import type { SpaceCamera, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 1.5;
export const ZOOM_EPSILON = 1e-6;
export const MIN_WINDOW_WIDTH = 240;
export const MIN_WINDOW_HEIGHT = 160;
export const SPACE_FLIGHT_MS = 480;
export const SPACE_FLIGHT_SCALE = 1.75;
export const SPACE_FLIGHT_DURATION_MS = SPACE_FLIGHT_MS * SPACE_FLIGHT_SCALE;
export const ZOOM_SMOOTH_RATE = 14;
export const ZOOM_LOG_STEP_PER_SECOND = 5;
export const ZOOM_SETTLE_EPSILON = 0.0007;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function isAtFullZoom(zoom: number): boolean {
  return Math.abs(zoom - 1) <= ZOOM_EPSILON;
}

export function screenToWorld(camera: SpaceCamera, screen: SpacePoint): SpacePoint {
  return { x: camera.x + screen.x / camera.z, y: camera.y + screen.y / camera.z };
}

export function worldToScreen(camera: SpaceCamera, world: SpacePoint): SpacePoint {
  return { x: (world.x - camera.x) * camera.z, y: (world.y - camera.y) * camera.z };
}

export function zoomAtScreen(camera: SpaceCamera, screen: SpacePoint, targetZoom: number): SpaceCamera {
  const zoom = clampZoom(targetZoom);
  const anchor = screenToWorld(camera, screen);
  return { x: anchor.x - screen.x / zoom, y: anchor.y - screen.y / zoom, z: zoom };
}

/** dx/dy are pointer deltas in screen pixels: dragging right moves the world right. */
export function panCameraByScreen(camera: SpaceCamera, dx: number, dy: number): SpaceCamera {
  return { x: camera.x - dx / camera.z, y: camera.y - dy / camera.z, z: camera.z };
}

export function wheelZoomFactor(deltaY: number, deltaMode: number, viewportHeight: number): number {
  let dy = deltaY;
  if (deltaMode === 1) dy *= 32;
  else if (deltaMode === 2) dy *= Math.max(1, viewportHeight) * 0.8;
  return Math.exp(-dy * 0.00135);
}

export function boundsOfRects(rects: Iterable<SpaceRect>): SpaceRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

export function centerOnPoint(point: SpacePoint, viewport: SpaceSize, zoom: number): SpaceCamera {
  const z = clampZoom(zoom);
  return { x: point.x - viewport.width / (2 * z), y: point.y - viewport.height / (2 * z), z };
}

/** Centers a rect at full zoom, keeping a left margin when the window is wider than the stage. */
export function cameraForRectAtFullZoom(rect: SpaceRect, viewport: SpaceSize, margin = 12): SpaceCamera {
  const x = rect.width > viewport.width ? rect.x - margin : rect.x + rect.width / 2 - viewport.width / 2;
  const y = rect.y + rect.height / 2 - viewport.height / 2;
  return { x, y, z: 1 };
}

export function fitRectInViewport(rect: SpaceRect, viewport: SpaceSize, padding: number, maxZoom = 1): SpaceCamera {
  const width = Math.max(1, viewport.width - padding * 2);
  const height = Math.max(1, viewport.height - padding * 2);
  const zoom = clampZoom(Math.min(width / Math.max(1, rect.width), height / Math.max(1, rect.height), maxZoom));
  const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  return centerOnPoint(center, viewport, zoom);
}

export function smoothstep(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped * clamped * (3 - 2 * clamped);
}

/** Flights ease with smoothstep; zoom interpolates in log space so equal steps feel equal. */
export function interpolateCamera(from: SpaceCamera, to: SpaceCamera, progress: number): SpaceCamera {
  const t = smoothstep(progress);
  if (t <= 0) return { x: from.x, y: from.y, z: clampZoom(from.z) };
  if (t >= 1) return { x: to.x, y: to.y, z: clampZoom(to.z) };
  const fromZ = clampZoom(from.z);
  const toZ = clampZoom(to.z);
  const z = clampZoom(Math.exp(Math.log(fromZ) + (Math.log(toZ) - Math.log(fromZ)) * t));
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z,
  };
}

export function stepZoomToward(currentZoom: number, targetZoom: number, dtSeconds: number): number {
  const from = clampZoom(currentZoom);
  const to = clampZoom(targetZoom);
  if (!(dtSeconds > 0)) return from;
  const logStep = Math.log(to / from) * (1 - Math.exp(-ZOOM_SMOOTH_RATE * dtSeconds));
  const cap = ZOOM_LOG_STEP_PER_SECOND * dtSeconds;
  return clampZoom(from * Math.exp(Math.min(cap, Math.max(-cap, logStep))));
}

export function isZoomSettled(currentZoom: number, targetZoom: number): boolean {
  return Math.abs(targetZoom - currentZoom) < ZOOM_SETTLE_EPSILON * Math.max(0.5, targetZoom);
}

/** Resolves one card's world rect at a zoom level. */
export type SpaceRectAtZoom = (zoom: number) => SpaceRect | null;

const FLING_FRICTION = { calm: 9.5, lively: 6.4 } as const;
export const FLING_START_SPEED = 240;
const FLING_STOP_SPEED = 26;

/** Moves a released pan on by dt seconds; `next` is null once it has run out. */
export function stepPanFling(
  velocity: { vx: number; vy: number },
  motion: "calm" | "lively",
  dt: number,
): { dx: number; dy: number; next: { vx: number; vy: number } | null } {
  const friction = FLING_FRICTION[motion];
  const keep = Math.exp(-friction * Math.max(0, dt));
  // Exact distance under exponential friction, so 60 Hz and 240 Hz end at the same place.
  const share = (1 - keep) / friction;
  const next = { vx: velocity.vx * keep, vy: velocity.vy * keep };
  return {
    dx: velocity.vx * share,
    dy: velocity.vy * share,
    next: Math.hypot(next.vx, next.vy) < FLING_STOP_SPEED ? null : next,
  };
}

export type SpaceZoomAnchor = {
  /** Pointer position inside the anchored card rect, clamped to 0..1. */
  fx: number;
  fy: number;
  /** World offset from the clamped card spot to the pointer world point. */
  ox: number;
  oy: number;
  /** Resolves the anchored card's world rect at a zoom level. */
  resolve: SpaceRectAtZoom;
};

export type SpaceAnchorResolver = (screen: SpacePoint, camera: SpaceCamera) => SpaceZoomAnchor | null;

export function makeSpaceZoomAnchor(
  rectAtCurrentZoom: SpaceRect,
  worldPoint: SpacePoint,
  resolve: (zoom: number) => SpaceRect | null,
): SpaceZoomAnchor {
  const width = Math.max(1e-6, rectAtCurrentZoom.width);
  const height = Math.max(1e-6, rectAtCurrentZoom.height);
  const fx = Math.min(1, Math.max(0, (worldPoint.x - rectAtCurrentZoom.x) / width));
  const fy = Math.min(1, Math.max(0, (worldPoint.y - rectAtCurrentZoom.y) / height));
  return {
    fx,
    fy,
    ox: worldPoint.x - (rectAtCurrentZoom.x + fx * width),
    oy: worldPoint.y - (rectAtCurrentZoom.y + fy * height),
    resolve,
  };
}

export function anchoredCameraAt(
  screen: SpacePoint,
  world: SpacePoint,
  anchor: SpaceZoomAnchor | null | undefined,
  targetZoom: number,
): SpaceCamera {
  const z = clampZoom(targetZoom);
  let wx = world.x;
  let wy = world.y;
  if (anchor) {
    const rect = anchor.resolve(z);
    if (rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) {
      wx = rect.x + anchor.fx * rect.width + anchor.ox;
      wy = rect.y + anchor.fy * rect.height + anchor.oy;
    }
  }
  return { x: wx - screen.x / z, y: wy - screen.y / z, z };
}

export function cameraAtZoom(
  camera: SpaceCamera,
  screen: SpacePoint,
  targetZoom: number,
  anchor?: SpaceZoomAnchor | null,
): SpaceCamera {
  return anchoredCameraAt(screen, screenToWorld(camera, screen), anchor, targetZoom);
}

/** Snaps the camera translation so the world origin lands on the device pixel grid. */
export function snapCameraTranslation(camera: SpaceCamera, dpr = 1): SpaceCamera {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const scale = camera.z * ratio;
  if (!Number.isFinite(scale) || scale <= 0) return camera;
  const x = Math.round(camera.x * scale) / scale;
  const y = Math.round(camera.y * scale) / scale;
  if (x === camera.x && y === camera.y) return camera;
  return { ...camera, x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

export function viewportWorldRect(camera: SpaceCamera, viewport: SpaceSize, margin = 0): SpaceRect {
  return {
    x: camera.x - margin / camera.z,
    y: camera.y - margin / camera.z,
    width: viewport.width / camera.z + (margin * 2) / camera.z,
    height: viewport.height / camera.z + (margin * 2) / camera.z,
  };
}

export function rectIntersectsViewport(rect: SpaceRect, camera: SpaceCamera, viewport: SpaceSize, margin = 0): boolean {
  const view = viewportWorldRect(camera, viewport, margin);
  return rect.x + rect.width >= view.x && rect.x <= view.x + view.width
    && rect.y + rect.height >= view.y && rect.y <= view.y + view.height;
}

export function rectVisibleOnScreen(rect: SpaceRect, camera: SpaceCamera, viewport: SpaceSize): boolean {
  const left = (rect.x - camera.x) * camera.z;
  const top = (rect.y - camera.y) * camera.z;
  const right = left + rect.width * camera.z;
  const bottom = top + rect.height * camera.z;
  return right > 0 && left < viewport.width && bottom > 0 && top < viewport.height;
}

export function screenCenterDistanceSq(rect: SpaceRect, camera: SpaceCamera, viewport: SpaceSize): number {
  const cx = (rect.x + rect.width / 2 - camera.x) * camera.z - viewport.width / 2;
  const cy = (rect.y + rect.height / 2 - camera.y) * camera.z - viewport.height / 2;
  return cx * cx + cy * cy;
}

export function clampWindowRect(rect: SpaceRect): SpaceRect {
  const width = Math.max(MIN_WINDOW_WIDTH, Number.isFinite(rect.width) ? rect.width : MIN_WINDOW_WIDTH);
  const height = Math.max(MIN_WINDOW_HEIGHT, Number.isFinite(rect.height) ? rect.height : MIN_WINDOW_HEIGHT);
  return {
    x: Number.isFinite(rect.x) ? rect.x : 0,
    y: Number.isFinite(rect.y) ? rect.y : 0,
    width,
    height,
  };
}
