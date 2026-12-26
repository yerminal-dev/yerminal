import { useEffect, useState } from "react";
import { defaultSpaceDoc, readSpaceDoc, splitSavedWindows, type SpaceDoc, type SpaceManualByLayout, type SpaceWindow } from "./spaceStorage";
import type { SpaceCamera } from "./spaceTypes";

export const FLIGHT_MS = 460;
export const ZOOM_STEP_MS = 180;
export const SAVE_DEBOUNCE_MS = 120;

export type SpaceSnapshot = { workspaceId: string; doc: SpaceDoc };

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

function withActiveManual(doc: SpaceDoc, windows: Record<string, SpaceWindow>): SpaceManualByLayout {
  return { ...doc.manualByLayout, [doc.layout]: windows };
}

export function initSpaceSnapshot(
  workspaceId: string,
  terminalIds: readonly string[],
  restoring: boolean,
  groups: readonly { id: string; terminalIds: readonly string[] }[],
  activeGroupId: string,
): SpaceSnapshot {
  const doc = readSpaceDoc(workspaceId, groups, activeGroupId);
  const saved: Record<string, SpaceWindow> = {};
  for (const [id, rect] of Object.entries(doc.awaiting)) saved[id] = { ...rect, manual: true };
  for (const [id, window] of Object.entries(doc.windows)) saved[id] = window;
  const split = splitSavedWindows(saved, terminalIds, restoring);
  return {
    workspaceId,
    doc: {
      ...doc,
      windows: split.windows,
      manualByLayout: withActiveManual(doc, split.windows),
      awaiting: split.awaiting,
    },
  };
}

export function sameCamera(first: SpaceCamera, second: SpaceCamera): boolean {
  return first.x === second.x && first.y === second.y && first.z === second.z;
}

export function emptySnapshot(workspaceId: string): SpaceSnapshot {
  return { workspaceId, doc: defaultSpaceDoc() };
}
