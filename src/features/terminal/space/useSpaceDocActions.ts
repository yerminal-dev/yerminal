import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { clampWindowRect, isAtFullZoom } from "./spaceCamera";
import type { SpaceMotion, SpaceQuat, SpaceTileLayout } from "./spaceModel";
import type { SpaceOrbitPlan } from "./spaceOrbit";
import type { SpaceOrbitDrive } from "./spaceOrbitMotion";
import { buildSpacePoseForId, worldDeltaToTileOffset, type SpacePoseSource } from "./spacePoses";
import type { SpaceSnapshot } from "./spaceRuntime";
import type { SpaceTileOffsets } from "./spaceStorage";
import { startReleaseGlide, turnByDrag } from "./spaceTrackball";
import type { SpaceFilter, SpaceLayoutKind, SpacePoint, SpaceRect, TerminalLayoutMode } from "./spaceTypes";
import type { SpaceMoves } from "./spaceMoves";
import type { SpaceCameraControls } from "./useSpaceCamera";

type Args = {
  workspaceId: string;
  groups: readonly { id: string; terminalIds: readonly string[] }[];
  spaceCamera: SpaceCameraControls;
  snapshotRef: MutableRefObject<SpaceSnapshot>;
  setSnapshot: Dispatch<SetStateAction<SpaceSnapshot>>;
  rectsRef: MutableRefObject<Record<string, SpaceRect>>;
  baseRef: MutableRefObject<{ tileLayout: SpaceTileLayout | null; orbitPlan: SpaceOrbitPlan | null }>;
  orientationRef: MutableRefObject<SpaceQuat>;
  driveRef: MutableRefObject<SpaceOrbitDrive>;
  movesRef: MutableRefObject<SpaceMoves>;
  /** Remembers where every card is, so a layout switch can move them from there. */
  captureCards: () => void;
  /** The card and everything started below it. */
  familyOf: (sessionId: string) => readonly string[];
  hoveredRef: MutableRefObject<string | null>;
  effectiveMotionRef: MutableRefObject<SpaceMotion>;
  cameraCheckDoneRef: MutableRefObject<string | null>;
  refreshFrameRef: MutableRefObject<() => void>;
};

