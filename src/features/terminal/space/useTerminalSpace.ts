import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageVisible } from "../../../shell/usePageVisible";
import { useTerminalAttentionIds } from "../terminalAttentionStore";
import { isAtFullZoom, makeSpaceZoomAnchor, rectIntersectsViewport, screenToWorld, type SpaceAnchorResolver } from "./spaceCamera";
import type { TerminalSpaceController, UseTerminalSpaceArgs } from "./spaceController";
import { buildSpaceLinks, waitingTerminals } from "./spaceLinks";
import type { SpaceMotion, SpacePose, SpaceQuat } from "./spaceModel";
import { computeOrbitPlan, type SpaceOrbitPhase } from "./spaceOrbit";
import { buildSpaceGroupInfo, buildSpacePoseForId, buildSpacePoses, fitCameraForSource, makeSpaceTileLayout, rectsFromPoses, spaceTileInput, type SpacePoseSource } from "./spacePoses";
import { FLIGHT_MS, initSpaceSnapshot, sameCamera, SAVE_DEBOUNCE_MS, useReducedMotion, type SpaceSnapshot } from "./spaceRuntime";
import { writeSpaceDoc } from "./spaceStorage";
import type { SpaceTrackballGlide } from "./spaceTrackball";
import type { SpaceCamera, SpaceDetail, SpaceRect, SpaceSize } from "./spaceTypes";
import { useSpaceCamera } from "./useSpaceCamera";
import { useSpaceControllerFrame } from "./useSpaceControllerFrame";
import { useSpaceDetailState } from "./useSpaceDetailState";
import { useSpaceDocActions } from "./useSpaceDocActions";
import { useSpaceInteractions } from "./useSpaceInteractions";
import { useSpaceNavigation } from "./useSpaceNavigation";
import { useSpaceWindowSync } from "./useSpaceWindowSync";

