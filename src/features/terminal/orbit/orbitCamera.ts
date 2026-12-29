import type { OrbitPoint, OrbitSize } from "./orbitTypes";

export const ORBIT_ZOOM_MIN = 0.5;
export const ORBIT_ZOOM_MAX = 2.5;
export const ORBIT_ZOOM_STEP = 1.1;

export function clampOrbitZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const clamped = Math.min(ORBIT_ZOOM_MAX, Math.max(ORBIT_ZOOM_MIN, value));
  return Math.round(clamped * 1000) / 1000;
}

/** Ctrl+wheel (and trackpad pinch): up zooms in one 1.1 step, down zooms out. */
export function wheelOrbitZoom(current: number, deltaY: number): number {
  if (!deltaY) return clampOrbitZoom(current);
  return clampOrbitZoom(deltaY < 0 ? current * ORBIT_ZOOM_STEP : current / ORBIT_ZOOM_STEP);
}

/** Keeps at least half of the smaller of content and stage in sight along one axis. */
export function clampOrbitOrigin(origin: number, scaled: number, stage: number): number {
  if (scaled <= 0 || stage <= 0) return origin;
  const minVisible = Math.max(1, Math.min(scaled, stage) * 0.5);
  const min = -(scaled - minVisible);
  const max = stage - minVisible;
  return Math.min(max, Math.max(min, origin));
}

export type OrbitCameraPlacement = {
  zoom: number;
  originX: number;
  originY: number;
  panX: number;
  panY: number;
  scrollLeft: number;
  scrollTop: number;
};

export function placeOrbitCamera(input: {
  zoom: number;
  originX: number;
  originY: number;
  content: OrbitSize;
  stage: OrbitSize;
}): OrbitCameraPlacement {
  const zoom = clampOrbitZoom(input.zoom);
  const scaledW = input.content.width * zoom;
  const scaledH = input.content.height * zoom;
  const originX = clampOrbitOrigin(input.originX, scaledW, input.stage.width);
  const originY = clampOrbitOrigin(input.originY, scaledH, input.stage.height);
  const maxScrollX = Math.max(0, scaledW - input.stage.width);
  const maxScrollY = Math.max(0, scaledH - input.stage.height);
  const scrollLeft = Math.min(maxScrollX, Math.max(0, -originX));
  const scrollTop = Math.min(maxScrollY, Math.max(0, -originY));
  return { zoom, originX, originY, panX: originX + scrollLeft, panY: originY + scrollTop, scrollLeft, scrollTop };
}

/** Changes the factor while keeping the content point under the anchor at the same stage pixel. */
export function zoomOrbitCamera(input: {
  zoom: number;
  originX: number;
  originY: number;
  nextZoom: number;
  anchor: OrbitPoint;
  content: OrbitSize;
  stage: OrbitSize;
}): OrbitCameraPlacement {
  const zoom = clampOrbitZoom(input.nextZoom);
  const oldZoom = input.zoom > 0 ? input.zoom : 1;
  const baseX = (input.anchor.x - input.originX) / oldZoom;
  const baseY = (input.anchor.y - input.originY) / oldZoom;
  return placeOrbitCamera({
    zoom,
    originX: input.anchor.x - baseX * zoom,
    originY: input.anchor.y - baseY * zoom,
    content: input.content,
    stage: input.stage,
  });
}
