import { useCallback, type MutableRefObject } from "react";
import { boundsOfRects, cameraForRectAtFullZoom, centerOnPoint, fitRectInViewport, zoomAtScreen } from "./spaceCamera";
import { fitPadding, type SpaceViewportBox } from "./spaceInteraction";
import type { SpaceQuat } from "./spaceModel";
import { buildSpacePoseForId, buildSpacePoses, fitCameraForSource, fitGroupCamera, type SpacePoseSource } from "./spacePoses";
import { FLIGHT_MS, ZOOM_STEP_MS, type SpaceSnapshot } from "./spaceRuntime";
import type { SpaceTrackballGlide } from "./spaceTrackball";
import { openingOrientation } from "./spaceTrackball";
import type { SpaceFilter, SpacePoint, SpaceSize } from "./spaceTypes";
import type { SpaceCameraControls } from "./useSpaceCamera";

type Args = {
  spaceCamera: SpaceCameraControls;
  snapshotRef: MutableRefObject<SpaceSnapshot>;
  viewportStateRef: MutableRefObject<SpaceSize>;
  viewportBox: () => SpaceViewportBox;
  poseSource: (z: number) => SpacePoseSource;
  effectiveFilter: SpaceFilter;
  selectedId: string | null;
  activeGroupId: string;
  groupOfRef: MutableRefObject<Record<string, string>>;
  waitingRef: MutableRefObject<string[]>;
  waitCycleRef: MutableRefObject<number>;
  setFilter: (filter: SpaceFilter) => void;
  selectTerminal: (sessionId: string | null, focusTerminal?: boolean) => void;
  commitOrientation: (next: SpaceQuat) => void;
  orientationRef: MutableRefObject<SpaceQuat>;
  glideRef: MutableRefObject<SpaceTrackballGlide | null>;
  refreshFrameRef: MutableRefObject<() => void>;
};

function poseRect(pose: { x: number; y: number; width: number; height: number }) {
  return { x: pose.x, y: pose.y, width: pose.width, height: pose.height };
}

export function useSpaceNavigation({
  spaceCamera, snapshotRef, viewportStateRef, viewportBox, poseSource, effectiveFilter, selectedId,
  activeGroupId, groupOfRef, waitingRef, waitCycleRef, setFilter, selectTerminal, commitOrientation,
  orientationRef, glideRef, refreshFrameRef,
}: Args) {
  const fitAll = useCallback(() => {
    const view = viewportStateRef.current;
    spaceCamera.animateTo(fitCameraForSource(poseSource(spaceCamera.getCamera().z), view, orientationRef.current), FLIGHT_MS);
  }, [orientationRef, poseSource, spaceCamera, viewportStateRef]);

  const fitGroup = useCallback((groupId?: string) => {
    const target = groupId ?? (effectiveFilter !== "all" ? effectiveFilter : (selectedId ? groupOfRef.current[selectedId] : undefined) ?? activeGroupId);
    if (!target) { fitAll(); return; }
    const view = viewportStateRef.current;
    const source = poseSource(spaceCamera.getCamera().z);
    const groupCamera = fitGroupCamera(source, target, view);
    if (groupCamera) { spaceCamera.animateTo(groupCamera, FLIGHT_MS); return; }
    const result = buildSpacePoses(source);
    const memberRects = Object.entries(result.poses)
      .filter(([id]) => result.groupOf[id] === target)
      .map(([, pose]) => poseRect(pose));
    if (memberRects.length === 0) { fitAll(); return; }
    spaceCamera.animateTo(fitRectInViewport(boundsOfRects(memberRects), view, fitPadding(view.width, view.height), 1), FLIGHT_MS);
  }, [activeGroupId, effectiveFilter, fitAll, groupOfRef, poseSource, selectedId, spaceCamera, viewportStateRef]);

  const flyToTerminal = useCallback((sessionId: string) => {
    const pose = buildSpacePoseForId(poseSource(1), sessionId, 1);
    if (!pose) return;
    if (effectiveFilter !== "all" && groupOfRef.current[sessionId] !== effectiveFilter) setFilter("all");
    selectTerminal(sessionId);
    spaceCamera.animateTo(cameraForRectAtFullZoom(poseRect(pose), viewportStateRef.current), FLIGHT_MS);
  }, [effectiveFilter, groupOfRef, poseSource, selectTerminal, setFilter, spaceCamera, viewportStateRef]);

  const resetView = useCallback(() => {
    spaceCamera.cancelFlight();
    glideRef.current = null;
    if (snapshotRef.current.doc.layout === "orbit") {
      const opening = openingOrientation();
      orientationRef.current = opening;
      commitOrientation(opening);
      const source = poseSource(spaceCamera.getCamera().z);
      const view = viewportStateRef.current;
      spaceCamera.animateTo(fitCameraForSource(source, view, opening), FLIGHT_MS);
      refreshFrameRef.current();
      return;
    }
    fitAll();
  }, [commitOrientation, fitAll, glideRef, orientationRef, poseSource, refreshFrameRef, snapshotRef, spaceCamera, viewportStateRef]);

  const zoom100 = useCallback(() => {
    const pose = selectedId ? buildSpacePoseForId(poseSource(1), selectedId, 1) : null;
    if (pose) {
      spaceCamera.animateTo(cameraForRectAtFullZoom(poseRect(pose), viewportStateRef.current), FLIGHT_MS);
      return;
    }
    const live = spaceCamera.getCamera();
    const view = viewportStateRef.current;
    const point: SpacePoint = { x: live.x + view.width / (2 * live.z), y: live.y + view.height / (2 * live.z) };
    spaceCamera.animateTo(centerOnPoint(point, view, 1), FLIGHT_MS);
  }, [poseSource, selectedId, spaceCamera, viewportStateRef]);

  const zoomBy = useCallback((factor: number) => {
    const view = viewportStateRef.current;
    const live = spaceCamera.getCamera();
    spaceCamera.animateTo(zoomAtScreen(live, { x: view.width / 2, y: view.height / 2 }, live.z * factor), ZOOM_STEP_MS);
  }, [spaceCamera, viewportStateRef]);

  const nextWaiting = useCallback(() => {
    const list = waitingRef.current;
    if (list.length === 0) return;
    const id = list[waitCycleRef.current % list.length];
    waitCycleRef.current += 1;
    if (effectiveFilter !== "all" && groupOfRef.current[id] !== effectiveFilter) setFilter("all");
    selectTerminal(id);
    const pose = buildSpacePoseForId(poseSource(1), id, 1);
    if (pose) spaceCamera.animateTo(cameraForRectAtFullZoom(poseRect(pose), viewportStateRef.current), FLIGHT_MS);
  }, [effectiveFilter, groupOfRef, poseSource, selectTerminal, setFilter, spaceCamera, viewportStateRef, waitCycleRef, waitingRef]);

  const zoomAtPointer = useCallback((clientX: number, clientY: number, deltaY: number, deltaMode: number) => {
    spaceCamera.zoomAtPointer(clientX, clientY, deltaY, deltaMode, viewportBox());
  }, [spaceCamera, viewportBox]);

  const centerOn = useCallback((worldPoint: SpacePoint, animate: boolean) => {
    const target = centerOnPoint(worldPoint, viewportStateRef.current, spaceCamera.getCamera().z);
    if (animate) spaceCamera.animateTo(target, ZOOM_STEP_MS);
    else spaceCamera.setLiveCamera(target, { commitLater: 120 });
  }, [spaceCamera, viewportStateRef]);

  return { fitAll, fitGroup, flyToTerminal, resetView, zoom100, zoomBy, nextWaiting, zoomAtPointer, centerOn };
}