export function useTerminalSpace(args: UseTerminalSpaceArgs): TerminalSpaceController {
  const { workspaceId, groups, terminals, activeGroupId, activeTerminalId, restoring, onDockToTiledLayout, onFocus } = args;
  const [snapshot, setSnapshot] = useState<SpaceSnapshot>(() => initSpaceSnapshot(workspaceId, terminals.map((terminal) => terminal.id), restoring, groups, activeGroupId));
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const sessionIds = useMemo(() => terminals.map((terminal) => terminal.id), [terminals]);
  const sessionIdsKey = sessionIds.join("\u0000");
  const groupKey = groups.map((group) => `${group.id}:${group.terminalIds.join(",")}`).join("|");
  const parentKey = terminals.map((terminal) => `${terminal.id}:${terminal.parentId ?? ""}`).join("|");
  const seenIdsRef = useRef<Set<string>>(new Set(sessionIds));
  const reducedMotion = useReducedMotion();
  const pageVisible = usePageVisible();
  const attentionIds = useTerminalAttentionIds();
  const [selectedId, setSelectedId] = useState<string | null>(() => activeTerminalId && sessionIds.includes(activeTerminalId) ? activeTerminalId : null);
  const [viewport, setViewport] = useState<SpaceSize>(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1200,
    height: typeof window !== "undefined" ? window.innerHeight : 800,
  }));
  const [viewportVisible, setViewportVisible] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const viewportStateRef = useRef(viewport);
  viewportStateRef.current = viewport;
  const detailTickRef = useRef<(() => void) | null>(null);
  const refreshDetailRef = useRef<() => void>(() => {});
  const refreshFrameRef = useRef<() => void>(() => {});
  const cameraCheckDoneRef = useRef<string | null>(null);
  const previousLayoutRef = useRef<string | null>(null);

  const ready = snapshot.workspaceId === workspaceId;
  const doc = snapshot.doc;
  const camera = doc.camera;
  const effectiveMotion: SpaceMotion = reducedMotion || doc.motion === "off" ? "off" : doc.motion;
  const effectiveMotionRef = useRef(effectiveMotion);
  effectiveMotionRef.current = effectiveMotion;
  const animationOn = effectiveMotion !== "off";
  const rectsRef = useRef<Record<string, SpaceRect>>({});
  const groupOfRef = useRef<Record<string, string>>({});
  const waitingRef = useRef<string[]>([]);
  const waitCycleRef = useRef(0);
  const flyToTerminalRef = useRef<(sessionId: string) => void>(() => {});
  const orientationRef = useRef<SpaceQuat>({ ...doc.orbit });
  const phaseRef = useRef<SpaceOrbitPhase>({ shared: 0, group: 0 });
  const glideRef = useRef<SpaceTrackballGlide | null>(null);
  const hoveredRef = useRef<string | null>(null);

  const viewportBox = useCallback(() => {
    const element = viewportRef.current;
    const rect = element?.getBoundingClientRect();
    const width = rect && rect.width > 0 ? rect.width : viewportStateRef.current.width;
    const height = rect && rect.height > 0 ? rect.height : viewportStateRef.current.height;
    return { left: rect && rect.width > 0 ? rect.left : 0, top: rect && rect.height > 0 ? rect.top : 0, width, height };
  }, []);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const measuredWidth = element.clientWidth || rect.width;
      const measuredHeight = element.clientHeight || rect.height;
      setViewportVisible(measuredWidth > 0 && measuredHeight > 0);
      const width = measuredWidth > 0 ? measuredWidth : Math.max(1, window.innerWidth || 1200);
      const height = measuredHeight > 0 ? measuredHeight : Math.max(1, window.innerHeight || 800);
      setViewport((current) => current.width === width && current.height === height ? current : { width, height });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [workspaceId]);

  const tileInput = useMemo(() => spaceTileInput(groups, terminals), [groupKey, sessionIdsKey, parentKey]);
  const tileLayout = useMemo(() => (doc.layout === "orbit" ? null : makeSpaceTileLayout(tileInput, doc.layout)), [tileInput, doc.layout]);
  const orbitPlan = useMemo(() => (doc.layout === "orbit" ? computeOrbitPlan(tileInput) : null), [tileInput, doc.layout]);
  const baseRef = useRef({ tileLayout, orbitPlan });
  baseRef.current = { tileLayout, orbitPlan };

  const poseSource = useCallback((z: number): SpacePoseSource => {
    const currentDoc = snapshotRef.current.doc;
    const base = baseRef.current;
    return {
      layout: currentDoc.layout,
      tiles: base.tileLayout,
      orbitPlan: base.orbitPlan,
      z,
      windowSizes: currentDoc.windowSizes,
      tileOffsets: currentDoc.tileOffsets[currentDoc.layout] ?? {},
      orbit: orientationRef.current,
      phase: phaseRef.current,
    };
  }, []);

  const resolveAnchor = useCallback<SpaceAnchorResolver>((screen, cam) => {
    const world = screenToWorld(cam, screen);
    const result = buildSpacePoses(poseSource(cam.z));
    let hitId: string | null = null;
    let bestOrder = Number.NEGATIVE_INFINITY;
    let hitPose: SpacePose | null = null;
    for (const [id, pose] of Object.entries(result.poses)) {
      if (world.x < pose.x || world.x > pose.x + pose.width || world.y < pose.y || world.y > pose.y + pose.height) continue;
      if (pose.order >= bestOrder) {
        bestOrder = pose.order;
        hitId = id;
        hitPose = pose;
      }
    }
    if (!hitId || !hitPose) return null;
    const anchorId = hitId;
    const rect: SpaceRect = { x: hitPose.x, y: hitPose.y, width: hitPose.width, height: hitPose.height };
    return makeSpaceZoomAnchor(rect, world, (targetZ) => {
      const pose = buildSpacePoseForId(poseSource(targetZ), anchorId, targetZ);
      return pose ? { x: pose.x, y: pose.y, width: pose.width, height: pose.height } : null;
    });
  }, [poseSource]);

  const applyCameraCommit = useCallback((next: SpaceCamera) => {
    refreshDetailRef.current();
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId || (current.doc.camera.x === next.x && current.doc.camera.y === next.y && current.doc.camera.z === next.z)) return current;
      return { ...current, doc: { ...current.doc, camera: next, cameraSet: true } };
    });
  }, [workspaceId]);

  const spaceCamera = useSpaceCamera({
    mode: doc.mode,
    camera,
    onCameraCommit: applyCameraCommit,
    motion: effectiveMotion,
    resolveAnchor,
    viewportVisible,
    pageVisible,
    onTickRef: detailTickRef,
  });

  const renderPoseResult = buildSpacePoses(poseSource(spaceCamera.getCamera().z));
  const rects = rectsFromPoses(renderPoseResult.poses);
  rectsRef.current = rects;
  groupOfRef.current = renderPoseResult.groupOf;
  const effectiveFilter = doc.filter === "all" || groups.some((group) => group.id === doc.filter) ? doc.filter : "all";
  const isFiltered = useCallback((sessionId: string) => effectiveFilter !== "all" && renderPoseResult.groupOf[sessionId] !== effectiveFilter, [effectiveFilter, renderPoseResult]);
  const detailWindows = useMemo(() => Object.entries(rects)
    .filter(([id]) => !isFiltered(id))
    .map(([id, rect]) => ({ id, rect })), [rects, isFiltered]);
  const detailState = useSpaceDetailState(detailWindows, viewport, spaceCamera.getCamera);
  refreshDetailRef.current = detailState.refresh;

  const [fullZoom, setFullZoom] = useState(() => isAtFullZoom(camera.z));
  const fullZoomRef = useRef(fullZoom);
  const updateFullZoom = useCallback(() => {
    const next = isAtFullZoom(spaceCamera.getCamera().z);
    if (next === fullZoomRef.current) return;
    fullZoomRef.current = next;
    setFullZoom(next);
  }, [spaceCamera]);
  fullZoomRef.current = fullZoom;
  detailTickRef.current = () => { detailState.tick(); updateFullZoom(); };
  const detail = detailState.detail;
  const links = useMemo(() => buildSpaceLinks(terminals), [terminals]);
  const waitingIds = useMemo(() => waitingTerminals(terminals, attentionIds).map((terminal) => terminal.id), [terminals, attentionIds]);
  waitingRef.current = waitingIds;
  const grouping = useMemo(
    () => buildSpaceGroupInfo(groups, sessionIds, renderPoseResult.groupOf, renderPoseResult.poses),
    [groups, sessionIds, parentKey, sessionIdsKey, renderPoseResult],
  );

  const selectTerminal = useCallback((sessionId: string | null, focusTerminal = true) => {
    setSelectedId(sessionId);
    if (sessionId && focusTerminal) onFocus?.(sessionId);
  }, [onFocus]);

  const actions = useSpaceDocActions({
    workspaceId, groups, spaceCamera, snapshotRef, setSnapshot, viewportStateRef, rectsRef,
    baseRef, orientationRef, phaseRef, glideRef, hoveredRef, effectiveMotion, effectiveMotionRef,
    cameraCheckDoneRef, refreshFrameRef,
  });
  const interactions = useSpaceInteractions({
    mode: doc.mode,
    layout: doc.layout,
    camera: spaceCamera,
    rectsRef,
    getViewportBox: viewportBox,
    getTileOffset: actions.getTileOffset,
    setTileOffset: actions.setTileOffset,
    setSessionRect: actions.setSessionRect,
    selectTerminal,
    setMode: actions.setMode,
    turnScene: actions.turnScene,
    endTurn: actions.endTurn,
    onDockToTiledLayout,
    onWindowClick: (sessionId) => flyToTerminalRef.current(sessionId),
  });
  const interactionsRef = useRef(interactions);
  interactionsRef.current = interactions;

  const navigation = useSpaceNavigation({
    spaceCamera, snapshotRef, viewportStateRef, viewportBox, poseSource, effectiveFilter, selectedId,
    activeGroupId, groupOfRef, waitingRef, waitCycleRef, setFilter: actions.setFilter, selectTerminal,
    commitOrientation: actions.commitOrientation, orientationRef, glideRef, refreshFrameRef,
  });
  flyToTerminalRef.current = navigation.flyToTerminal;

  const revision = [
    workspaceId, doc.layout, doc.filter, effectiveMotion, sessionIdsKey, groupKey, parentKey,
    JSON.stringify(doc.windowSizes), JSON.stringify(doc.tileOffsets), JSON.stringify(doc.orbit),
    viewport.width, viewport.height, interactions.panning, interactions.draggingSessionId, interactions.resizingSessionId,
  ].join("|");
  const { frame, refresh, liveIds } = useSpaceControllerFrame({
    spaceCamera, poseSource, snapshotRef, viewportStateRef, groups, effectiveMotionRef, interactionsRef,
    orientationRef, phaseRef, glideRef, hoveredRef, commitOrientation: actions.commitOrientation,
    rectsRef, groupOfRef, revision,
  });
  refreshFrameRef.current = refresh;

  useEffect(() => {
    if (effectiveMotion !== "off" || !glideRef.current) return;
    glideRef.current = null;
    actions.commitOrientation(orientationRef.current);
  }, [effectiveMotion, actions.commitOrientation]);

  const liveSet = useMemo(() => new Set(liveIds), [liveIds]);
  const detailFor = useCallback((sessionId: string): SpaceDetail => {
    if (isFiltered(sessionId)) return "far";
    if (liveSet.has(sessionId)) return "near";
    const level = detail.levels[sessionId] ?? "far";
    return level === "near" ? "mid" : level;
  }, [detail, isFiltered, liveSet]);
  const interactiveFor = useCallback((sessionId: string) => fullZoom && detailFor(sessionId) === "near", [detailFor, fullZoom]);

  useEffect(() => {
    if (Math.abs(camera.z - 1) <= 1e-6 === fullZoomRef.current) return;
    fullZoomRef.current = Math.abs(camera.z - 1) <= 1e-6;
    setFullZoom(fullZoomRef.current);
  }, [camera.z]);

  useEffect(() => {
    const previous = snapshotRef.current;
    if (previous.workspaceId === workspaceId) return;
    const liveCamera = spaceCamera.getCamera();
    writeSpaceDoc(previous.workspaceId, {
      ...previous.doc,
      camera: liveCamera,
      cameraSet: previous.doc.cameraSet || !sameCamera(previous.doc.camera, liveCamera),
      orbit: orientationRef.current,
    });
    seenIdsRef.current = new Set(terminals.map((terminal) => terminal.id));
    spaceCamera.cancelFlight();
    interactions.resetInteractions();
    glideRef.current = null;
    phaseRef.current = { shared: 0, group: 0 };
    previousLayoutRef.current = null;
    cameraCheckDoneRef.current = null;
    setSelectedId(activeTerminalId && terminals.some((terminal) => terminal.id === activeTerminalId) ? activeTerminalId : null);
    const next = initSpaceSnapshot(workspaceId, terminals.map((terminal) => terminal.id), restoring, groups, activeGroupId);
    orientationRef.current = next.doc.orbit;
    setSnapshot(next);
    // Only workspaceId triggers this switch; the other props describe the new workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  useSpaceWindowSync({
    workspaceId,
    groups,
    terminals,
    restoring,
    sessionIdsKey,
    groupKey,
    seenIdsRef,
    setSnapshot,
  });

  useEffect(() => {
    if (doc.filter !== effectiveFilter) {
      setSnapshot((current) => current.workspaceId === workspaceId ? { ...current, doc: { ...current.doc, filter: effectiveFilter } } : current);
    }
  }, [doc.filter, effectiveFilter, workspaceId]);

  useEffect(() => {
    if (!activeTerminalId || !sessionIds.includes(activeTerminalId)) return;
    setSelectedId(activeTerminalId);
  }, [activeTerminalId, sessionIdsKey]);
  useEffect(() => {
    if (selectedId && !sessionIds.includes(selectedId)) setSelectedId(null);
  }, [selectedId, sessionIdsKey]);

  useEffect(() => {
    if (!ready) return;
    const timeout = window.setTimeout(() => writeSpaceDoc(workspaceId, snapshot.doc), SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timeout);
  }, [snapshot, workspaceId, ready]);
  useEffect(() => () => {
    const current = snapshotRef.current;
    if (!current.workspaceId) return;
    const liveCamera = spaceCamera.getCamera();
    writeSpaceDoc(current.workspaceId, {
      ...current.doc,
      camera: liveCamera,
      cameraSet: current.doc.cameraSet || !sameCamera(current.doc.camera, liveCamera),
      orbit: orientationRef.current,
    });
  }, []);

  useEffect(() => {
    if (previousLayoutRef.current === null) {
      previousLayoutRef.current = doc.layout;
      return;
    }
    if (previousLayoutRef.current === doc.layout) return;
    previousLayoutRef.current = doc.layout;
    if (doc.mode !== "floating") return;
    const view = viewportStateRef.current;
    spaceCamera.animateTo(fitCameraForSource(poseSource(spaceCamera.getCamera().z), view, orientationRef.current), FLIGHT_MS);
  }, [doc.layout, doc.mode, spaceCamera, poseSource]);

  useEffect(() => {
    if (!ready || doc.mode !== "floating" || restoring) return;
    if (viewport.width <= 0 || viewport.height <= 0) return;
    if (cameraCheckDoneRef.current === workspaceId) return;
    if (Object.keys(rectsRef.current).length === 0) return;
    cameraCheckDoneRef.current = workspaceId;
    const live = spaceCamera.getCamera();
    const base = baseRef.current;
    const bounds = doc.layout === "orbit" ? base.orbitPlan?.bounds : base.tileLayout?.bounds;
    if (doc.cameraSet && bounds && rectIntersectsViewport(bounds, live, viewport)) return;
    spaceCamera.cancelFlight();
    spaceCamera.setLiveCamera(fitCameraForSource(poseSource(live.z), viewport, orientationRef.current), { commit: true });
  }, [ready, doc.mode, doc.cameraSet, doc.layout, restoring, viewport, workspaceId, spaceCamera, poseSource]);

  return {
    ready,
    mode: doc.mode,
    setMode: actions.setMode,
    layout: doc.layout,
    setLayout: actions.setLayout,
    filter: effectiveFilter,
    setFilter: actions.setFilter,
    animationOn,
    reducedMotion,
    toggleAnimation: actions.toggleAnimation,
    motion: effectiveMotion,
    setMotion: actions.setMotion,
    frame,
    resetView: navigation.resetView,
    turnScene: actions.turnScene,
    endTurn: actions.endTurn,
    setHoveredSession: actions.setHoveredSession,
    camera,
    cameraRef: spaceCamera.cameraRef,
    getCamera: spaceCamera.getCamera,
    subscribeCamera: spaceCamera.subscribeCamera,
    viewportVisible,
    selectedId,
    selectTerminal,
    rects,
    groupBounds: grouping.groupBounds,
    groups: grouping.groups,
    groupOf: renderPoseResult.groupOf,
    worldBounds: grouping.worldBounds,
    links,
    detail,
    detailFor,
    interactiveFor,
    isFiltered,
    waitingIds,
    nearCount: liveIds.length,
    viewport,
    viewportRef,
    panning: interactions.panning,
    draggingSessionId: interactions.draggingSessionId,
    resizingSessionId: interactions.resizingSessionId,
    dockTarget: interactions.dockTarget,
    startPan: interactions.startPan,
    movePan: interactions.movePan,
    endPan: interactions.endPan,
    startDrag: interactions.startDrag,
    moveDrag: interactions.moveDrag,
    endDrag: interactions.endDrag,
    cancelDrag: interactions.cancelDrag,
    startResize: interactions.startResize,
    moveResize: interactions.moveResize,
    endResize: interactions.endResize,
    cancelResize: interactions.cancelResize,
    nudgeResize: interactions.nudgeResize,
    fitAll: navigation.fitAll,
    fitGroup: navigation.fitGroup,
    zoom100: navigation.zoom100,
    zoomBy: navigation.zoomBy,
    flyToTerminal: navigation.flyToTerminal,
    nextWaiting: navigation.nextWaiting,
    zoomAtPointer: navigation.zoomAtPointer,
    centerOn: navigation.centerOn,
    subscribeFrame: spaceCamera.subscribeFrame,
  };
}
