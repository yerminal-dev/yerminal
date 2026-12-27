import { SPACE_WINDOW_HEIGHT, SPACE_WINDOW_WIDTH } from "./spaceTiles";
import type { SpacePose, SpaceTile, SpaceTileLayout } from "./spaceModel";
import type { SpaceCamera, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

export const MORPH_START_ZOOM = 0.36;
export const MORPH_END_ZOOM = 0.74;
export const MORPH_SPREAD_X = 1.42;
export const MORPH_SPREAD_Y = 3.05;
export const SPACE_FIT_MAX_ZOOM = 0.354;
export const SPACE_FIT_MIN_ZOOM = 0.04;

export const DEFAULT_WINDOW_SIZE: SpaceSize = {
  width: SPACE_WINDOW_WIDTH,
  height: SPACE_WINDOW_HEIGHT,
};

export type TileOffsets = Readonly<Record<string, SpacePoint>>;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function smoothstep(value: number): number {
  const clamped = clamp01(value);
  return clamped * clamped * (3 - 2 * clamped);
}

function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

/** Linear log-zoom progress: 0 at 0.36, 1 at 0.74. */
export function morphProgress(z: number): number {
  if (!Number.isFinite(z) || z <= 0) return 0;
  return clamp01(Math.log(z / MORPH_START_ZOOM) / Math.log(MORPH_END_ZOOM / MORPH_START_ZOOM));
}

/** Smoothstep of a normalized progress value. */
export function easedProgress(progress: number): number {
  return smoothstep(progress);
}

/** Eased morph progress for a zoom value. */
export function morphEase(z: number): number {
  return smoothstep(morphProgress(z));
}

export type MorphPhaseAlphas = {
  header: number;
  body: number;
  terminalText: number;
  summary: number;
  path: number;
  links: number;
};

/** Per-part alphas driven by morph progress p (0 at cards, 1 at terminals). */
export function morphPhaseAlphas(progress: number): MorphPhaseAlphas {
  const p = clamp01(progress);
  return {
    header: smoothstep(p / 0.6),
    body: smoothstep((p - 0.18) / 0.34),
    terminalText: smoothstep((p - 0.37) / 0.4),
    summary: 1 - smoothstep((p - 0.2) / 0.19),
    path: smoothstep((p - 0.6) / 0.3),
    links: 1 - smoothstep(p / 0.45),
  };
}

/** Centre of the tile-space bounds; the spread pivot. */
export function tileBoundsCenter(layout: SpaceTileLayout): SpacePoint {
  return {
    x: layout.bounds.x + layout.bounds.width * 0.5,
    y: layout.bounds.y + layout.bounds.height * 0.5,
  };
}

/** Spreads a tile-space point around the layout bounds centre by ease (0..1). */
export function spreadPoint(point: SpacePoint, layout: SpaceTileLayout, ease: number): SpacePoint {
  const amount = Number.isFinite(ease) ? ease : 0;
  const centre = tileBoundsCenter(layout);
  const factorX = lerp(1, MORPH_SPREAD_X, amount);
  const factorY = lerp(1, MORPH_SPREAD_Y, amount);
  return {
    x: centre.x + (point.x - centre.x) * factorX,
    y: centre.y + (point.y - centre.y) * factorY,
  };
}

/** Inverse of spreadPoint: maps a spread world point back into tile space. */
export function unspreadPoint(point: SpacePoint, layout: SpaceTileLayout, ease: number): SpacePoint {
  const amount = Number.isFinite(ease) ? ease : 0;
  const centre = tileBoundsCenter(layout);
  const factorX = lerp(1, MORPH_SPREAD_X, amount);
  const factorY = lerp(1, MORPH_SPREAD_Y, amount);
  return {
    x: centre.x + (point.x - centre.x) / factorX,
    y: centre.y + (point.y - centre.y) / factorY,
  };
}

/** Pose of one tile at zoom z: card rect grows and spreads into the terminal window. */
export function spacePose(
  tile: SpaceTile,
  layout: SpaceTileLayout,
  z: number,
  windowSize: SpaceSize = DEFAULT_WINDOW_SIZE,
  tileOffset?: SpacePoint,
): SpacePose {
  const progress = morphProgress(z);
  const ease = easedProgress(progress);
  const centre = tileBoundsCenter(layout);
  const offsetX = tileOffset && Number.isFinite(tileOffset.x) ? tileOffset.x : 0;
  const offsetY = tileOffset && Number.isFinite(tileOffset.y) ? tileOffset.y : 0;
  const tileCx = tile.rect.x + offsetX + tile.rect.width * 0.5;
  const tileCy = tile.rect.y + offsetY + tile.rect.height * 0.5;
  const factorX = lerp(1, MORPH_SPREAD_X, ease);
  const factorY = lerp(1, MORPH_SPREAD_Y, ease);
  const cx = centre.x + (tileCx - centre.x) * factorX;
  const cy = centre.y + (tileCy - centre.y) * factorY;
  const windowWidth = Number.isFinite(windowSize.width) && windowSize.width > 0
    ? windowSize.width
    : SPACE_WINDOW_WIDTH;
  const windowHeight = Number.isFinite(windowSize.height) && windowSize.height > 0
    ? windowSize.height
    : SPACE_WINDOW_HEIGHT;
  const width = lerp(tile.rect.width, windowWidth, ease);
  const height = lerp(tile.rect.height, windowHeight, ease);
  const order = layout.order.indexOf(tile.id);
  return {
    x: cx - width * 0.5,
    y: cy - height * 0.5,
    width,
    height,
    scale: 1,
    fade: 0,
    order: order >= 0 ? order : 0,
    progress,
  };
}

export type SpaceAnchor = {
  tileId: string;
  fx: number;
  fy: number;
  ox: number;
  oy: number;
};

/** Finds the card nearest a world point and records the grabbed spot inside it. */
export function findSpaceAnchor(
  layout: SpaceTileLayout,
  z: number,
  worldPoint: SpacePoint,
  windowSize: SpaceSize = DEFAULT_WINDOW_SIZE,
  tileOffsets?: TileOffsets,
): SpaceAnchor | null {
  let best: { tile: SpaceTile; rect: SpacePose; distance: number } | null = null;
  for (const id of layout.order) {
    const tile = layout.tiles[id];
    if (!tile) continue;
    const rect = spacePose(tile, layout, z, windowSize, tileOffsets?.[id]);
    const dx = Math.max(rect.x - worldPoint.x, 0, worldPoint.x - (rect.x + rect.width));
    const dy = Math.max(rect.y - worldPoint.y, 0, worldPoint.y - (rect.y + rect.height));
    const distance = Math.hypot(dx, dy);
    if (!best || distance < best.distance) best = { tile, rect, distance };
  }
  if (!best) return null;
  const rect = best.rect;
  const fx = rect.width > 0 ? clamp01((worldPoint.x - rect.x) / rect.width) : 0;
  const fy = rect.height > 0 ? clamp01((worldPoint.y - rect.y) / rect.height) : 0;
  return {
    tileId: best.tile.id,
    fx,
    fy,
    ox: worldPoint.x - (rect.x + fx * rect.width),
    oy: worldPoint.y - (rect.y + fy * rect.height),
  };
}

/** World point that places the anchored card spot under the pointer at zoom z. */
export function anchoredWorldPoint(
  anchor: SpaceAnchor,
  layout: SpaceTileLayout,
  z: number,
  windowSize: SpaceSize = DEFAULT_WINDOW_SIZE,
  tileOffsets?: TileOffsets,
): SpacePoint | null {
  const tile = layout.tiles[anchor.tileId];
  if (!tile) return null;
  const rect = spacePose(tile, layout, z, windowSize, tileOffsets?.[anchor.tileId]);
  return {
    x: rect.x + anchor.fx * rect.width + anchor.ox,
    y: rect.y + anchor.fy * rect.height + anchor.oy,
  };
}

/** Camera translation that keeps the anchored card under the screen point at zoom z. */
export function spaceCameraAt(
  screenPoint: SpacePoint,
  worldPoint: SpacePoint,
  z: number,
  anchor?: SpaceAnchor | null,
  layout?: SpaceTileLayout,
  windowSize: SpaceSize = DEFAULT_WINDOW_SIZE,
  tileOffsets?: TileOffsets,
): SpaceCamera {
  const zoom = Number.isFinite(z) && z > 0 ? z : 1;
  const target = anchor && layout
    ? anchoredWorldPoint(anchor, layout, zoom, windowSize, tileOffsets) ?? worldPoint
    : worldPoint;
  return {
    x: target.x - screenPoint.x / zoom,
    y: target.y - screenPoint.y / zoom,
    z: zoom,
  };
}

function overlaps(first: SpaceRect, second: SpaceRect): boolean {
  return first.x < second.x + second.width
    && first.x + first.width > second.x
    && first.y < second.y + second.height
    && first.y + first.height > second.y;
}

function fitBounds(layout: SpaceTileLayout, tileOffsets?: TileOffsets): SpaceRect {
  if (!tileOffsets) return layout.bounds;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const id of layout.order) {
    const tile = layout.tiles[id];
    if (!tile) continue;
    const dx = tileOffsets[id]?.x ?? 0;
    const dy = tileOffsets[id]?.y ?? 0;
    if (![dx, dy].every(Number.isFinite)) continue;
    minX = Math.min(minX, tile.rect.x + dx);
    minY = Math.min(minY, tile.rect.y + dy);
    maxX = Math.max(maxX, tile.rect.x + dx + tile.rect.width);
    maxY = Math.max(maxY, tile.rect.y + dy + tile.rect.height);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return layout.bounds;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/** Fits the tile overview into the viewport, nudging/shrinking away from the minimap rect. */
export function fitSpaceCamera(
  layout: SpaceTileLayout,
  viewport: SpaceSize,
  minimap?: SpaceRect | null,
  tileOffsets?: TileOffsets,
): SpaceCamera {
  const width = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1;
  const height = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 1;
  const bounds = fitBounds(layout, tileOffsets);
  const padX = Math.min(44, Math.max(16, Math.round(width * 0.022)));
  const headerReservePx = 26;
  const padTopTiles = Math.min(42, Math.max(14, Math.round(height * 0.024))) + headerReservePx;
  const padBottom = Math.min(36, Math.max(14, Math.round(height * 0.024)));
  const availW = Math.max(60, width - padX * 2);
  const availH = Math.max(60, height - padTopTiles - padBottom);
  let zoom = Math.min(
    SPACE_FIT_MAX_ZOOM,
    Math.max(SPACE_FIT_MIN_ZOOM, Math.min(
      availW / Math.max(1, bounds.width),
      availH / Math.max(1, bounds.height),
    )),
  );
  const tileRects: SpaceRect[] = [];
  for (const id of layout.order) {
    const tile = layout.tiles[id];
    if (!tile) continue;
    const dx = tileOffsets?.[id]?.x;
    const dy = tileOffsets?.[id]?.y;
    tileRects.push({
      x: tile.rect.x + (Number.isFinite(dx) ? dx! : 0),
      y: tile.rect.y + (Number.isFinite(dy) ? dy! : 0),
      width: tile.rect.width,
      height: tile.rect.height,
    });
  }
  const minimapBox: SpaceRect | null = minimap
    ? {
      x: minimap.x - 6,
      y: minimap.y - 6,
      width: minimap.width + 12,
      height: minimap.height + 12,
    }
    : null;
  const centreX = bounds.x + bounds.width * 0.5;
  const centreY = bounds.y + bounds.height * 0.5;
  const screenCy = padTopTiles + (height - padTopTiles - padBottom) * 0.5;

  const minimapOverlap = (cameraX: number, cameraY: number, z: number) => {
    if (!minimapBox) return { hit: false, needUp: 0, needLeft: 0 };
    let hit = false;
    let needUp = 0;
    let needLeft = 0;
    for (const tile of tileRects) {
      const screenRect: SpaceRect = {
        x: (tile.x - cameraX) * z,
        y: (tile.y - cameraY) * z,
        width: tile.width * z,
        height: tile.height * z,
      };
      if (!overlaps(screenRect, minimapBox)) continue;
      hit = true;
      needUp = Math.max(needUp, screenRect.y + screenRect.height - minimapBox.y + 2);
      needLeft = Math.max(needLeft, screenRect.x + screenRect.width - minimapBox.x + 2);
    }
    return { hit, needUp, needLeft };
  };

  const solve = (z: number) => {
    let cameraX = centreX - width * 0.5 / z;
    let cameraY = centreY - screenCy / z;
    let overlap = minimapOverlap(cameraX, cameraY, z);
    if (overlap.hit) {
      const currentTop = (bounds.y - cameraY) * z;
      const maxShiftUp = Math.max(0, currentTop - (headerReservePx + 10));
      if (overlap.needUp <= maxShiftUp) {
        cameraY += overlap.needUp / z;
        overlap = minimapOverlap(cameraX, cameraY, z);
      } else if (maxShiftUp > 0) {
        cameraY += maxShiftUp / z;
        overlap = minimapOverlap(cameraX, cameraY, z);
      }
    }
    if (overlap.hit) {
      const currentLeft = (bounds.x - cameraX) * z;
      const maxShiftLeft = Math.max(0, currentLeft - 12);
      if (overlap.needLeft <= maxShiftLeft) {
        cameraX += overlap.needLeft / z;
        overlap = minimapOverlap(cameraX, cameraY, z);
      } else if (maxShiftLeft > 0) {
        cameraX += maxShiftLeft / z;
        overlap = minimapOverlap(cameraX, cameraY, z);
      }
    }
    return { x: cameraX, y: cameraY, z, hit: overlap.hit };
  };

  let solution = solve(zoom);
  let guard = 0;
  while (solution.hit && zoom > SPACE_FIT_MIN_ZOOM + 0.004 && guard < 10) {
    guard += 1;
    zoom = Math.max(SPACE_FIT_MIN_ZOOM, zoom * 0.965);
    solution = solve(zoom);
  }
  return { x: solution.x, y: solution.y, z: solution.z };
}
