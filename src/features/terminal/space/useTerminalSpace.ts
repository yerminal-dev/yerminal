import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageVisible } from "../../../shell/usePageVisible";
import { useTerminalAttentionIds } from "../terminalAttentionStore";
import { cameraForRectAtFullZoom, centerOnPoint, clampWindowRect, fitRectInViewport, rectIntersectsViewport, zoomAtScreen } from "./spaceCamera";
import type { TerminalSpaceController, UseTerminalSpaceArgs } from "./spaceController";
import { fitPadding } from "./spaceInteraction";
import { buildSpaceLinks, waitingTerminals } from "./spaceLinks";
import { computeSpaceLayout } from "./spaceLayouts";
import { FLIGHT_MS, initSpaceSnapshot, sameCamera, SAVE_DEBOUNCE_MS, useReducedMotion, ZOOM_STEP_MS, type SpaceSnapshot } from "./spaceRuntime";
import { writeSpaceDoc, type SpaceManualByLayout, type SpaceWindow } from "./spaceStorage";
import type { SpaceCamera, SpaceDetail, SpaceFilter, SpaceLayoutKind, SpacePoint, SpaceRect, SpaceSize, TerminalLayoutMode } from "./spaceTypes";
import { useSpaceCamera } from "./useSpaceCamera";
import { useSpaceDetailState } from "./useSpaceDetailState";
import { useSpaceInteractions } from "./useSpaceInteractions";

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
  const previousGroupsRef = useRef<Map<string, string>>(new Map());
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
  const cameraCheckDoneRef = useRef<string | null>(null);
  const previousLayoutRef = useRef<SpaceLayoutKind | null>(null);

  const ready = snapshot.workspaceId === workspaceId;
  const doc = snapshot.doc;
  const camera = doc.camera;
  const animationOn = !reducedMotion && doc.animation !== false;
  const rectsRef = useRef<Record<string, SpaceRect>>({});
  const waitingRef = useRef<string[]>([]);
  const waitCycleRef = useRef(0);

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

  const layoutResult = useMemo(() => computeSpaceLayout({
    groups,
    terminals: terminals.map((terminal) => ({ id: terminal.id, parentId: terminal.parentId })),
    layout: doc.layout,
    manual: doc.windows,
  }), [groupKey, sessionIdsKey, parentKey, doc.layout, doc.windows]);
  const rects = layoutResult.rects;
  rectsRef.current = rects;
  const effectiveFilter = doc.filter === "all" || groups.some((group) => group.id === doc.filter) ? doc.filter : "all";
  const isFiltered = useCallback((sessionId: string) => effectiveFilter !== "all" && layoutResult.groupOf[sessionId] !== effectiveFilter, [effectiveFilter, layoutResult]);
  const detailWindows = useMemo(() => Object.entries(rects)
    .filter(([id]) => !isFiltered(id))
    .map(([id, rect]) => ({ id, rect })), [rects, isFiltered]);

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
    animationOn,
    viewportVisible,
    pageVisible,
    onTickRef: detailTickRef,
  });
  const detailState = useSpaceDetailState(detailWindows, viewport, spaceCamera.getCamera);
  refreshDetailRef.current = detailState.refresh;
  const [fullZoom, setFullZoom] = useState(() => Math.abs(camera.z - 1) <= 1e-6);
  const fullZoomRef = useRef(fullZoom);
  const updateFullZoom = useCallback(() => {
    const next = Math.abs(spaceCamera.getCamera().z - 1) <= 1e-6;
    if (next === fullZoomRef.current) return;
    fullZoomRef.current = next;
    setFullZoom(next);
  }, [spaceCamera]);
  fullZoomRef.current = fullZoom;
  detailTickRef.current = () => { detailState.tick(); updateFullZoom(); };
  const detail = detailState.detail;
  const detailFor = useCallback((sessionId: string): SpaceDetail => isFiltered(sessionId) ? "far" : detail.levels[sessionId] ?? "far", [detail, isFiltered]);
  const interactiveFor = useCallback((sessionId: string) => fullZoom && detailFor(sessionId) === "near", [detailFor, fullZoom]);
  const links = useMemo(() => buildSpaceLinks(terminals), [terminals]);
  const waitingIds = useMemo(() => waitingTerminals(terminals, attentionIds).map((terminal) => terminal.id), [terminals, attentionIds]);
  waitingRef.current = waitingIds;

  useEffect(() => {
    if (Math.abs(camera.z - 1) <= 1e-6 === fullZoomRef.current) return;
    fullZoomRef.current = Math.abs(camera.z - 1) <= 1e-6;
    setFullZoom(fullZoomRef.current);
  }, [camera.z]);

  const withManualWindows = (current: SpaceSnapshot, layout: SpaceLayoutKind, windows: Record<string, SpaceWindow>): SpaceManualByLayout => ({
    ...current.doc.manualByLayout,
    [layout]: windows,
  });

  const setMode = useCallback((mode: TerminalLayoutMode) => {
    spaceCamera.cancelFlight();
    spaceCamera.commitCamera();
    if (mode === "floating") cameraCheckDoneRef.current = null;
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.mode === mode
      ? current
      : { ...current, doc: { ...current.doc, mode } });
  }, [spaceCamera, workspaceId]);
  const setLayout = useCallback((layout: SpaceLayoutKind) => {
    spaceCamera.cancelFlight();
    spaceCamera.commitCamera();
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId || current.doc.layout === layout) return current;
      const oldLayout = current.doc.layout;
      const manualByLayout: SpaceManualByLayout = { ...current.doc.manualByLayout, [oldLayout]: current.doc.windows };
      const nextWindows = manualByLayout[layout] ?? {};
      manualByLayout[layout] = nextWindows;
      return { ...current, doc: { ...current.doc, layout, windows: nextWindows, manualByLayout } };
    });
  }, [spaceCamera, workspaceId]);
  const setFilter = useCallback((filter: SpaceFilter) => {
    const next = filter !== "all" && !groups.some((group) => group.id === filter) ? "all" : filter;
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.filter === next
      ? current
      : { ...current, doc: { ...current.doc, filter: next } });
  }, [workspaceId, groups]);
  const toggleAnimation = useCallback(() => {
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const currentOn = !reducedMotion && current.doc.animation !== false;
      return { ...current, doc: { ...current.doc, animation: !currentOn } };
    });
  }, [workspaceId, reducedMotion]);
  const selectTerminal = useCallback((sessionId: string | null, focusTerminal = true) => {
    setSelectedId(sessionId);
    if (sessionId && focusTerminal) onFocus?.(sessionId);
  }, [onFocus]);
  const setManualRect = useCallback((sessionId: string, next: SpaceRect) => {
    const rect = clampWindowRect(next);
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const windows = { ...current.doc.windows, [sessionId]: { ...rect, manual: true } };
      return { ...current, doc: { ...current.doc, windows, manualByLayout: withManualWindows(current, current.doc.layout, windows) } };
    });
  }, [workspaceId]);

  const flyToTerminalRef = useRef<(sessionId: string) => void>(() => {});
  const interactions = useSpaceInteractions({
    mode: doc.mode,
    camera: spaceCamera,
    rectsRef,
    getViewportBox: viewportBox,
    setManualRect,
    selectTerminal,
    setMode,
    onDockToTiledLayout,
    onWindowClick: (sessionId) => flyToTerminalRef.current(sessionId),
  });

  useEffect(() => {
    const previous = snapshotRef.current;
    if (previous.workspaceId === workspaceId) return;
    const liveCamera = spaceCamera.getCamera();
    writeSpaceDoc(previous.workspaceId, { ...previous.doc, camera: liveCamera, cameraSet: previous.doc.cameraSet || !sameCamera(previous.doc.camera, liveCamera) });
    seenIdsRef.current = new Set(terminals.map((terminal) => terminal.id));
    spaceCamera.cancelFlight();
    interactions.resetInteractions();
    previousLayoutRef.current = null;
    cameraCheckDoneRef.current = null;
    setSelectedId(activeTerminalId && terminals.some((terminal) => terminal.id === activeTerminalId) ? activeTerminalId : null);
    setSnapshot(initSpaceSnapshot(workspaceId, terminals.map((terminal) => terminal.id), restoring, groups, activeGroupId));
    // Only workspaceId triggers this switch; the other props describe the new workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  useEffect(() => {
    const present = new Set(sessionIds);
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const layout = current.doc.layout;
      let windows = { ...current.doc.windows };
      const awaiting = { ...current.doc.awaiting };
      let manualByLayout: SpaceManualByLayout = { ...current.doc.manualByLayout };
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
      };
      for (const id of present) {
        if (seenIdsRef.current.has(id)) continue;
        seenIdsRef.current.add(id);
        if (awaiting[id]) {
          const window = { ...awaiting[id], manual: true };
          windows[id] = window;
          manualByLayout[layout] = { ...manualByLayout[layout], [id]: window };
          delete awaiting[id];
          changed = true;
        }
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
      for (const id of new Set([...Object.keys(manualByLayout.constellations), ...Object.keys(manualByLayout.lanes)])) {
        if (present.has(id) || windows[id]) continue;
        if ((seenIdsRef.current.has(id) || !restoring) && (manualByLayout.constellations[id] || manualByLayout.lanes[id])) {
          removeEverywhere(id);
          changed = true;
        }
      }
      for (const id of Object.keys(awaiting)) {
        if (present.has(id)) {
          const window = { ...awaiting[id], manual: true };
          windows[id] = window;
          manualByLayout[layout] = { ...manualByLayout[layout], [id]: window };
          delete awaiting[id];
          changed = true;
        } else if (!restoring) {
          delete awaiting[id];
          changed = true;
        }
      }
      if (!changed) return current;
      manualByLayout = { ...manualByLayout, [layout]: windows };
      return { ...current, doc: { ...current.doc, windows, manualByLayout, awaiting } };
    });
  }, [sessionIdsKey, restoring, workspaceId]);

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
        let changed = false;
        for (const id of moved) {
          if (windows[id]) { delete windows[id]; changed = true; }
          for (const layout of ["constellations", "lanes"] as const) {
            if (manualByLayout[layout][id]) { delete manualByLayout[layout][id]; changed = true; }
          }
        }
        if (!changed) return current;
        manualByLayout[current.doc.layout] = windows;
        return { ...current, doc: { ...current.doc, windows, manualByLayout } };
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupKey, sessionIdsKey, workspaceId]);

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
    writeSpaceDoc(current.workspaceId, { ...current.doc, camera: liveCamera, cameraSet: current.doc.cameraSet || !sameCamera(current.doc.camera, liveCamera) });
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
    spaceCamera.animateTo(fitRectInViewport(layoutResult.worldBounds, view, fitPadding(view.width, view.height), 1), FLIGHT_MS);
  }, [doc.layout, doc.mode, layoutResult.worldBounds, spaceCamera]);

  useEffect(() => {
    if (!ready || doc.mode !== "floating" || restoring) return;
    if (viewport.width <= 0 || viewport.height <= 0 || Object.keys(rects).length === 0) return;
    if (cameraCheckDoneRef.current === workspaceId) return;
    cameraCheckDoneRef.current = workspaceId;
    const live = spaceCamera.getCamera();
    if (doc.cameraSet && rectIntersectsViewport(layoutResult.worldBounds, live, viewport)) return;
    spaceCamera.cancelFlight();
    spaceCamera.setLiveCamera(fitRectInViewport(layoutResult.worldBounds, viewport, fitPadding(viewport.width, viewport.height), 1), { commit: true });
  }, [ready, doc.mode, doc.cameraSet, restoring, viewport, rects, layoutResult.worldBounds, workspaceId, spaceCamera]);

  const focusCameraOnRect = useCallback((rect: SpaceRect) => {
    spaceCamera.animateTo(cameraForRectAtFullZoom(rect, viewportStateRef.current), FLIGHT_MS);
  }, [spaceCamera]);
  const flyToTerminal = useCallback((sessionId: string) => {
    const rect = rectsRef.current[sessionId];
    if (!rect) return;
    if (effectiveFilter !== "all" && layoutResult.groupOf[sessionId] !== effectiveFilter) setFilter("all");
    selectTerminal(sessionId);
    focusCameraOnRect(rect);
  }, [effectiveFilter, layoutResult.groupOf, setFilter, selectTerminal, focusCameraOnRect]);
  flyToTerminalRef.current = flyToTerminal;
  const fitAll = useCallback(() => {
    const view = viewportStateRef.current;
    spaceCamera.animateTo(fitRectInViewport(layoutResult.worldBounds, view, fitPadding(view.width, view.height), 1), FLIGHT_MS);
  }, [layoutResult.worldBounds, spaceCamera]);
  const fitGroup = useCallback((groupId?: string) => {
    const target = groupId ?? (effectiveFilter !== "all" ? effectiveFilter : (selectedId ? layoutResult.groupOf[selectedId] : undefined) ?? activeGroupId);
    const bounds = target ? layoutResult.groupBounds[target] : undefined;
    if (!bounds) { fitAll(); return; }
    const view = viewportStateRef.current;
    spaceCamera.animateTo(fitRectInViewport(bounds, view, fitPadding(view.width, view.height), 1), FLIGHT_MS);
  }, [activeGroupId, effectiveFilter, fitAll, layoutResult.groupBounds, layoutResult.groupOf, selectedId, spaceCamera]);
  const zoom100 = useCallback(() => {
    const rect = selectedId ? rectsRef.current[selectedId] : undefined;
    if (rect) {
      spaceCamera.animateTo(cameraForRectAtFullZoom(rect, viewportStateRef.current), FLIGHT_MS);
      return;
    }
    const live = spaceCamera.getCamera();
    const point: SpacePoint = { x: live.x + viewportStateRef.current.width / (2 * live.z), y: live.y + viewportStateRef.current.height / (2 * live.z) };
    spaceCamera.animateTo(centerOnPoint(point, viewportStateRef.current, 1), FLIGHT_MS);
  }, [selectedId, spaceCamera]);
  const zoomBy = useCallback((factor: number) => {
    const view = viewportStateRef.current;
    const live = spaceCamera.getCamera();
    spaceCamera.animateTo(zoomAtScreen(live, { x: view.width / 2, y: view.height / 2 }, live.z * factor), ZOOM_STEP_MS);
  }, [spaceCamera]);
  const nextWaiting = useCallback(() => {
    const list = waitingRef.current;
    if (list.length === 0) return;
    const id = list[waitCycleRef.current % list.length];
    waitCycleRef.current += 1;
    if (effectiveFilter !== "all" && layoutResult.groupOf[id] !== effectiveFilter) setFilter("all");
    selectTerminal(id);
    const rect = rectsRef.current[id];
    if (rect) focusCameraOnRect(rect);
  }, [effectiveFilter, layoutResult.groupOf, setFilter, selectTerminal, focusCameraOnRect]);
  const zoomAtPointer = useCallback((clientX: number, clientY: number, deltaY: number, deltaMode: number) => {
    spaceCamera.zoomAtPointer(clientX, clientY, deltaY, deltaMode, viewportBox());
  }, [spaceCamera, viewportBox]);
  const centerOn = useCallback((worldPoint: SpacePoint, animate: boolean) => {
    const target = centerOnPoint(worldPoint, viewportStateRef.current, spaceCamera.getCamera().z);
    if (animate) spaceCamera.animateTo(target, ZOOM_STEP_MS);
    else spaceCamera.setLiveCamera(target, { commitLater: 120 });
  }, [spaceCamera]);
  useEffect(() => {
    if (camera.z === 0) return;
    const next = Math.abs(camera.z - 1) <= 1e-6;
    if (next !== fullZoomRef.current) {
      fullZoomRef.current = next;
      setFullZoom(next);
    }
  }, [camera.z]);

  return {
    ready,
    mode: doc.mode,
    setMode,
    layout: doc.layout,
    setLayout,
    filter: effectiveFilter,
    setFilter,
    animationOn,
    reducedMotion,
    toggleAnimation,
    camera,
    cameraRef: spaceCamera.cameraRef,
    getCamera: spaceCamera.getCamera,
    subscribeCamera: spaceCamera.subscribeCamera,
    viewportVisible,
    selectedId,
    selectTerminal,
    rects,
    groupBounds: layoutResult.groupBounds,
    groups: layoutResult.groups,
    groupOf: layoutResult.groupOf,
    worldBounds: layoutResult.worldBounds,
    links,
    detail,
    detailFor,
    interactiveFor,
    isFiltered,
    waitingIds,
    nearCount: detail.nearIds.length,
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
    fitAll,
    fitGroup,
    zoom100,
    zoomBy,
    flyToTerminal,
    nextWaiting,
    zoomAtPointer,
    centerOn,
    subscribeFrame: spaceCamera.subscribeFrame,
  };
}
