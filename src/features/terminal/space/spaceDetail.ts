import { rectVisibleOnScreen, screenCenterDistanceSq } from "./spaceCamera";
import type { SpaceCamera, SpaceDetail, SpaceRect, SpaceSize } from "./spaceTypes";

export const LIVE_PROGRESS = 0.37;
export const LIVE_HYSTERESIS = 0.02;
export const NEAR_ZOOM = 0.70;
export const MID_ZOOM = 0.42;
export const DETAIL_HYSTERESIS = 0.012;
export const MAX_FULL_DETAIL = 8;
export const NEAR_VIEWPORT_MARGIN_PX = 40;
export const MID_LINE_HEIGHT = 17;
export const MID_HEADER_HEIGHT = 30;
export const TEXT_LINE_COUNT = 32;

export type DetailResult = {
  levels: Record<string, SpaceDetail>;
  nearIds: string[];
  farTiers: Record<string, number>;
  midLines: Record<string, number>;
};

export type DetailWindow = { id: string; rect: SpaceRect };
export type LiveWindow = DetailWindow & { progress: number };

/** Cards that show a real terminal: at most eight, on screen, past the live progress threshold, nearest the centre first. */
export function pickLiveSet(
  windows: readonly LiveWindow[],
  camera: SpaceCamera,
  viewport: SpaceSize,
  previous: ReadonlySet<string> = new Set(),
): string[] {
  const candidates: Array<{ id: string; distance: number }> = [];
  for (const window of windows) {
    if (!rectVisibleOnScreen(window.rect, camera, viewport)) continue;
    const wasLive = previous.has(window.id);
    const threshold = wasLive ? LIVE_PROGRESS - LIVE_HYSTERESIS : LIVE_PROGRESS;
    if (!(window.progress > threshold)) continue;
    candidates.push({ id: window.id, distance: screenCenterDistanceSq(window.rect, camera, viewport) });
  }
  candidates.sort((first, second) => first.distance - second.distance || first.id.localeCompare(second.id));
  return candidates.slice(0, MAX_FULL_DETAIL).map((item) => item.id);
}

export function farTierFor(screenWidth: number, screenHeight: number): number {
  if (screenWidth >= 392 && screenHeight >= 166) return 7;
  if (screenWidth >= 284 && screenHeight >= 111) return 6;
  if (screenWidth >= 159 && screenHeight >= 74) return 5;
  if (screenWidth >= 124 && screenHeight >= 42) return 4;
  if (screenWidth >= 72 && screenHeight >= 44) return 2;
  if (screenWidth >= 44 && screenHeight >= 27) return 1;
  return 0;
}

export function farLineCount(tier: number): number {
  if (tier === 7) return 8;
  if (tier === 6) return 5;
  if (tier === 5) return 3;
  return 0;
}

export function midLineCount(screenHeight: number, available = TEXT_LINE_COUNT): number {
  const count = Math.floor((screenHeight - 2.8 - MID_HEADER_HEIGHT - 2) / MID_LINE_HEIGHT);
  return Math.max(1, Math.min(available, Number.isFinite(count) ? count : 1));
}

/**
 * Picks the detail level of every terminal. At most eight near, on-screen
 * terminals get full detail; thresholds carry hysteresis from the last frame.
 */
export function pickSpaceDetail(
  windows: readonly DetailWindow[],
  camera: SpaceCamera,
  viewport: SpaceSize,
  previous: ReadonlyMap<string, SpaceDetail> = new Map(),
): DetailResult {
  const nearCandidates: Array<{ id: string; distance: number }> = [];
  for (const window of windows) {
    if (!rectVisibleOnScreen(window.rect, camera, viewport) && !visibleWithMargin(window.rect, camera, viewport)) continue;
    const wasNear = previous.get(window.id) === "near";
    const eligible = wasNear ? camera.z >= NEAR_ZOOM - DETAIL_HYSTERESIS : camera.z >= NEAR_ZOOM + DETAIL_HYSTERESIS;
    if (!eligible) continue;
    nearCandidates.push({ id: window.id, distance: screenCenterDistanceSq(window.rect, camera, viewport) });
  }
  nearCandidates.sort((first, second) => first.distance - second.distance || first.id.localeCompare(second.id));
  const nearIds = nearCandidates.slice(0, MAX_FULL_DETAIL).map((item) => item.id);
  const nearSet = new Set(nearIds);
  const levels: Record<string, SpaceDetail> = {};
  const farTiers: Record<string, number> = {};
  const midLines: Record<string, number> = {};
  for (const window of windows) {
    const prev = previous.get(window.id);
    let level: SpaceDetail;
    if (nearSet.has(window.id)) level = "near";
    else if (prev === "far") level = camera.z > MID_ZOOM + DETAIL_HYSTERESIS ? "mid" : "far";
    else if (prev === "mid" || prev === "near") level = camera.z < MID_ZOOM - DETAIL_HYSTERESIS ? "far" : "mid";
    else level = camera.z > MID_ZOOM + DETAIL_HYSTERESIS ? "mid" : "far";
    levels[window.id] = level;
    const screenWidth = window.rect.width * camera.z;
    const screenHeight = window.rect.height * camera.z;
    if (level === "far") farTiers[window.id] = farTierFor(screenWidth, screenHeight);
    if (level === "mid") midLines[window.id] = midLineCount(screenHeight);
  }
  return { levels, nearIds, farTiers, midLines };
}

function visibleWithMargin(rect: SpaceRect, camera: SpaceCamera, viewport: SpaceSize): boolean {
  const margin = NEAR_VIEWPORT_MARGIN_PX;
  const left = (rect.x - camera.x) * camera.z;
  const top = (rect.y - camera.y) * camera.z;
  const right = left + rect.width * camera.z;
  const bottom = top + rect.height * camera.z;
  return right >= -margin && left <= viewport.width + margin && bottom >= -margin && top <= viewport.height + margin;
}

export function isWaitingOnScreen(window: DetailWindow, result: DetailResult, camera: SpaceCamera, viewport: SpaceSize): boolean {
  if (result.levels[window.id] !== "near") return false;
  return rectVisibleOnScreen(window.rect, camera, viewport);
}
