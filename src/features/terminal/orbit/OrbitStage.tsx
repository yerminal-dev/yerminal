import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { OrbitCardData, OrbitChoice, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitPrefs, OrbitSize } from "./orbitTypes";
import { OrbitCard } from "./OrbitCard";
import { linkPath } from "./orbitLinks";
const MAIN_SIZE: OrbitSize = { width: 224, height: 140 };
const SAT_SIZE: OrbitSize = { width: 164, height: 70 };
/** Vertical offset from hub box centre (84px tall) to the 46px orb centre at scale 1. */
const HUB_ORB_OFFSET_Y = 13;
type Props = {
  cards: readonly OrbitCardData[];
  groupNames?: Readonly<Record<string, string>>;
  engine: OrbitEngine;
  prefs: OrbitPrefs;
  openId: string | null;
  onOpen(id: string): void;
  onChoice(id: string, choice: OrbitChoice): void;
  onCardMenu(id: string, event: ReactMouseEvent): void;
  onMinimize(id: string): void;
  onStageSize?(size: OrbitSize): void;
  controls?: ReactNode;
};
type DragSession = { id: string; pointerId: number; startX: number; startY: number; startPoint: OrbitPoint; el: HTMLElement; moved: boolean };
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
function hubToneFor(index: number, total: number): number {
  const tone = index % 4;
  return total > 4 && index === total - 1 && tone === 0 ? 2 : tone;
}
export function OrbitStage({ cards, groupNames, engine, prefs, openId, onOpen, onChoice, onCardMenu, onMinimize, onStageSize, controls }: Props) {
  const [hoveredId, setHoveredId] = useState<string | null>(null), [focusedId, setFocusedId] = useState<string | null>(null), [draggingId, setDraggingId] = useState<string | null>(null);
  const [frameView, setFrameView] = useState<{ compact: boolean; content: OrbitSize }>({ compact: false, content: { width: 0, height: 0 } });
  const viewRef = useRef(frameView);
  const stageRef = useRef<HTMLDivElement>(null), ringsRef = useRef<SVGGElement>(null), coreRef = useRef<HTMLDivElement>(null);
  const cardElsRef = useRef(new Map<string, HTMLElement>()), tetherElsRef = useRef(new Map<string, SVGLineElement>()), linkElsRef = useRef(new Map<string, SVGPathElement>());
  const hubElsRef = useRef(new Map<string, HTMLElement>()), hubTetherElsRef = useRef(new Map<string, SVGLineElement>()), tetherGroupRef = useRef(new Map<string, string>());
  const linkParentsRef = useRef(new Map<string, string>()), sizesRef = useRef(new Map<string, OrbitSize>()), fullSizesRef = useRef(new Map<string, OrbitSize>()), nodesSigRef = useRef("");
  const frameRef = useRef<OrbitFrame | null>(null), engineRef = useRef(engine), cardsRef = useRef(cards);
  const prefsRef = useRef(prefs), openIdRef = useRef(openId), hoveredRef = useRef<string | null>(null);
  const focusedRef = useRef<string | null>(null), draggingRef = useRef<string | null>(null), rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0), wakeRef = useRef<() => void>(() => {}), dragRef = useRef<DragSession | null>(null);
  const suppressClickIdRef = useRef<string | null>(null), hiddenRef = useRef(typeof document !== "undefined" ? Boolean(document.hidden) : false), reducedRef = useRef(false);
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
  const writeFrame = useCallback((frame: OrbitFrame) => {
    frameRef.current = frame;
    const view = viewRef.current;
    if (frame.compact !== view.compact || frame.content.width !== view.content.width || frame.content.height !== view.content.height) {
      const next = { compact: frame.compact, content: frame.content };
      viewRef.current = next;
      setFrameView(next);
    }
    const scale = frame.scale.toFixed(3);
    const hubs = frame.hubs;
    for (const [id, element] of cardElsRef.current) {
      const point = frame.points[id];
      if (point) {
        element.style.transform = `translate3d(${point.x.toFixed(2)}px, ${point.y.toFixed(2)}px, 0) translate(-50%, -50%) scale(${scale})`;
        if (element.style.getPropertyValue("--orbit-scale") !== scale) {
          element.style.setProperty("--orbit-scale", scale);
          element.style.setProperty("--orbit-hit", `${(24 / frame.scale).toFixed(2)}px`);
        }
      }
    }
    if (coreRef.current) coreRef.current.style.transform = `translate3d(${frame.core.x.toFixed(2)}px, ${frame.core.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
    for (const [groupId, element] of hubElsRef.current) {
      const point = hubs?.[groupId];
      if (point) {
        element.style.visibility = "";
        element.style.transform = `translate3d(${point.x.toFixed(2)}px, ${point.y.toFixed(2)}px, 0) translate(-50%, -50%) scale(${scale})`;
      } else {
        element.style.visibility = "hidden";
        element.style.transform = "translate3d(-9999px, -9999px, 0) translate(-50%, -50%)";
      }
    }
    for (const [groupId, line] of hubTetherElsRef.current) {
      const point = hubs?.[groupId];
      if (point) {
        line.style.visibility = "";
        line.setAttribute("x1", frame.core.x.toFixed(2));
        line.setAttribute("y1", frame.core.y.toFixed(2));
        line.setAttribute("x2", point.x.toFixed(2));
        line.setAttribute("y2", (point.y - HUB_ORB_OFFSET_Y * frame.scale).toFixed(2));
      } else {
        line.style.visibility = "hidden";
      }
    }
    for (const [id, line] of tetherElsRef.current) {
      const point = frame.points[id];
      if (!point) continue;
      const groupId = tetherGroupRef.current.get(id);
      const hub = groupId ? hubs?.[groupId] : undefined;
      const anchor = hub ? { x: hub.x, y: hub.y - HUB_ORB_OFFSET_Y * frame.scale } : frame.core;
      line.setAttribute("x1", anchor.x.toFixed(2));
      line.setAttribute("y1", anchor.y.toFixed(2));
      line.setAttribute("x2", point.x.toFixed(2));
      line.setAttribute("y2", point.y.toFixed(2));
    }
    for (const [childId, path] of linkElsRef.current) {
      const parentId = linkParentsRef.current.get(childId);
      const from = frame.points[childId];
      const to = parentId ? frame.points[parentId] : undefined;
      if (from && to) path.setAttribute("d", linkPath(from, to));
    }
    const rings = ringsRef.current;
    if (!rings) return;
    while (rings.childElementCount < frame.rings.length) {
      const ellipse = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
      ellipse.setAttribute("class", "orbit-ring");
      rings.appendChild(ellipse);
    }
    while (rings.childElementCount > frame.rings.length) rings.lastElementChild?.remove();
    frame.rings.forEach((ring, index) => {
      const ellipse = rings.children[index] as SVGEllipseElement | undefined;
      if (!ellipse) return;
      ellipse.setAttribute("cx", frame.core.x.toFixed(2));
      ellipse.setAttribute("cy", frame.core.y.toFixed(2));
      ellipse.setAttribute("rx", ring.rx.toFixed(2));
      ellipse.setAttribute("ry", ring.ry.toFixed(2));
    });
  }, []);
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
  const uiPaused = useCallback(() => reducedRef.current || hiddenRef.current || openIdRef.current !== null || draggingRef.current !== null || hoveredRef.current !== null || focusedRef.current !== null || !prefsRef.current.running, []);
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
  }, [openId]);
  useEffect(() => {
    const hovered = hoveredRef.current;
    if (hovered && !cards.some((card) => !card.minimized && card.id === hovered)) { hoveredRef.current = null; setHoveredId(null); }
    const focused = focusedRef.current;
    if (focused && (openId || !cards.some((card) => !card.minimized && card.id === focused))) { focusedRef.current = null; setFocusedId(null); }
  }, [cards, openId]);
  useEffect(() => { wakeRef.current(); }, [openId, prefs.running, prefs.speed]);
  useEffect(() => { hoveredRef.current = null; setHoveredId(null); focusedRef.current = null; setFocusedId(null); }, [engine]);
  useEffect(() => {
    if (!draggingId) return;
    const card = cards.find((item) => item.id === draggingId);
    if (card && !card.minimized) return;
    dragRef.current = null;
    draggingRef.current = null;
    setDraggingId(null);
    engineRef.current.setDrag(null);
  }, [cards, draggingId]);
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
  const handleCardPointerDown = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button")) return;
    const point = frameRef.current?.points[card.id];
    if (!point) return;
    const element = event.currentTarget;
    dragRef.current = { id: card.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startPoint: point, el: element, moved: false };
    try { element.setPointerCapture(event.pointerId); } catch { /* optional */ }
  }, []);
  const handleCardPointerMove = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current;
    if (!session || session.id !== card.id || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;
    if (!session.moved && Math.hypot(dx, dy) < 6) return;
    if (!session.moved) {
      session.moved = true;
      draggingRef.current = card.id;
      setDraggingId(card.id);
    }
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const measured = sizesRef.current.get(card.id) ?? (card.satellite ? SAT_SIZE : MAIN_SIZE);
    const scale = frameRef.current?.scale ?? 1;
    const width = frameRef.current?.content.width || rect.width;
    const height = frameRef.current?.content.height || rect.height;
    const padX = Math.min(width / 2, (measured.width * scale) / 2);
    const padY = Math.min(height / 2, (measured.height * scale) / 2);
    const x = clamp(session.startPoint.x + dx, padX, Math.max(padX, width - padX));
    const y = clamp(session.startPoint.y + dy, padY, Math.max(padY, height - padY));
    engineRef.current.setDrag({ id: card.id, point: { x, y } });
    wakeRef.current();
  }, []);
  const finishDrag = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current;
    if (!session || session.id !== card.id || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try { if (session.el.hasPointerCapture(event.pointerId)) session.el.releasePointerCapture(event.pointerId); } catch { /* optional */ }
    if (!session.moved) return;
    engineRef.current.setDrag(null);
    draggingRef.current = null;
    setDraggingId(null);
    if (reducedRef.current) writeFrame(engineRef.current.step(60, { moving: false, speed: prefsRef.current.speed }));
    suppressClickIdRef.current = card.id;
    window.setTimeout(() => { if (suppressClickIdRef.current === card.id) suppressClickIdRef.current = null; }, 0);
    wakeRef.current();
  }, []);
  const handleCardPointerUp = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => finishDrag(card, event), [finishDrag]);
  const handleCardPointerCancel = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => finishDrag(card, event), [finishDrag]);
  const handleOpen = useCallback((id: string) => {
    if (suppressClickIdRef.current !== null) {
      const suppressed = suppressClickIdRef.current;
      suppressClickIdRef.current = null;
      if (suppressed === id) return;
    }
    onOpen(id);
  }, [onOpen]);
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
  return <div ref={stageRef} className="orbit-stage" tabIndex={-1}>
    <div className="orbit-stage-scroll">
      <div className="orbit-stage-content" style={frameView.content.width > 0 ? { width: frameView.content.width, height: frameView.content.height } : undefined}>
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
      return <div
        key={hub.id}
        className={"orbit-hub-wrap" + (dimmed ? " is-dimmed" : "")}
        data-orbit-hub={hub.id}
        data-hub-tone={hub.tone}
        style={{ visibility: "hidden" }}
      >
        <div className="orbit-hub-orb" aria-hidden="true"><span className="orbit-hub-pupil" /></div>
        <div className="orbit-hub-label" title={hub.label}>
          <span className="orbit-hub-dot" aria-hidden="true" />
          <span className="orbit-hub-name">{hub.label}</span>
        </div>
      </div>;
    })}
    {visibleCards.map((card) => {
      const parentName = card.parentName ?? (card.parentId ? cardsById.get(card.parentId)?.name : undefined);
      return <OrbitCard key={card.id} card={card} parentName={parentName} dimmed={Boolean(focusId && !related.has(card.id))} dragging={draggingId === card.id} compact={frameView.compact} onHoverChange={handleHoverChange} onFocusChange={handleFocusChange} onOpen={handleOpen} onMinimize={onMinimize} onChoice={onChoice} onMenu={onCardMenu} onPointerDown={handleCardPointerDown} onPointerMove={handleCardPointerMove} onPointerUp={handleCardPointerUp} onPointerCancel={handleCardPointerCancel} />;
    })}
      </div>
    </div>
    {controls}
  </div>;
}
