import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { clampWindowRect, isAtFullZoom } from "./spaceCamera";
import type { SpaceMotion, SpaceQuat, SpaceTileLayout } from "./spaceModel";
import type { SpaceOrbitPhase, SpaceOrbitPlan } from "./spaceOrbit";
import { buildSpacePoseForId, worldDeltaToTileOffset, type SpacePoseSource } from "./spacePoses";
import type { SpaceSnapshot } from "./spaceRuntime";
import type { SpaceTileOffsets } from "./spaceStorage";
import { startReleaseGlide, turnByDrag, type SpaceTrackballGlide } from "./spaceTrackball";
import type { SpaceFilter, SpaceLayoutKind, SpacePoint, SpaceRect, SpaceSize, TerminalLayoutMode } from "./spaceTypes";
import type { SpaceCameraControls } from "./useSpaceCamera";

type Args = {
  workspaceId: string;
  groups: readonly { id: string; terminalIds: readonly string[] }[];
  spaceCamera: SpaceCameraControls;
  snapshotRef: MutableRefObject<SpaceSnapshot>;
  setSnapshot: Dispatch<SetStateAction<SpaceSnapshot>>;
  viewportStateRef: MutableRefObject<SpaceSize>;
  rectsRef: MutableRefObject<Record<string, SpaceRect>>;
  baseRef: MutableRefObject<{ tileLayout: SpaceTileLayout | null; orbitPlan: SpaceOrbitPlan | null }>;
  orientationRef: MutableRefObject<SpaceQuat>;
  phaseRef: MutableRefObject<SpaceOrbitPhase>;
  glideRef: MutableRefObject<SpaceTrackballGlide | null>;
  hoveredRef: MutableRefObject<string | null>;
  effectiveMotion: SpaceMotion;
  effectiveMotionRef: MutableRefObject<SpaceMotion>;
  cameraCheckDoneRef: MutableRefObject<string | null>;
  refreshFrameRef: MutableRefObject<() => void>;
};

export function useSpaceDocActions({
  workspaceId, groups, spaceCamera, snapshotRef, setSnapshot, viewportStateRef, rectsRef,
  baseRef, orientationRef, phaseRef, glideRef, hoveredRef, effectiveMotion, effectiveMotionRef,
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

  const setMode = useCallback((mode: TerminalLayoutMode) => {
    spaceCamera.cancelFlight();
    spaceCamera.commitCamera();
    if (mode === "floating") cameraCheckDoneRef.current = null;
    if (glideRef.current) {
      glideRef.current = null;
      commitOrientation(orientationRef.current);
    }
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.mode === mode
      ? current
      : { ...current, doc: { ...current.doc, mode } });
  }, [spaceCamera, workspaceId, setSnapshot, cameraCheckDoneRef, glideRef, orientationRef, commitOrientation]);

  const setLayout = useCallback((layout: SpaceLayoutKind) => {
    spaceCamera.cancelFlight();
    spaceCamera.commitCamera();
    if (glideRef.current) {
      glideRef.current = null;
      commitOrientation(orientationRef.current);
    }
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.layout === layout
      ? current
      : { ...current, doc: { ...current.doc, layout } });
  }, [spaceCamera, workspaceId, setSnapshot, glideRef, orientationRef, commitOrientation]);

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
      if (glideRef.current) {
        glideRef.current = null;
        commitOrientation(orientationRef.current);
      }
    }
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.motion === motion
      ? current
      : { ...current, doc: { ...current.doc, motion } });
    refreshFrameRef.current();
  }, [workspaceId, spaceCamera, commitOrientation, orientationRef, glideRef, refreshFrameRef, setSnapshot]);

  const toggleAnimation = useCallback(() => {
    setMotion(effectiveMotion === "off" ? "lively" : "off");
  }, [effectiveMotion, setMotion]);

  const getTileOffset = useCallback((sessionId: string): SpacePoint => {
    const currentDoc = snapshotRef.current.doc;
    return currentDoc.tileOffsets[currentDoc.layout]?.[sessionId] ?? { x: 0, y: 0 };
  }, [snapshotRef]);

  const setTileOffset = useCallback((sessionId: string, next: SpacePoint) => {
    if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) return;
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const layout = current.doc.layout;
      const offsets = current.doc.tileOffsets[layout] ?? {};
      const previous = offsets[sessionId];
      if (previous && previous.x === next.x && previous.y === next.y) return current;
      const tileOffsets: SpaceTileOffsets = {
        ...current.doc.tileOffsets,
        [layout]: { ...offsets, [sessionId]: { x: next.x, y: next.y } },
      };
      return { ...current, doc: { ...current.doc, tileOffsets } };
    });
  }, [workspaceId, setSnapshot]);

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
        phase: phaseRef.current,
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
  }, [workspaceId, spaceCamera, setSnapshot, baseRef, orientationRef, phaseRef, rectsRef]);

  const turnScene = useCallback((dx: number, dy: number) => {
    if (snapshotRef.current.doc.layout !== "orbit") return;
    orientationRef.current = turnByDrag(orientationRef.current, dx, dy, viewportStateRef.current);
    glideRef.current = null;
    refreshFrameRef.current();
  }, [snapshotRef, viewportStateRef, orientationRef, glideRef, refreshFrameRef]);

  const endTurn = useCallback((dx: number, dy: number, dt: number) => {
    if (snapshotRef.current.doc.layout !== "orbit") return;
    if (effectiveMotionRef.current !== "off") {
      const glide = startReleaseGlide(orientationRef.current, dx, dy, dt, viewportStateRef.current);
      if (glide) {
        glideRef.current = glide;
        spaceCamera.requestFrame();
        return;
      }
    }
    glideRef.current = null;
    commitOrientation(orientationRef.current);
    refreshFrameRef.current();
  }, [snapshotRef, effectiveMotionRef, spaceCamera, orientationRef, glideRef, commitOrientation, refreshFrameRef, viewportStateRef]);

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
    toggleAnimation,
    getTileOffset,
    setTileOffset,
    setSessionRect,
    turnScene,
    endTurn,
    setHoveredSession,
  };
}