export function useSpaceDocActions({
  workspaceId, groups, spaceCamera, snapshotRef, setSnapshot, rectsRef,
  baseRef, orientationRef, driveRef, movesRef, captureCards, familyOf, hoveredRef, effectiveMotionRef,
  cameraCheckDoneRef, refreshFrameRef,
}: Args) {
  const commitOrientation = useCallback((next: SpaceQuat) => {
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const orbit = current.doc.orbit;
      if (orbit.x === next.x && orbit.y === next.y && orbit.z === next.z && orbit.w === next.w) return current;
      return { ...current, doc: { ...current.doc, orbit: next } };
    });
  }, [workspaceId, setSnapshot]);

  const stopTurning = useCallback(() => {
    if (!movesRef.current.coast && !movesRef.current.turnBack) return;
    movesRef.current.coast = null;
    movesRef.current.turnBack = null;
    commitOrientation(orientationRef.current);
  }, [movesRef, orientationRef, commitOrientation]);

  const setMode = useCallback((mode: TerminalLayoutMode) => {
    spaceCamera.cancelFlight();
    spaceCamera.commitCamera();
    if (mode === "floating") cameraCheckDoneRef.current = null;
    stopTurning();
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.mode === mode
      ? current
      : { ...current, doc: { ...current.doc, mode } });
  }, [spaceCamera, workspaceId, setSnapshot, cameraCheckDoneRef, stopTurning]);

  const setLayout = useCallback((layout: SpaceLayoutKind) => {
    spaceCamera.cancelFlight();
    spaceCamera.commitCamera();
    stopTurning();
    if (layout !== snapshotRef.current.doc.layout) captureCards();
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.layout === layout
      ? current
      : { ...current, doc: { ...current.doc, layout } });
  }, [spaceCamera, workspaceId, setSnapshot, snapshotRef, captureCards, stopTurning]);

  const setFilter = useCallback((filter: SpaceFilter) => {
    const next = filter !== "all" && !groups.some((group) => group.id === filter) ? "all" : filter;
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.filter === next
      ? current
      : { ...current, doc: { ...current.doc, filter: next } });
  }, [workspaceId, groups, setSnapshot]);

  const setMotion = useCallback((motion: SpaceMotion) => {
    if (motion === "off") {
      spaceCamera.cancelFlight();
      spaceCamera.commitCamera();
      stopTurning();
    }
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.motion === motion
      ? current
      : { ...current, doc: { ...current.doc, motion } });
    refreshFrameRef.current();
  }, [workspaceId, spaceCamera, stopTurning, refreshFrameRef, setSnapshot]);

  const previewOffset = useCallback((sessionId: string, delta: SpacePoint | null) => {
    const { doc } = snapshotRef.current;
    if (!delta) movesRef.current.offsets = null;
    else if (Number.isFinite(delta.x) && Number.isFinite(delta.y)) {
      const saved = doc.tileOffsets[doc.layout] ?? {};
      const offsets = { ...saved };
      for (const id of familyOf(sessionId)) offsets[id] = { x: (saved[id]?.x ?? 0) + delta.x, y: (saved[id]?.y ?? 0) + delta.y };
      movesRef.current.offsets = offsets;
    }
    refreshFrameRef.current();
  }, [snapshotRef, movesRef, familyOf, refreshFrameRef]);

  const commitOffset = useCallback(() => {
    const offsets = movesRef.current.offsets;
    if (!offsets) return;
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const tileOffsets: SpaceTileOffsets = { ...current.doc.tileOffsets, [current.doc.layout]: offsets };
      return { ...current, doc: { ...current.doc, tileOffsets } };
    });
  }, [workspaceId, movesRef, setSnapshot]);

  const setSessionRect = useCallback((sessionId: string, next: SpaceRect) => {
    const cam = spaceCamera.getCamera();
    if (!isAtFullZoom(cam.z)) return;
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const layout = current.doc.layout;
      const base = baseRef.current;
      const source: SpacePoseSource = {
        layout,
        tiles: base.tileLayout,
        orbitPlan: base.orbitPlan,
        z: cam.z,
        windowSizes: current.doc.windowSizes,
        tileOffsets: current.doc.tileOffsets[layout] ?? {},
        orbit: orientationRef.current,
        phase: driveRef.current.phase,
      };
      const pose = buildSpacePoseForId(source, sessionId, cam.z);
      const oldRect = pose ? { x: pose.x, y: pose.y, width: pose.width, height: pose.height } : rectsRef.current[sessionId];
      if (!oldRect) return current;
      const clamped = clampWindowRect(next);
      const oldCentreX = oldRect.x + oldRect.width / 2;
      const oldCentreY = oldRect.y + oldRect.height / 2;
      const newCentreX = clamped.x + clamped.width / 2;
      const newCentreY = clamped.y + clamped.height / 2;
      const delta = worldDeltaToTileOffset(layout, cam.z, newCentreX - oldCentreX, newCentreY - oldCentreY);
      const offsets = current.doc.tileOffsets[layout] ?? {};
      const oldOffset = offsets[sessionId];
      const nextOffset = { x: (oldOffset?.x ?? 0) + delta.x, y: (oldOffset?.y ?? 0) + delta.y };
      const windowSizes = { ...current.doc.windowSizes, [sessionId]: { width: clamped.width, height: clamped.height } };
      const tileOffsets: SpaceTileOffsets = oldOffset || delta.x !== 0 || delta.y !== 0
        ? { ...current.doc.tileOffsets, [layout]: { ...offsets, [sessionId]: nextOffset } }
        : current.doc.tileOffsets;
      return { ...current, doc: { ...current.doc, windowSizes, tileOffsets } };
    });
  }, [workspaceId, spaceCamera, setSnapshot, baseRef, orientationRef, driveRef, rectsRef]);

  const turnScene = useCallback((dx: number, dy: number) => {
    if (snapshotRef.current.doc.layout !== "orbit") return;
    movesRef.current.coast = null;
    movesRef.current.turnBack = null;
    orientationRef.current = turnByDrag(orientationRef.current, dx, dy);
    refreshFrameRef.current();
  }, [snapshotRef, movesRef, orientationRef, refreshFrameRef]);

  const endTurn = useCallback((vx: number, vy: number) => {
    if (snapshotRef.current.doc.layout !== "orbit") return;
    movesRef.current.coast = effectiveMotionRef.current === "off" ? null : startReleaseGlide(orientationRef.current, vx, vy);
    if (!movesRef.current.coast) commitOrientation(orientationRef.current);
    refreshFrameRef.current();
  }, [snapshotRef, movesRef, effectiveMotionRef, orientationRef, commitOrientation, refreshFrameRef]);

  const setHoveredSession = useCallback((sessionId: string | null) => {
    if (hoveredRef.current === sessionId) return;
    hoveredRef.current = sessionId;
    spaceCamera.requestFrame();
  }, [hoveredRef, spaceCamera]);

  return {
    commitOrientation,
    setMode,
    setLayout,
    setFilter,
    setMotion,
    previewOffset,
    commitOffset,
    stopTurning,
    setSessionRect,
    turnScene,
    endTurn,
    setHoveredSession,
  };
}
