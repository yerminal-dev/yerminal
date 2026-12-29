import { rectVisibleOnScreen, screenCenterDistanceSq } from "./spaceCamera";
import type { SpaceCamera, SpaceRect, SpaceSize } from "./spaceTypes";

/** Real terminals show once a card has fully grown; until then the overview paints their text at a readable size. */
export const LIVE_PROGRESS = 0.98;
export const LIVE_HYSTERESIS = 0.02;
export const MAX_FULL_DETAIL = 8;

export type LiveWindow = { id: string; rect: SpaceRect; progress: number };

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
