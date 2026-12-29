import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode } from "react";
import type { OrbitCardData, OrbitChoice, OrbitEngine, OrbitFrame, OrbitNode, OrbitPrefs, OrbitSize } from "./orbitTypes";
import { OrbitCard } from "./OrbitCard";
import { ORBIT_UNGROUPED_ID } from "./orbitCards";
import { computeHubRenameRect, OrbitHubLabel, OrbitHubRenameOverlay } from "./OrbitHubLabel";
import { clampOrbitZoom } from "./orbitCamera";
import { writeOrbitFrame, type OrbitFrameView } from "./orbitFrameWriter";
import { useOrbitDrag } from "./useOrbitDrag";
import { useOrbitCamera, type OrbitZoomCommands } from "./useOrbitCamera";
const MAIN_SIZE: OrbitSize = { width: 224, height: 140 };
const SAT_SIZE: OrbitSize = { width: 164, height: 70 };
type Props = {
  cards: readonly OrbitCardData[];
  groupNames?: Readonly<Record<string, string>>;
  ungroupedGroupId?: string;
  engine: OrbitEngine;
  prefs: OrbitPrefs;
  openId: string | null;
  onOpen(id: string): void;
  onChoice(id: string, choice: OrbitChoice): void;
  onCardMenu(id: string, event: ReactMouseEvent): void;
  onMinimize(id: string): void;
  onRenameGroup?(groupId: string, name: string): void;
  onStageSize?(size: OrbitSize): void;
  zoom?: number;
  onZoomChange?(zoom: number): void;
  zoomResetToken?: number;
  zoomCommandsRef?: MutableRefObject<OrbitZoomCommands | null>;
  controls?: ReactNode;
};
function hubToneFor(index: number, total: number): number {
  const tone = index % 4;
  return total > 4 && index === total - 1 && tone === 0 ? 2 : tone;
}
export function OrbitStage({ cards, groupNames, ungroupedGroupId, engine, prefs, openId, onOpen, onChoice, onCardMenu, onMinimize, onRenameGroup, onStageSize, zoom: zoomProp, onZoomChange, zoomResetToken, zoomCommandsRef, controls }: Props) {
  const [hoveredId, setHoveredId] = useState<string | null>(null), [focusedId, setFocusedId] = useState<string | null>(null);
  const [editingGroup, setEditingGroup] = useState<{ id: string; initialName: string; left: number; top: number; width: number } | null>(null);
  const editingGroupRef = useRef<string | null>(null);
  const returnFocusGroupIdRef = useRef<string | null>(null);
  const onRenameGroupRef = useRef(onRenameGroup);
  const onZoomChangeRef = useRef(onZoomChange);
  onRenameGroupRef.current = onRenameGroup;
  onZoomChangeRef.current = onZoomChange;
  editingGroupRef.current = editingGroup?.id ?? null;
  const [localZoom, setLocalZoom] = useState(() => clampOrbitZoom(prefs.zoom ?? 1));
  const zoom = zoomProp === undefined ? localZoom : clampOrbitZoom(zoomProp);
  const changeZoom = useCallback((next: number) => { const clamped = clampOrbitZoom(next); if (zoomProp === undefined) setLocalZoom(clamped); onZoomChangeRef.current?.(clamped); }, [zoomProp]);
  const [frameView, setFrameView] = useState<OrbitFrameView>({ compact: false, content: { width: 0, height: 0 } });
  const viewRef = useRef(frameView);
  const stageRef = useRef<HTMLDivElement>(null), ringsRef = useRef<SVGGElement>(null), coreRef = useRef<HTMLDivElement>(null);
  const cardElsRef = useRef(new Map<string, HTMLElement>()), tetherElsRef = useRef(new Map<string, SVGLineElement>()), linkElsRef = useRef(new Map<string, SVGPathElement>());
  const hubElsRef = useRef(new Map<string, HTMLElement>()), hubTetherElsRef = useRef(new Map<string, SVGLineElement>()), tetherGroupRef = useRef(new Map<string, string>());
  const linkParentsRef = useRef(new Map<string, string>()), sizesRef = useRef(new Map<string, OrbitSize>()), fullSizesRef = useRef(new Map<string, OrbitSize>()), nodesSigRef = useRef("");
  const frameRef = useRef<OrbitFrame | null>(null), engineRef = useRef(engine), cardsRef = useRef(cards);
  const prefsRef = useRef(prefs), openIdRef = useRef(openId), hoveredRef = useRef<string | null>(null);
  const focusedRef = useRef<string | null>(null), draggingRef = useRef<string | null>(null), rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0), wakeRef = useRef<() => void>(() => {});
  const hiddenRef = useRef(typeof document !== "undefined" ? Boolean(document.hidden) : false), reducedRef = useRef(false);
  const observerRef = useRef<ResizeObserver | null>(null), observedElsRef = useRef(new Set<Element>()), onStageSizeRef = useRef(onStageSize);
  if (engineRef.current !== engine) { engineRef.current = engine; nodesSigRef.current = ""; }
  cardsRef.current = cards; prefsRef.current = prefs;
  openIdRef.current = openId; onStageSizeRef.current = onStageSize;
  const visibleCards = cards.filter((card) => !card.minimized), visibleIds = new Set(visibleCards.map((card) => card.id));
  const groupOrder: string[] = [];
  const groupCounts = new Map<string, number>();
  for (const card of visibleCards) {
    if (!card.groupId) continue;
    if (!groupCounts.has(card.groupId)) groupOrder.push(card.groupId);
    groupCounts.set(card.groupId, (groupCounts.get(card.groupId) ?? 0) + 1);
  }
  const useHubs = groupOrder.length >= 2;
  const visibleHubs = useHubs
    ? groupOrder.map((id, index) => {
      const rawName = groupNames?.[id];
      const name = rawName && rawName.trim() ? rawName.trim() : "Unnamed";
      const count = groupCounts.get(id) ?? 0;
      return { id, name, count, label: `${name} (${count})`, tone: hubToneFor(index, groupOrder.length) };
    })
    : [];
  const links = visibleCards.flatMap((card) => card.parentId && card.parentId !== card.id && visibleIds.has(card.parentId) ? [{ childId: card.id, parentId: card.parentId }] : []);
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const camera = useOrbitCamera({
    stageRef, contentSize: frameView.content, zoom,
    onZoomChange: changeZoom, resetToken: zoomResetToken, commandsRef: zoomCommandsRef,
  });
  const writeFrame = useCallback((frame: OrbitFrame) => writeOrbitFrame({
    frame, view: viewRef.current, frameRef, viewRef, setFrameView, cardElsRef, coreRef, hubElsRef,
    hubTetherElsRef, tetherElsRef, tetherGroupRef, linkElsRef, linkParentsRef, ringsRef,
  }), []);
  const syncNodes = useCallback(() => {
    const compact = viewRef.current.compact;
    const visible = cardsRef.current.filter((card) => !card.minimized);
    const visibleGroupIds = new Set<string>();
    for (const card of visible) if (card.groupId) visibleGroupIds.add(card.groupId);
    const passGroups = visibleGroupIds.size >= 2;
    const nodes: OrbitNode[] = visible.map((card) => {
      const measured = sizesRef.current.get(card.id);
      let size: OrbitSize;
      if (card.satellite) size = measured && measured.width > 0 && measured.height > 0 ? measured : SAT_SIZE;
      else if (compact) size = fullSizesRef.current.get(card.id) ?? MAIN_SIZE;
      else {
        size = measured && measured.width > 0 && measured.height > 0 ? measured : MAIN_SIZE;
        if (measured && measured.width > 0 && measured.height > 0) fullSizesRef.current.set(card.id, size);
      }
      return {
        id: card.id,
        parentId: card.parentId,
        satellite: card.satellite,
        size,
        ...(passGroups && card.groupId ? { groupId: card.groupId } : {}),
      };
    });
    const signature = nodes.map((node) => `${node.id}\u0001${node.parentId ?? ""}\u0001${node.groupId ?? ""}\u0001${node.satellite ? 1 : 0}\u0001${node.size.width}\u0001${node.size.height}`).join("\u0002");
    if (signature === nodesSigRef.current) return;
    nodesSigRef.current = signature;
    engineRef.current.setNodes(nodes);
  }, []);
  const setPausedAttr = useCallback((paused: boolean) => {
    const stage = stageRef.current;
    if (stage && stage.dataset.paused !== String(paused)) stage.dataset.paused = String(paused);
  }, []);
  const uiPaused = useCallback(() => reducedRef.current || hiddenRef.current || openIdRef.current !== null || editingGroupRef.current !== null || draggingRef.current !== null || hoveredRef.current !== null || focusedRef.current !== null || !prefsRef.current.running, []);
  const frameNow = useCallback(() => {
    writeFrame(engineRef.current.step(0, { moving: false, speed: prefsRef.current.speed }));
    setPausedAttr(uiPaused());
  }, [writeFrame, setPausedAttr, uiPaused]);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const collect = <T extends Element>(selector: string, attr: string) => new Map(Array.from(stage.querySelectorAll<T>(selector)).flatMap((element) => {
      const id = attr === "dataset" ? (element as unknown as HTMLElement).dataset.orbitCardId : element.getAttribute(attr);
      return id ? [[id, element] as const] : [];
    }));
    const cardMap = collect<HTMLElement>("[data-orbit-card-id]", "dataset");
    cardElsRef.current = cardMap;
    hubElsRef.current = collect<HTMLElement>("[data-orbit-hub]", "data-orbit-hub");
    hubTetherElsRef.current = collect<SVGLineElement>("[data-orbit-hub-tether]", "data-orbit-hub-tether");
    tetherElsRef.current = collect<SVGLineElement>("[data-orbit-tether]", "data-orbit-tether");
    tetherGroupRef.current = new Map(useHubs ? visibleCards.filter((card) => !card.satellite && card.groupId).map((card) => [card.id, card.groupId!]) : []);
    linkElsRef.current = collect<SVGPathElement>("[data-orbit-link]", "data-orbit-link");
    linkParentsRef.current = new Map(links.map((link) => [link.childId, link.parentId]));
    const observer = observerRef.current;
    const nextObserved = new Set<Element>();
    for (const [id, element] of cardMap) {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      if (width > 0 && height > 0) {
        const previous = sizesRef.current.get(id);
        if (!previous || previous.width !== width || previous.height !== height) sizesRef.current.set(id, { width, height });
        const card = cardsRef.current.find((item) => item.id === id);
        if (card && !card.satellite && !viewRef.current.compact) fullSizesRef.current.set(id, { width, height });
      }
      if (observer) { observer.observe(element); nextObserved.add(element); }
    }
    for (const element of observedElsRef.current) if (!nextObserved.has(element)) observer?.unobserve(element);
    observedElsRef.current = nextObserved;
    syncNodes();
    frameNow();
    wakeRef.current();
  });
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        const id = element.dataset.orbitCardId;
        if (!id) continue;
        const width = element.offsetWidth;
        const height = element.offsetHeight;
        if (width <= 0 || height <= 0) continue;
        const previous = sizesRef.current.get(id);
        if (!previous || previous.width !== width || previous.height !== height) {
          sizesRef.current.set(id, { width, height });
          const card = cardsRef.current.find((item) => item.id === id);
          if (card && !card.satellite && !viewRef.current.compact) fullSizesRef.current.set(id, { width, height });
          changed = true;
        }
      }
      if (!changed) return;
      syncNodes();
      frameNow();
    });
    observerRef.current = observer;
    for (const element of cardElsRef.current.values()) observer.observe(element);
    observedElsRef.current = new Set(cardElsRef.current.values());
    return () => {
      observer.disconnect();
      observerRef.current = null;
      observedElsRef.current.clear();
    };
  }, [syncNodes, frameNow]);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let lastWidth = 0;
    let lastHeight = 0;
    const apply = () => {
      const rect = stage.getBoundingClientRect();
      const width = stage.clientWidth || rect.width;
      const height = stage.clientHeight || rect.height;
      if (width <= 0 || height <= 0 || (width === lastWidth && height === lastHeight)) return;
      lastWidth = width;
      lastHeight = height;
      engineRef.current.setStage({ width, height });
      onStageSizeRef.current?.({ width, height });
      frameNow();
      wakeRef.current();
    };
    apply();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    observer?.observe(stage);
    window.addEventListener("resize", apply);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", apply);
    };
  }, [frameNow, engine]);
  useEffect(() => {
    hiddenRef.current = typeof document !== "undefined" ? Boolean(document.hidden) : false;
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    reducedRef.current = Boolean(media?.matches);
    const shouldRun = () => {
      if (reducedRef.current || hiddenRef.current) return false;
      if (draggingRef.current !== null || engineRef.current.settling()) return true;
      return !uiPaused();
    };
    const advance = (dt: number) => {
      const reduced = reducedRef.current, hidden = hiddenRef.current, dragging = draggingRef.current !== null;
      const pausedNow = uiPaused(), settling = engineRef.current.settling(), speed = prefsRef.current.speed;
      if (reduced && settling) {
        let frame = engineRef.current.step(60, { moving: false, speed });
        for (let index = 0; index < 4 && engineRef.current.settling(); index += 1) frame = engineRef.current.step(60, { moving: false, speed });
        writeFrame(frame);
      } else {
        const stepDt = !reduced && !hidden && dt > 0 && (dragging || settling || !pausedNow) ? dt : 0;
        writeFrame(engineRef.current.step(stepDt, { moving: !pausedNow, speed }));
      }
      setPausedAttr(pausedNow);
    };
    const cancel = () => { if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; } };
    const schedule = () => {
      if (rafRef.current !== null || !shouldRun()) return;
      lastFrameRef.current = performance.now();
      rafRef.current = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      rafRef.current = null;
      const dt = Math.min(Math.max((now - lastFrameRef.current) / 1000, 0), 0.1);
      lastFrameRef.current = now;
      advance(dt);
      if (shouldRun()) schedule();
    };
    wakeRef.current = () => { if (shouldRun()) schedule(); else { cancel(); advance(0); } };
    const onVisibility = () => {
      hiddenRef.current = Boolean(document.hidden);
      if (hiddenRef.current) { cancel(); setPausedAttr(true); } else wakeRef.current();
    };
    const onMedia = (event: MediaQueryListEvent) => { reducedRef.current = event.matches; wakeRef.current(); };
    document.addEventListener("visibilitychange", onVisibility);
    media?.addEventListener?.("change", onMedia);
    setPausedAttr(uiPaused());
    wakeRef.current();
    return () => {
      if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
      document.removeEventListener("visibilitychange", onVisibility);
      media?.removeEventListener?.("change", onMedia);
      wakeRef.current = () => {};
    };
  }, [writeFrame, setPausedAttr, uiPaused]);
  useEffect(() => {
    if (!openId) return;
    hoveredRef.current = null; setHoveredId(null);
    focusedRef.current = null; setFocusedId(null);
    if (editingGroupRef.current !== null) { editingGroupRef.current = null; setEditingGroup(null); }
  }, [openId]);
  useEffect(() => {
    const hovered = hoveredRef.current;
    if (hovered && !cards.some((card) => !card.minimized && card.id === hovered)) { hoveredRef.current = null; setHoveredId(null); }
    const focused = focusedRef.current;
    if (focused && (openId || !cards.some((card) => !card.minimized && card.id === focused))) { focusedRef.current = null; setFocusedId(null); }
  }, [cards, openId]);
  useEffect(() => { wakeRef.current(); }, [openId, prefs.running, prefs.speed, editingGroup]);
  useEffect(() => {
    hoveredRef.current = null; setHoveredId(null);
    focusedRef.current = null; setFocusedId(null);
    if (editingGroupRef.current !== null) { editingGroupRef.current = null; setEditingGroup(null); }
  }, [engine]);
  const visibleHubIdsKey = visibleHubs.map((hub) => hub.id).join("\u0001");
  useEffect(() => {
    const id = editingGroupRef.current;
    if (!id) return;
    if (!visibleHubs.some((hub) => hub.id === id)) {
      editingGroupRef.current = null;
      returnFocusGroupIdRef.current = null;
      setEditingGroup(null);
    }
  }, [visibleHubIdsKey]);
  useLayoutEffect(() => {
    if (editingGroup !== null || !returnFocusGroupIdRef.current) return;
    const targetId = returnFocusGroupIdRef.current;
    returnFocusGroupIdRef.current = null;
    const btn = stageRef.current?.querySelector<HTMLButtonElement>(`[data-orbit-hub="${CSS.escape ? CSS.escape(targetId) : targetId}"] button.orbit-hub-label`);
    btn?.focus();
  }, [editingGroup]);
  const handleStartGroupRename = useCallback((groupId: string, initialName: string) => {
    if (!onRenameGroupRef.current || openIdRef.current !== null) return;
    const frame = frameRef.current, rect = computeHubRenameRect(frame?.hubs?.[groupId], frame, stageRef.current, camera.getOrigin());
    editingGroupRef.current = groupId; setEditingGroup({ id: groupId, initialName, ...rect }); setPausedAttr(true); wakeRef.current();
  }, [camera.getOrigin, setPausedAttr]);
  const editingId = editingGroup?.id ?? null;
  useLayoutEffect(() => {
    if (!editingId) return;
    const frame = frameRef.current;
    const rect = computeHubRenameRect(frame?.hubs?.[editingId], frame, stageRef.current, camera.getOrigin());
    setEditingGroup((current) => {
      if (!current || current.id !== editingId) return current;
      if (Math.abs(current.left - rect.left) < 0.01 && Math.abs(current.top - rect.top) < 0.01 && Math.abs(current.width - rect.width) < 0.01) return current;
      return { ...current, ...rect };
    });
  }, [editingId, zoom, frameView.content.width, frameView.content.height, camera.getOrigin]);
  const handleSaveGroupRename = useCallback((groupId: string, name: string, returnFocus: boolean) => {
    editingGroupRef.current = null;
    if (returnFocus) returnFocusGroupIdRef.current = groupId;
    setEditingGroup(null);
    onRenameGroupRef.current?.(groupId, name);
  }, []);
  const handleCancelGroupRename = useCallback((groupId: string, returnFocus: boolean) => {
    editingGroupRef.current = null;
    if (returnFocus) returnFocusGroupIdRef.current = groupId;
    setEditingGroup(null);
  }, []);
  const handleHoverChange = useCallback((id: string, hovered: boolean) => {
    if (hovered) { hoveredRef.current = id; setHoveredId(id); }
    else if (hoveredRef.current === id) { hoveredRef.current = null; setHoveredId(null); }
    wakeRef.current();
  }, []);
  const handleFocusChange = useCallback((id: string, focused: boolean) => {
    if (focused) { focusedRef.current = id; setFocusedId(id); }
    else if (focusedRef.current === id) { focusedRef.current = null; setFocusedId(null); }
    wakeRef.current();
  }, []);
  const { draggingId, handleCardPointerDown, handleCardPointerMove, handleCardPointerUp, handleCardPointerCancel, handleOpen } = useOrbitDrag({
    cards, engineRef, stageRef, frameRef, sizesRef, prefsRef, reducedRef, draggingRef, wakeRef, writeFrame, onOpen, mainSize: MAIN_SIZE, satSize: SAT_SIZE, zoomRef: camera.zoomRef,
  });
  const focusId = draggingId ?? hoveredId ?? focusedId;
  const related = new Set<string>();
  const relatedGroups = new Set<string>();
  if (focusId) {
    related.add(focusId);
    for (const card of cards) {
      if (card.id === focusId && card.parentId) related.add(card.parentId);
      if (card.parentId === focusId) related.add(card.id);
    }
    if (useHubs) {
      for (const id of related) {
        const groupId = cardsById.get(id)?.groupId;
        if (groupId) relatedGroups.add(groupId);
      }
    }
  }
  const hasSatellites = visibleCards.some((card) => card.satellite);
  const contentStyle = {
    ...(frameView.content.width > 0 ? { width: frameView.content.width, height: frameView.content.height } : {}),
    transform: `translate(${camera.pan.x.toFixed(3)}px, ${camera.pan.y.toFixed(3)}px) scale(${zoom})`,
  };
  const viewportStyle = frameView.content.width > 0
    ? { width: frameView.content.width * zoom, height: frameView.content.height * zoom }
    : undefined;
  return <div ref={stageRef} className="orbit-stage" tabIndex={-1}>
    <div ref={camera.scrollRef} className="orbit-stage-scroll">
      <div className="orbit-stage-viewport" style={viewportStyle}>
      <div className="orbit-stage-content" style={contentStyle}>
    <svg className="orbit-stage-svg" aria-hidden="true">
      <defs>
        <marker id="dep-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path className="orbit-arrow" d="M 0 1.5 L 9 5 L 0 8.5 z" /></marker>
        <marker id="dep-arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path className="orbit-arrow is-active" d="M 0 1.5 L 9 5 L 0 8.5 z" /></marker>
      </defs>
      <g ref={ringsRef} />
      <g>
        {visibleHubs.map((hub) => {
          const active = Boolean(focusId && relatedGroups.has(hub.id));
          const dimmed = Boolean(focusId && !relatedGroups.has(hub.id));
          const className = "orbit-tether orbit-hub-tether" + (active ? " is-active" : "") + (dimmed ? " is-dimmed" : "");
          return <line key={hub.id} className={className} data-orbit-hub-tether={hub.id} data-hub-tone={hub.tone} style={{ visibility: "hidden" }} />;
        })}
      </g>
      <g>
        {visibleCards.filter((card) => !card.satellite).map((card) => {
          const active = Boolean(focusId && focusId === card.id);
          const dimmed = Boolean(focusId && !related.has(card.id));
          const className = "orbit-tether" + (card.status === "waiting" ? " is-waiting" : "") + (active ? " is-active" : "") + (dimmed ? " is-dimmed" : "");
          return <line key={card.id} className={className} data-orbit-tether={card.id} />;
        })}
      </g>
      <g>
        {links.map((link) => {
          const linked = Boolean(focusId && (link.childId === focusId || link.parentId === focusId));
          const dimmed = Boolean(focusId && !linked);
          const card = cardsById.get(link.childId);
          const className = "orbit-link" + (card?.satellite ? " is-satellite" : "") + (linked ? " is-active" : "") + (dimmed ? " is-dimmed" : "");
          return <path key={link.childId} className={className} data-orbit-link={link.childId} markerEnd={linked ? "url(#dep-arrow-active)" : "url(#dep-arrow)"} />;
        })}
      </g>
    </svg>
    <div ref={coreRef} className="orbit-core-wrap">
      <div className={"orbit-core-inner" + (hasSatellites ? " is-compact" : "")}>
        <div className="orbit-core-stack">
          <div className="orbit-core-halo" aria-hidden="true" />
          <div className="orbit-core-ring" aria-hidden="true" />
          <div className="orbit-core-orb" aria-hidden="true"><span className="orbit-core-pupil" /></div>
        </div>
        <div className="orbit-core-badge"><span className="orbit-core-badge-dot" aria-hidden="true" /><span>System active</span></div>
      </div>
    </div>
    {visibleHubs.map((hub) => {
      const dimmed = Boolean(focusId && !relatedGroups.has(hub.id));
      const blockedUngrouped = hub.id === (ungroupedGroupId ?? ORBIT_UNGROUPED_ID) || hub.id === "";
      const renamable = Boolean(onRenameGroup) && !blockedUngrouped;
      return <div
        key={hub.id}
        className={"orbit-hub-wrap" + (dimmed ? " is-dimmed" : "")}
        data-orbit-hub={hub.id}
        data-hub-tone={hub.tone}
        style={{ visibility: "hidden" }}
      >
        <div className="orbit-hub-orb" aria-hidden="true"><span className="orbit-hub-pupil" /></div>
        <OrbitHubLabel id={hub.id} name={hub.name} count={hub.count} label={hub.label} renamable={renamable} editing={editingGroup?.id === hub.id} onStartRename={handleStartGroupRename} />
      </div>;
    })}
    {visibleCards.map((card) => {
      const parentName = card.parentName ?? (card.parentId ? cardsById.get(card.parentId)?.name : undefined);
      return <OrbitCard key={card.id} card={card} parentName={parentName} dimmed={Boolean(focusId && !related.has(card.id))} dragging={draggingId === card.id} compact={frameView.compact} onHoverChange={handleHoverChange} onFocusChange={handleFocusChange} onOpen={handleOpen} onMinimize={onMinimize} onChoice={onChoice} onMenu={onCardMenu} onPointerDown={handleCardPointerDown} onPointerMove={handleCardPointerMove} onPointerUp={handleCardPointerUp} onPointerCancel={handleCardPointerCancel} />;
    })}
      </div>
      </div>
    </div>
    {editingGroup && <OrbitHubRenameOverlay
      key={editingGroup.id}
      groupId={editingGroup.id}
      initialName={editingGroup.initialName}
      left={editingGroup.left}
      top={editingGroup.top}
      width={editingGroup.width}
      onSave={handleSaveGroupRename}
      onCancel={handleCancelGroupRename}
    />}
    {controls}
  </div>;
}
