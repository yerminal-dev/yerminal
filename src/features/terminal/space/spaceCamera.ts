import type { SpaceCamera, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 1.5;
export const ZOOM_EPSILON = 1e-6;
export const MIN_WINDOW_WIDTH = 240;
export const MIN_WINDOW_HEIGHT = 160;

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

export function unionRects(first: SpaceRect, second: SpaceRect): SpaceRect {
  const minX = Math.min(first.x, second.x);
  const minY = Math.min(first.y, second.y);
  const maxX = Math.max(first.x + first.width, second.x + second.width);
  const maxY = Math.max(first.y + first.height, second.y + second.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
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

export function easeInOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 4 * clamped * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

export function interpolateCamera(from: SpaceCamera, to: SpaceCamera, progress: number): SpaceCamera {
  const t = easeInOutCubic(progress);
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: clampZoom(from.z + (to.z - from.z) * t),
  };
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
