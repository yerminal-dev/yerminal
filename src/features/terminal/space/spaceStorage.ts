import { clampWindowRect, clampZoom, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from "./spaceCamera";
import type { SpaceCamera, SpaceFilter, SpaceLayoutKind, SpaceRect, TerminalLayoutMode } from "./spaceTypes";

export const SPACE_LAYOUT_STORAGE_PREFIX = "yerminal:space-layout:v1:";
export const LEGACY_FLOATING_STORAGE_PREFIX = "yerminal:floating-terminal-layout:v1:";
export const SPACE_STORAGE_VERSION = 1;
export const LEGACY_CANVAS_WIDTH = 1440;
export const LEGACY_CANVAS_HEIGHT = 900;
export const LEGACY_GROUP_STRIDE = 1600;

export type SpaceWindow = SpaceRect & { manual?: boolean };
export type SpaceManualByLayout = Record<SpaceLayoutKind, Record<string, SpaceWindow>>;
export type SpaceDoc = {
  version: number;
  layout: SpaceLayoutKind;
  mode: TerminalLayoutMode;
  camera: SpaceCamera;
  cameraSet: boolean;
  windows: Record<string, SpaceWindow>;
  manualByLayout: SpaceManualByLayout;
  awaiting: Record<string, SpaceRect>;
  filter: SpaceFilter;
  animation?: boolean;
};

export type SpaceStorage = Pick<Storage, "getItem"> & Partial<Pick<Storage, "setItem" | "key" | "length">>;

export function spaceStorageKey(workspaceId: string): string {
  return `${SPACE_LAYOUT_STORAGE_PREFIX}${workspaceId}`;
}

export function legacyFloatingStorageKey(workspaceId: string, groupId: string): string {
  return `${LEGACY_FLOATING_STORAGE_PREFIX}${workspaceId}:${groupId}`;
}

export function defaultSpaceDoc(): SpaceDoc {
  return {
    version: SPACE_STORAGE_VERSION,
    layout: "constellations",
    mode: "tiled",
    camera: { x: 0, y: 0, z: 1 },
    cameraSet: false,
    windows: {},
    manualByLayout: { constellations: {}, lanes: {} },
    awaiting: {},
    filter: "all",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function safeGet(storage: SpaceStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function sanitizeSpaceRect(value: unknown): SpaceRect | null {
  if (!isRecord(value)) return null;
  if (!finite(value.x) || !finite(value.y) || !finite(value.width) || !finite(value.height)) return null;
  const rect = clampWindowRect({ x: value.x, y: value.y, width: value.width, height: value.height });
  return rect;
}

function sanitizeWindow(value: unknown): SpaceWindow | null {
  const rect = sanitizeSpaceRect(value);
  if (!rect) return null;
  const record = value as Record<string, unknown>;
  return record.manual === false ? rect : { ...rect, manual: true };
}

function sanitizeWindows(value: unknown): Record<string, SpaceWindow> {
  const result: Record<string, SpaceWindow> = {};
  if (!isRecord(value)) return result;
  for (const [id, entry] of Object.entries(value)) {
    if (!id || id.length > 128) continue;
    const window = sanitizeWindow(entry);
    if (window) result[id] = window;
  }
  return result;
}

function sanitizeAwaiting(value: unknown): Record<string, SpaceRect> {
  const result: Record<string, SpaceRect> = {};
  if (!isRecord(value)) return result;
  for (const [id, entry] of Object.entries(value)) {
    if (!id || id.length > 128) continue;
    const rect = sanitizeSpaceRect(entry);
    if (rect) result[id] = rect;
  }
  return result;
}

function sanitizeCamera(value: unknown): { camera: SpaceCamera; present: boolean } {
  if (!isRecord(value)) return { camera: { x: 0, y: 0, z: 1 }, present: false };
  if (!finite(value.x) || !finite(value.y) || !finite(value.z)) return { camera: { x: 0, y: 0, z: 1 }, present: false };
  return {
    camera: { x: value.x, y: value.y, z: clampZoom(value.z) },
    present: true,
  };
}

export function sanitizeSpaceDoc(value: unknown): SpaceDoc | null {
  if (!isRecord(value)) return null;
  const camera = sanitizeCamera(value.camera);
  const layout: SpaceLayoutKind = value.layout === "lanes" ? "lanes" : "constellations";
  const mode: TerminalLayoutMode = value.mode === "floating" ? "floating" : "tiled";
  const filter = typeof value.filter === "string" && value.filter.length > 0 ? value.filter : "all";
  const rawByLayout = isRecord(value.manualByLayout) ? value.manualByLayout : null;
  const manualByLayout: SpaceManualByLayout = {
    constellations: rawByLayout ? sanitizeWindows(rawByLayout.constellations) : {},
    lanes: rawByLayout ? sanitizeWindows(rawByLayout.lanes) : {},
  };
  let windows = sanitizeWindows(value.windows);
  if (Object.keys(windows).length === 0 && Object.keys(manualByLayout[layout]).length > 0) {
    windows = manualByLayout[layout];
  } else {
    manualByLayout[layout] = windows;
  }
  return {
    version: SPACE_STORAGE_VERSION,
    layout,
    mode,
    camera: camera.camera,
    cameraSet: value.cameraSet === true || (camera.present && value.cameraSet !== false),
    windows,
    manualByLayout,
    awaiting: sanitizeAwaiting(value.awaiting),
    filter,
    ...(typeof value.animation === "boolean" ? { animation: value.animation } : {}),
  };
}

export function convertLegacyRect(value: unknown, groupIndex: number): SpaceRect | null {
  if (!isRecord(value)) return null;
  if (!finite(value.x) || !finite(value.y) || !finite(value.width) || !finite(value.height)) return null;
  const clampPercent = (part: number, low: number, high: number) => Math.min(high, Math.max(low, part));
  const percentWidth = clampPercent(value.width, 1, 100);
  const percentHeight = clampPercent(value.height, 1, 100);
  const percentX = clampPercent(value.x, 0, 100 - percentWidth);
  const percentY = clampPercent(value.y, 0, 100 - percentHeight);
  return {
    x: groupIndex * LEGACY_GROUP_STRIDE + (percentX / 100) * LEGACY_CANVAS_WIDTH,
    y: (percentY / 100) * LEGACY_CANVAS_HEIGHT,
    width: Math.max(MIN_WINDOW_WIDTH, (percentWidth / 100) * LEGACY_CANVAS_WIDTH),
    height: Math.max(MIN_WINDOW_HEIGHT, (percentHeight / 100) * LEGACY_CANVAS_HEIGHT),
  };
}

function legacyGroupIds(workspaceId: string, groups: readonly { id: string }[], storage: SpaceStorage): string[] {
  const ids = groups.map((group) => group.id);
  if (typeof storage.length === "number" && typeof storage.key === "function") {
    const prefix = `${LEGACY_FLOATING_STORAGE_PREFIX}${workspaceId}:`;
    for (let index = 0; index < storage.length; index += 1) {
      try {
        const key = storage.key(index);
        if (!key || !key.startsWith(prefix)) continue;
        const groupId = key.slice(prefix.length);
        if (groupId && !ids.includes(groupId)) ids.push(groupId);
      } catch {
        // A storage that fails to enumerate keys is treated as having no extra groups.
      }
    }
  }
  return ids;
}

export function readLegacySpaceDoc(workspaceId: string, groups: readonly { id: string }[], activeGroupId: string, storage: SpaceStorage = localStorage): SpaceDoc | null {
  const groupIds = legacyGroupIds(workspaceId, groups, storage);
  const windows: Record<string, SpaceWindow> = {};
  let found = false;
  let mode: TerminalLayoutMode = "tiled";
  for (let index = 0; index < groupIds.length; index += 1) {
    const groupId = groupIds[index];
    const raw = parseJson(safeGet(storage, legacyFloatingStorageKey(workspaceId, groupId)));
    if (!isRecord(raw)) continue;
    if (typeof raw.workspaceId === "string" && raw.workspaceId !== `${workspaceId}:${groupId}` && raw.workspaceId !== workspaceId) continue;
    if (!isRecord(raw.positions)) continue;
    let groupHasPosition = false;
    for (const [id, rect] of Object.entries(raw.positions)) {
      if (!id || id.length > 128) continue;
      const converted = convertLegacyRect(rect, index);
      if (!converted) continue;
      windows[id] = { ...converted, manual: true };
      groupHasPosition = true;
      found = true;
    }
    const isActive = activeGroupId ? groupId === activeGroupId : index === 0;
    if (groupHasPosition && isActive && raw.mode === "floating") mode = "floating";
  }
  if (!found) return null;
  const base = defaultSpaceDoc();
  return { ...base, mode, windows, manualByLayout: { constellations: windows, lanes: {} } };
}

export function readSpaceDoc(workspaceId: string, groups: readonly { id: string }[], activeGroupId: string, storage: SpaceStorage = localStorage): SpaceDoc {
  const raw = parseJson(safeGet(storage, spaceStorageKey(workspaceId)));
  const current = sanitizeSpaceDoc(raw);
  if (current) return current;
  try {
    return readLegacySpaceDoc(workspaceId, groups, activeGroupId, storage) ?? defaultSpaceDoc();
  } catch {
    return defaultSpaceDoc();
  }
}

export function writeSpaceDoc(workspaceId: string, doc: SpaceDoc, storage: SpaceStorage = localStorage): boolean {
  try {
    if (!storage.setItem) return false;
    const sanitized = sanitizeSpaceDoc(doc);
    if (!sanitized) return false;
    storage.setItem(spaceStorageKey(workspaceId), JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

/** Keeps saved entries of terminals that have not arrived yet while startup restore runs. */
export function splitSavedWindows(
  saved: Readonly<Record<string, SpaceWindow>>,
  presentIds: readonly string[],
  restoring: boolean,
): { windows: Record<string, SpaceWindow>; awaiting: Record<string, SpaceRect> } {
  const present = new Set(presentIds);
  const windows: Record<string, SpaceWindow> = {};
  const awaiting: Record<string, SpaceRect> = {};
  for (const [id, window] of Object.entries(saved)) {
    if (present.has(id)) windows[id] = window;
    else if (restoring) awaiting[id] = { x: window.x, y: window.y, width: window.width, height: window.height };
  }
  return { windows, awaiting };
}
