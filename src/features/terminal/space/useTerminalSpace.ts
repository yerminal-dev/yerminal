import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePageVisible } from "../../../shell/usePageVisible";
import { useTerminalAttentionIds } from "../terminalAttentionStore";
import { isAtFullZoom, makeSpaceZoomAnchor, rectIntersectsViewport, screenToWorld, type SpaceAnchorResolver, type SpaceRectAtZoom } from "./spaceCamera";
import type { SpaceCardMeta, TerminalSpaceController, UseTerminalSpaceArgs } from "./spaceController";
import { waitingTerminals } from "./spaceLinks";
import { spaceCardState } from "./spaceCardText";
import type { SpaceMotion, SpaceQuat } from "./spaceModel";
import { captureScreenCards, noSpaceMoves, type SpaceMoves } from "./spaceMoves";
import { computeOrbitPlan } from "./spaceOrbit";
import { restingOrbitDrive, type SpaceOrbitDrive } from "./spaceOrbitMotion";
import { buildSpacePoseForId, buildSpacePoses, fitCameraForSource, makeSpaceTileLayout, rectsFromPoses, spaceTileInput, type SpacePoseSource } from "./spacePoses";
import { initSpaceSnapshot, sameCamera, SAVE_DEBOUNCE_MS, useReducedMotion, type SpaceSnapshot } from "./spaceRuntime";
import { writeSpaceDoc } from "./spaceStorage";
import type { SpaceCamera, SpaceDetail, SpaceRect, SpaceSize } from "./spaceTypes";
import { useSpaceCamera, type SpacePace } from "./useSpaceCamera";
import { useSpaceControllerFrame } from "./useSpaceControllerFrame";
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
  const [viewportMeasured, setViewportMeasured] = useState(false);
  const viewportVisibleRef = useRef(viewportVisible);
  viewportVisibleRef.current = viewportVisible;
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const viewportStateRef = useRef(viewport);
  viewportStateRef.current = viewport;
  const detailTickRef = useRef<(() => void) | null>(null);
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
  const orientationRef = useRef<SpaceQuat>({ ...doc.orbit });
  const driveRef = useRef<SpaceOrbitDrive>(restingOrbitDrive());
  const movesRef = useRef<SpaceMoves>(noSpaceMoves());
  const paceRef = useRef<SpacePace>("rest");
  const busyRef = useRef(false);
  const hoveredRef = useRef<string | null>(null);
  const topReserveRef = useRef(64);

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
      setViewportMeasured(true);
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
      tileOffsets: movesRef.current.offsets ?? currentDoc.tileOffsets[currentDoc.layout],
      orbit: orientationRef.current,
      phase: driveRef.current.phase,
    };
  }, []);

  const rectAtZoom = useCallback((id: string): SpaceRectAtZoom => (z) => buildSpacePoseForId(poseSource(z), id, z), [poseSource]);

  // Zooming holds on to the nearest card even from empty space, because the gaps grow along with the cards.
  const resolveAnchor = useCallback<SpaceAnchorResolver>((screen, cam) => {
    const world = screenToWorld(cam, screen);
    let nearest: { id: string; rect: SpaceRect; distance: number; order: number } | null = null;
    for (const [id, pose] of Object.entries(buildSpacePoses(poseSource(cam.z)).poses)) {
      const dx = Math.max(pose.x - world.x, 0, world.x - pose.x - pose.width);
      const dy = Math.max(pose.y - world.y, 0, world.y - pose.y - pose.height);
      const distance = Math.hypot(dx, dy);
      if (nearest && (distance > nearest.distance || (distance === nearest.distance && pose.order < nearest.order))) continue;
      nearest = { id, rect: pose, distance, order: pose.order };
    }
    return nearest && makeSpaceZoomAnchor(nearest.rect, world, rectAtZoom(nearest.id));
  }, [poseSource, rectAtZoom]);

  const resolveFollow = useCallback((from: SpaceCamera, to: SpaceCamera): SpaceRectAtZoom | null => {
    const closer = to.z >= from.z ? to : from;
    const view = viewportStateRef.current;
    const middle = screenToWorld(closer, { x: view.width / 2, y: view.height / 2 });
    let best: { id: string; distance: number } | null = null;
    for (const [id, pose] of Object.entries(buildSpacePoses(poseSource(closer.z)).poses)) {
      const distance = Math.hypot(pose.x + pose.width / 2 - middle.x, pose.y + pose.height / 2 - middle.y);
      if (!best || distance < best.distance) best = { id, distance };
    }
    return best && rectAtZoom(best.id);
  }, [poseSource, rectAtZoom]);

  const applyCameraCommit = useCallback((next: SpaceCamera) => {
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
    resolveFollow,
    paceRef,
    viewportVisible,
    pageVisible,
    onTickRef: detailTickRef,
  });

  const renderPoseResult = buildSpacePoses(poseSource(spaceCamera.getCamera().z));
  groupOfRef.current = renderPoseResult.groupOf;
  rectsRef.current = rectsFromPoses(renderPoseResult.poses);
  const effectiveFilter = doc.filter === "all" || groups.some((group) => group.id === doc.filter) ? doc.filter : "all";
  const isFiltered = useCallback((sessionId: string) => effectiveFilter !== "all" && renderPoseResult.groupOf[sessionId] !== effectiveFilter, [effectiveFilter, renderPoseResult]);

  const [fullZoom, setFullZoom] = useState(() => isAtFullZoom(camera.z));
  const fullZoomRef = useRef(fullZoom);
  // Switching to or from 100% re-renders every card, so it waits until the zoom has settled.
  const updateFullZoom = useCallback(() => {
    if (spaceCamera.isZooming()) return;
    const next = isAtFullZoom(spaceCamera.getCamera().z);
    if (next === fullZoomRef.current) return;
    fullZoomRef.current = next;
    setFullZoom(next);
  }, [spaceCamera]);
  fullZoomRef.current = fullZoom;
  detailTickRef.current = updateFullZoom;
  const waitingIds = useMemo(() => waitingTerminals(terminals, attentionIds).map((terminal) => terminal.id), [terminals, attentionIds]);
  waitingRef.current = waitingIds;
  const cardMeta = useMemo(() => {
    const meta: Record<string, SpaceCardMeta> = {};
    if (doc.layout === "orbit") {
      if (orbitPlan) {
        for (const tile of Object.values(orbitPlan.tiles)) {
          meta[tile.id] = { kind: tile.kind, tileSize: { width: tile.width, height: tile.height } };
        }
      }
    } else if (tileLayout) {
      for (const id of tileLayout.order) {
        const tile = tileLayout.tiles[id];
        if (tile) meta[id] = { kind: tile.kind, tileSize: { width: tile.rect.width, height: tile.rect.height } };
      }
    }
    return meta;
  }, [doc.layout, tileLayout, orbitPlan]);

  busyRef.current = waitingIds.length > 0
    || terminals.some((terminal) => ["running", "waiting"].includes(spaceCardState(terminal, cardMeta[terminal.id]?.kind ?? "shell")));

  const terminalsRef = useRef(terminals);
  terminalsRef.current = terminals;
  const familyOf = useCallback((sessionId: string) => {
    const family = new Set([sessionId]);
    // Each pass adds one more generation; a pass that adds nothing ends it.
    for (let size = 0; size !== family.size;) {
      size = family.size;
      for (const { id, parentId } of terminalsRef.current) if (parentId && family.has(parentId)) family.add(id);
    }
    return [...family];
  }, []);
  const frameRef = useRef<TerminalSpaceController["frame"] | null>(null);
  const captureCards = useCallback(() => {
    const current = frameRef.current?.get();
    if (!current || !viewportVisibleRef.current || snapshotRef.current.doc.mode !== "floating" || effectiveMotionRef.current === "off") return;
    movesRef.current.layoutGlide = { from: captureScreenCards(current.poses, current.camera), elapsed: 0 };
  }, []);

  const selectTerminal = useCallback((sessionId: string | null, focusTerminal = true) => {
    setSelectedId(sessionId);
    if (sessionId && focusTerminal) onFocus?.(sessionId);
  }, [onFocus]);

  const actions = useSpaceDocActions({
    workspaceId, groups, spaceCamera, snapshotRef, setSnapshot, rectsRef,
    baseRef, orientationRef, driveRef, movesRef, captureCards, familyOf, hoveredRef, effectiveMotionRef,
    cameraCheckDoneRef, refreshFrameRef,
  });
  const interactions = useSpaceInteractions({
    mode: doc.mode,
    layout: doc.layout,
    camera: spaceCamera,
    viewportRef,
    rectsRef,
    getViewportBox: viewportBox,
    getProgress: (sessionId) => frameRef.current?.get().poses[sessionId]?.progress ?? 0,
    previewOffset: actions.previewOffset,
    commitOffset: actions.commitOffset,
    setSessionRect: actions.setSessionRect,
    selectTerminal,
    setMode: actions.setMode,
    turnScene: actions.turnScene,
    endTurn: actions.endTurn,
    onDockToTiledLayout,
  });
  const interactionsRef = useRef(interactions);
  interactionsRef.current = interactions;

  const navigation = useSpaceNavigation({
    spaceCamera, snapshotRef, viewportStateRef, viewportBox, poseSource, effectiveFilter, selectedId,
    activeGroupId, groupOfRef, waitingRef, waitCycleRef, setFilter: actions.setFilter, selectTerminal,
    commitOrientation: actions.commitOrientation, orientationRef, movesRef, effectiveMotionRef, refreshFrameRef, topReserveRef,
  });

  const revision = [
    workspaceId, doc.layout, doc.filter, effectiveMotion, sessionIdsKey, groupKey, parentKey,
    JSON.stringify(doc.windowSizes), JSON.stringify(doc.tileOffsets), JSON.stringify(doc.orbit),
    viewport.width, viewport.height, interactions.draggingSessionId, interactions.resizingSessionId,
  ].join("|");
  const { frame, refresh, liveIds } = useSpaceControllerFrame({
    spaceCamera, poseSource, snapshotRef, viewportStateRef, topReserveRef, groups, effectiveMotionRef, interactionsRef,
    orientationRef, driveRef, movesRef, hoveredRef, paceRef, busyRef, commitOrientation: actions.commitOrientation,
    rectsRef, groupOfRef, revision,
  });
  refreshFrameRef.current = refresh;
  frameRef.current = frame;
  // The saved positions now equal the dragged ones.
  useLayoutEffect(() => { movesRef.current.offsets = null; }, [doc.tileOffsets]);

  useEffect(() => {
    if (effectiveMotion !== "off") return;
    movesRef.current.layoutGlide = null;
    actions.stopTurning();
  }, [effectiveMotion, actions.stopTurning]);

  const setToolbarHeight = useCallback((height: number) => {
    const measured = Number.isFinite(height) && height > 0 ? height : 32;
    topReserveRef.current = 8 + Math.min(160, measured) + 24;
  }, []);

  const liveSet = useMemo(() => new Set(liveIds), [liveIds]);
  const detailFor = useCallback((sessionId: string): SpaceDetail => {
    if (isFiltered(sessionId)) return "far";
    return liveSet.has(sessionId) ? "near" : "mid";
  }, [isFiltered, liveSet]);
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
    movesRef.current = noSpaceMoves();
    driveRef.current = restingOrbitDrive();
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

  // The camera jumps to the new layout's overview; the cards then glide there from where they stood.
  useLayoutEffect(() => {
    const previous = previousLayoutRef.current;
    previousLayoutRef.current = doc.layout;
    if (previous === null || previous === doc.layout || doc.mode !== "floating") return;
    spaceCamera.cancelFlight();
    spaceCamera.setLiveCamera(fitCameraForSource(poseSource(1), viewportStateRef.current, topReserveRef.current), { commit: true });
  }, [doc.layout, doc.mode, spaceCamera, poseSource]);

  useEffect(() => {
    if (!ready || doc.mode !== "floating" || restoring) return;
    if (viewport.width <= 0 || viewport.height <= 0) return;
    // The first size is only a guess from the window; fitting to it would push cards off the real, smaller view.
    if (viewportRef.current && !viewportMeasured) return;
    if (cameraCheckDoneRef.current === workspaceId) return;
    if (Object.keys(rectsRef.current).length === 0) return;
    cameraCheckDoneRef.current = workspaceId;
    const live = spaceCamera.getCamera();
    const base = baseRef.current;
    const bounds = doc.layout === "orbit" ? base.orbitPlan?.bounds : base.tileLayout?.bounds;
    if (doc.cameraSet && bounds && rectIntersectsViewport(bounds, live, viewport)) return;
    spaceCamera.cancelFlight();
    spaceCamera.setLiveCamera(fitCameraForSource(poseSource(live.z), viewport, topReserveRef.current), { commit: true });
  }, [ready, doc.mode, doc.cameraSet, doc.layout, restoring, viewport, viewportMeasured, workspaceId, spaceCamera, poseSource]);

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
    motion: effectiveMotion,
    setMotion: actions.setMotion,
    frame,
    windowSizes: doc.windowSizes,
    cardMeta,
    resetView: navigation.resetView,
    turnScene: actions.turnScene,
    endTurn: actions.endTurn,
    setHoveredSession: actions.setHoveredSession,
    setToolbarHeight,
    camera,
    cameraRef: spaceCamera.cameraRef,
    getCamera: spaceCamera.getCamera,
    viewportVisible,
    selectedId,
    selectTerminal,
    groupOf: renderPoseResult.groupOf,
    detailFor,
    interactiveFor,
    isFiltered,
    waitingIds,
    nearCount: liveIds.length,
    viewport,
    viewportRef,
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
    requestFrame: spaceCamera.requestFrame,
  };
}
