import { useSyncExternalStore } from "react";

export type SpaceLook = {
  workspaceId: string;
  selectedId: string | null;
  selectedNearOnScreen: boolean;
  onScreenNearIds: readonly string[];
};

const EMPTY: SpaceLook = { workspaceId: "", selectedId: null, selectedNearOnScreen: false, onScreenNearIds: [] };
let look: SpaceLook = EMPTY;
let active = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function setSpaceLook(next: SpaceLook | null): void {
  if (next === null) {
    active = false;
    if (look !== EMPTY) {
      look = EMPTY;
      notify();
    }
    return;
  }
  active = true;
  if (look.workspaceId === next.workspaceId && look.selectedId === next.selectedId
    && look.selectedNearOnScreen === next.selectedNearOnScreen
    && look.onScreenNearIds.join("\u0000") === next.onScreenNearIds.join("\u0000")) return;
  look = next;
  notify();
}

export function clearSpaceLook(workspaceId?: string): void {
  if (!active) return;
  if (workspaceId && look.workspaceId !== workspaceId) return;
  active = false;
  look = EMPTY;
  notify();
}

export function getSpaceLook(): SpaceLook {
  return active ? look : EMPTY;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSpaceLook(): SpaceLook {
  return useSyncExternalStore(subscribe, getSpaceLook, getSpaceLook);
}
