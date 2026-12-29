import { clampOrbitZoom } from "./orbitCamera";
import type { OrbitCardData, OrbitPrefs, OrbitSpeed } from "./orbitTypes";

export const ORBIT_PREFS_STORAGE_PREFIX = "yerminal:orbit-prefs:v1:";

export function orbitPrefsStorageKey(workspaceId: string): string {
  return `${ORBIT_PREFS_STORAGE_PREFIX}${workspaceId}`;
}

export function defaultOrbitPrefs(): OrbitPrefs {
  return { minimizedIds: [], running: true, speed: 1 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeMinimizedIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function sanitizeSpeed(value: unknown): OrbitSpeed {
  return value === 2 || value === 4 ? value : 1;
}

function sanitizeZoom(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 0.5 || value > 2.5) return undefined;
  return clampOrbitZoom(value);
}

export function readOrbitPrefs(workspaceId: string, storage: Storage = localStorage): OrbitPrefs {
  try {
    const raw = storage.getItem(orbitPrefsStorageKey(workspaceId));
    if (raw === null) return defaultOrbitPrefs();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return defaultOrbitPrefs();
    const zoom = sanitizeZoom(parsed.zoom);
    return {
      minimizedIds: sanitizeMinimizedIds(parsed.minimizedIds),
      running: typeof parsed.running === "boolean" ? parsed.running : true,
      speed: sanitizeSpeed(parsed.speed),
      ...(zoom !== undefined && zoom !== 1 ? { zoom } : {}),
    };
  } catch {
    return defaultOrbitPrefs();
  }
}

export function writeOrbitPrefs(workspaceId: string, prefs: OrbitPrefs, storage: Storage = localStorage): void {
  try {
    if (!storage.setItem) return;
    const zoom = sanitizeZoom(prefs.zoom);
    const sanitized: OrbitPrefs = {
      minimizedIds: sanitizeMinimizedIds(prefs.minimizedIds),
      running: typeof prefs.running === "boolean" ? prefs.running : true,
      speed: sanitizeSpeed(prefs.speed),
      ...(zoom !== undefined && zoom !== 1 ? { zoom } : {}),
    };
    storage.setItem(orbitPrefsStorageKey(workspaceId), JSON.stringify(sanitized));
  } catch {
    // Storage can be blocked or full; preferences stay at their in-memory values.
  }
}

/** The dock toggle: minimise every orbiting idle/done card, or restore them when none is orbiting. */
export function minimizeIdle(cards: readonly OrbitCardData[]): readonly string[] {
  const passive = (status: OrbitCardData["status"]) => status === "idle" || status === "done";
  const minimize = cards.some((card) => !card.minimized && passive(card.status));
  return cards
    .filter((card) => (minimize ? card.minimized || passive(card.status) : card.minimized && !passive(card.status)))
    .map((card) => card.id);
}
