import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageVisible } from "../../../shell/usePageVisible";
import { useTerminalAttentionIds } from "../terminalAttentionStore";
import { centerOnPoint, clampWindowRect, fitRectInViewport, zoomAtScreen } from "./spaceCamera";
import type { TerminalSpaceController, UseTerminalSpaceArgs } from "./spaceController";
import { pickSpaceDetail } from "./spaceDetail";
import { fitPadding } from "./spaceInteraction";
import { buildSpaceLinks, waitingTerminals } from "./spaceLinks";
import { computeSpaceLayout } from "./spaceLayouts";
import { FLIGHT_MS, initSpaceSnapshot, sameCamera, SAVE_DEBOUNCE_MS, useReducedMotion, ZOOM_STEP_MS, type SpaceSnapshot } from "./spaceRuntime";
import { defaultSpaceDoc, writeSpaceDoc } from "./spaceStorage";
import type { SpaceCamera, SpaceDetail, SpaceFilter, SpaceLayoutKind, SpacePoint, SpaceRect, SpaceSize, TerminalLayoutMode } from "./spaceTypes";
import { useSpaceCamera, type SpaceCameraControls } from "./useSpaceCamera";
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
  const prevDetailRef = useRef<Map<string, SpaceDetail>>(new Map());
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

  const ready = snapshot.workspaceId === workspaceId;
  const doc = ready ? snapshot.doc : defaultSpaceDoc();
  const camera = doc.camera;
  const animationOn = !reducedMotion && doc.animation !== false;
  const rectsRef = useRef<Record<string, SpaceRect>>({});
  const waitingRef = useRef<string[]>([]);
  const waitCycleRef = useRef(0);
  const previousLayoutRef = useRef<SpaceLayoutKind | null>(null);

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
  const detail = useMemo(() => {
    const result = pickSpaceDetail(detailWindows, camera, viewport, prevDetailRef.current);
    prevDetailRef.current = new Map(Object.entries(result.levels));
    return result;
  }, [detailWindows, camera, viewport.width, viewport.height]);
  const detailFor = useCallback((sessionId: string): SpaceDetail => isFiltered(sessionId) ? "far" : detail.levels[sessionId] ?? "far", [detail, isFiltered]);
  const interactiveFor = useCallback((sessionId: string) => detailFor(sessionId) === "near" && Math.abs(camera.z - 1) <= 1e-6, [detailFor, camera.z]);
  const links = useMemo(() => buildSpaceLinks(terminals), [terminals]);
  const waitingIds = useMemo(() => waitingTerminals(terminals, attentionIds).map((terminal) => terminal.id), [terminals, attentionIds]);
  waitingRef.current = waitingIds;

  const applyCamera = useCallback((next: SpaceCamera) => {
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId || sameCamera(current.doc.camera, next)) return current;
      return { ...current, doc: { ...current.doc, camera: next, cameraSet: true } };
    });
  }, [workspaceId]);
  const spaceCamera: SpaceCameraControls = useSpaceCamera({
    mode: doc.mode,
    camera,
    onCamera: applyCamera,
    animationOn,
    viewportVisible,
    pageVisible,
  });

  const setMode = useCallback((mode: TerminalLayoutMode) => {
    spaceCamera.cancelFlight();
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.mode === mode
      ? current
      : { ...current, doc: { ...current.doc, mode } });
  }, [spaceCamera, workspaceId]);
  const setLayout = useCallback((layout: SpaceLayoutKind) => {
    setSnapshot((current) => current.workspaceId !== workspaceId || current.doc.layout === layout
      ? current
      : { ...current, doc: { ...current.doc, layout } });
  }, [workspaceId]);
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
      return { ...current, doc: { ...current.doc, windows: { ...current.doc.windows, [sessionId]: { ...rect, manual: true } } } };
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
  // Workspace switch: persist the old workspace, then load the new one before other state effects run.
  useEffect(() => {
    const previous = snapshotRef.current;
    if (previous.workspaceId === workspaceId) return;
    writeSpaceDoc(previous.workspaceId, previous.doc);
    seenIdsRef.current = new Set(terminals.map((terminal) => terminal.id));
    prevDetailRef.current = new Map();
    spaceCamera.cancelFlight();
    interactions.resetInteractions();
    previousLayoutRef.current = null;
    setSelectedId(activeTerminalId && terminals.some((terminal) => terminal.id === activeTerminalId) ? activeTerminalId : null);
    setSnapshot(initSpaceSnapshot(workspaceId, terminals.map((terminal) => terminal.id), restoring, groups, activeGroupId));
    // Only the workspace id triggers this switch; the other props describe the new workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);
  // Restore awaiting saved positions as terminals arrive, and drop closed/missing ones after restore.
  useEffect(() => {
    const present = new Set(sessionIds);
    setSnapshot((current) => {
      if (current.workspaceId !== workspaceId) return current;
      const windows = { ...current.doc.windows };
      const awaiting = { ...current.doc.awaiting };
      let changed = false;
      for (const id of present) {
        if (seenIdsRef.current.has(id)) continue;
        seenIdsRef.current.add(id);
        if (awaiting[id]) {
          windows[id] = { ...awaiting[id], manual: true };
          delete awaiting[id];
          changed = true;
        }
      }
      for (const id of Object.keys(windows)) {
        if (present.has(id)) continue;
        if (seenIdsRef.current.has(id) || !restoring) {
          delete windows[id];
          changed = true;
        } else {
          awaiting[id] = { x: windows[id].x, y: windows[id].y, width: windows[id].width, height: windows[id].height };
          delete windows[id];
          changed = true;
        }
      }
      for (const id of Object.keys(awaiting)) {
        if (present.has(id)) {
          windows[id] = { ...awaiting[id], manual: true };
          delete awaiting[id];
          changed = true;
        } else if (!restoring) {
          delete awaiting[id];
          changed = true;
        }
      }
      return changed ? { ...current, doc: { ...current.doc, windows, awaiting } } : current;
    });
  }, [sessionIdsKey, restoring, workspaceId]);
  // Moving a terminal to another group drops its manual position so it joins that group's layout.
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
        let changed = false;
        for (const id of moved) if (windows[id]) { delete windows[id]; changed = true; }
        return changed ? { ...current, doc: { ...current.doc, windows } } : current;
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
    setSelectedId((current) => current && sessionIds.includes(current) ? current : activeTerminalId);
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
    if (current.workspaceId) writeSpaceDoc(current.workspaceId, current.doc);
  }, []);

  useEffect(() => {
    if (previousLayoutRef.current === null) {
      previousLayoutRef.current = doc.layout;
      return;
    }
    if (previousLayoutRef.current === doc.layout) return;
    previousLayoutRef.current = doc.layout;
    if (doc.mode !== "floating") return;
    spaceCamera.animateTo(fitRectInViewport(layoutResult.worldBounds, viewportStateRef.current, fitPadding(viewportStateRef.current.width, viewportStateRef.current.height), 1), FLIGHT_MS);
  }, [doc.layout, doc.mode, layoutResult.worldBounds, spaceCamera]);
  // First time in Free (or migrated legacy Free) fits all terminals once the restore has settled.
  useEffect(() => {
    if (!ready || doc.mode !== "floating" || doc.cameraSet || restoring) return;
    if (viewport.width <= 0 || viewport.height <= 0 || Object.keys(rects).length === 0) return;
    spaceCamera.applyCamera(fitRectInViewport(layoutResult.worldBounds, viewport, fitPadding(viewport.width, viewport.height), 1));
  }, [ready, doc.mode, doc.cameraSet, restoring, viewport, rects, layoutResult.worldBounds, spaceCamera]);

  const focusCameraOnRect = useCallback((rect: SpaceRect) => {
    const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    spaceCamera.animateTo(centerOnPoint(center, viewportStateRef.current, 1), FLIGHT_MS);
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
    if (!bounds) {
      fitAll();
      return;
    }
    const view = viewportStateRef.current;
    spaceCamera.animateTo(fitRectInViewport(bounds, view, fitPadding(view.width, view.height), 1), FLIGHT_MS);
  }, [activeGroupId, effectiveFilter, fitAll, layoutResult.groupBounds, layoutResult.groupOf, selectedId, spaceCamera]);
  const zoom100 = useCallback(() => {
    const rect = selectedId ? rectsRef.current[selectedId] : undefined;
    const point: SpacePoint = rect
      ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      : { x: spaceCamera.cameraRef.current.x + viewportStateRef.current.width / (2 * spaceCamera.cameraRef.current.z), y: spaceCamera.cameraRef.current.y + viewportStateRef.current.height / (2 * spaceCamera.cameraRef.current.z) };
    spaceCamera.animateTo(centerOnPoint(point, viewportStateRef.current, 1), FLIGHT_MS);
  }, [selectedId, spaceCamera]);
  const zoomBy = useCallback((factor: number) => {
    const view = viewportStateRef.current;
    spaceCamera.animateTo(zoomAtScreen(spaceCamera.cameraRef.current, { x: view.width / 2, y: view.height / 2 }, spaceCamera.cameraRef.current.z * factor), ZOOM_STEP_MS);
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
    const target = centerOnPoint(worldPoint, viewportStateRef.current, spaceCamera.cameraRef.current.z);
    if (animate) spaceCamera.animateTo(target, ZOOM_STEP_MS);
    else {
      spaceCamera.cancelFlight();
      spaceCamera.applyCamera(target);
    }
  }, [spaceCamera]);

  return {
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
