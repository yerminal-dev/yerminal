import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { TerminalSession } from "../terminalTypes";
import type { SpaceSnapshot } from "./spaceRuntime";
import type { SpaceManualByLayout, SpaceTileOffsets, SpaceWindowSizes } from "./spaceStorage";

type SpaceWindowSyncArgs = {
  workspaceId: string;
  groups: readonly { id: string; terminalIds: readonly string[] }[];
  terminals: readonly TerminalSession[];
  restoring: boolean;
  sessionIdsKey: string;
  groupKey: string;
  seenIdsRef: MutableRefObject<Set<string>>;
  setSnapshot: Dispatch<SetStateAction<SpaceSnapshot>>;
};

function cloneTileOffsets(source: SpaceTileOffsets): SpaceTileOffsets {
  return {
    constellations: { ...source.constellations },
    lanes: { ...source.lanes },
    orbit: { ...source.orbit },
  };
}

export function useSpaceWindowSync({
  workspaceId,
  groups,
  terminals,
  restoring,
  sessionIdsKey,
  groupKey,
  seenIdsRef,
  setSnapshot,
}: SpaceWindowSyncArgs): void {
  useEffect(() => {
    const present = new Set(terminals.map((terminal) => terminal.id));
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const layout = current.doc.layout;
      let windows = { ...current.doc.windows };
      const awaiting = { ...current.doc.awaiting };
      let manualByLayout: SpaceManualByLayout = {
        constellations: { ...current.doc.manualByLayout.constellations },
        lanes: { ...current.doc.manualByLayout.lanes },
        orbit: { ...current.doc.manualByLayout.orbit },
      };
      let windowSizes: SpaceWindowSizes = { ...current.doc.windowSizes };
      let tileOffsets: SpaceTileOffsets = cloneTileOffsets(current.doc.tileOffsets);
      let changed = false;
      const removeEverywhere = (id: string) => {
        delete windows[id];
        manualByLayout = {
          constellations: { ...manualByLayout.constellations },
          lanes: { ...manualByLayout.lanes },
          orbit: { ...manualByLayout.orbit },
        };
        delete manualByLayout.constellations[id];
        delete manualByLayout.lanes[id];
        delete manualByLayout.orbit[id];
        if (windowSizes[id]) {
          windowSizes = { ...windowSizes };
          delete windowSizes[id];
        }
        tileOffsets = cloneTileOffsets(tileOffsets);
        delete tileOffsets.constellations[id];
        delete tileOffsets.lanes[id];
        delete tileOffsets.orbit[id];
      };
      const promoteAwaiting = (id: string) => {
        if (!awaiting[id]) return;
        const saved = awaiting[id];
        if (!windowSizes[id]) windowSizes[id] = { width: saved.width, height: saved.height };
        const window = { ...saved, manual: true };
        windows[id] = window;
        manualByLayout[layout] = { ...manualByLayout[layout], [id]: window };
        delete awaiting[id];
        changed = true;
      };
      for (const id of present) {
        if (seenIdsRef.current.has(id)) continue;
        seenIdsRef.current.add(id);
        promoteAwaiting(id);
      }
      for (const id of Object.keys(windows)) {
        if (present.has(id)) continue;
        if (seenIdsRef.current.has(id) || !restoring) {
          removeEverywhere(id);
          changed = true;
        } else {
          awaiting[id] = { x: windows[id].x, y: windows[id].y, width: windows[id].width, height: windows[id].height };
          windows = { ...windows };
          delete windows[id];
          manualByLayout = { ...manualByLayout, [layout]: { ...manualByLayout[layout] } };
          delete manualByLayout[layout][id];
          changed = true;
        }
      }
      for (const id of new Set([
        ...Object.keys(manualByLayout.constellations),
        ...Object.keys(manualByLayout.lanes),
        ...Object.keys(manualByLayout.orbit),
      ])) {
        if (present.has(id) || windows[id]) continue;
        if ((seenIdsRef.current.has(id) || !restoring)
          && (manualByLayout.constellations[id] || manualByLayout.lanes[id] || manualByLayout.orbit[id])) {
          removeEverywhere(id);
          changed = true;
        }
      }
      for (const id of Object.keys(windowSizes)) {
        if (present.has(id) || awaiting[id]) continue;
        if (seenIdsRef.current.has(id) || !restoring) {
          windowSizes = { ...windowSizes };
          delete windowSizes[id];
          changed = true;
        }
      }
      for (const id of new Set([
        ...Object.keys(tileOffsets.constellations),
        ...Object.keys(tileOffsets.lanes),
        ...Object.keys(tileOffsets.orbit),
      ])) {
        if (present.has(id)) continue;
        if (seenIdsRef.current.has(id) || !restoring) {
          tileOffsets = cloneTileOffsets(tileOffsets);
          delete tileOffsets.constellations[id];
          delete tileOffsets.lanes[id];
          delete tileOffsets.orbit[id];
          changed = true;
        }
      }
      for (const id of Object.keys(awaiting)) {
        if (present.has(id)) {
          promoteAwaiting(id);
        } else if (!restoring) {
          delete awaiting[id];
          removeEverywhere(id);
          changed = true;
        }
      }
      if (!changed) return current;
      manualByLayout = { ...manualByLayout, [layout]: windows };
      return { ...current, doc: { ...current.doc, windows, manualByLayout, awaiting, windowSizes, tileOffsets } };
    });
  }, [sessionIdsKey, restoring, workspaceId]);

  const previousGroupsRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const nextGroups = new Map<string, string>();
    for (const group of groups) for (const id of group.terminalIds) nextGroups.set(id, group.id);
    const moved: string[] = [];
    for (const terminal of terminals) {
      const before = previousGroupsRef.current.get(terminal.id);
      const after = nextGroups.get(terminal.id);
      if (before && after && before !== after) moved.push(terminal.id);
    }
    previousGroupsRef.current = nextGroups;
    if (moved.length > 0) {
      setSnapshot((current) => {
        if (current.workspaceId !== workspaceId) return current;
        const windows = { ...current.doc.windows };
        const manualByLayout: SpaceManualByLayout = {
          constellations: { ...current.doc.manualByLayout.constellations },
          lanes: { ...current.doc.manualByLayout.lanes },
          orbit: { ...current.doc.manualByLayout.orbit },
        };
        const tileOffsets = cloneTileOffsets(current.doc.tileOffsets);
        let changed = false;
        for (const id of moved) {
          if (windows[id]) { delete windows[id]; changed = true; }
          for (const layout of ["constellations", "lanes", "orbit"] as const) {
            if (manualByLayout[layout][id]) { delete manualByLayout[layout][id]; changed = true; }
            if (tileOffsets[layout][id]) { delete tileOffsets[layout][id]; changed = true; }
          }
        }
        if (!changed) return current;
        manualByLayout[current.doc.layout] = windows;
        return { ...current, doc: { ...current.doc, windows, manualByLayout, tileOffsets } };
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupKey, sessionIdsKey, workspaceId]);
}
