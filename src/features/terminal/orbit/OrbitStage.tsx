import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { OrbitCardData, OrbitChoice, OrbitEngine, OrbitFrame, OrbitNode, OrbitPoint, OrbitPrefs, OrbitSize } from "./orbitTypes";
import { OrbitCard } from "./OrbitCard";
import { linkPath } from "./orbitLinks";

const MAIN_SIZE: OrbitSize = { width: 224, height: 140 };
const SAT_SIZE: OrbitSize = { width: 164, height: 70 };

type Props = {
  cards: readonly OrbitCardData[];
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

export function OrbitStage({ cards, engine, prefs, openId, onOpen, onChoice, onCardMenu, onMinimize, onStageSize, controls }: Props) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const ringsRef = useRef<SVGGElement>(null);
  const coreRef = useRef<HTMLDivElement>(null);
  const cardElsRef = useRef(new Map<string, HTMLElement>());
  const tetherElsRef = useRef(new Map<string, SVGLineElement>());
  const linkElsRef = useRef(new Map<string, SVGPathElement>());
  const linkParentsRef = useRef(new Map<string, string>());
  const sizesRef = useRef(new Map<string, OrbitSize>());
  const nodesSigRef = useRef("");
  const frameRef = useRef<OrbitFrame | null>(null);
  const engineRef = useRef(engine);
  const cardsRef = useRef(cards);
  const prefsRef = useRef(prefs);
  const openIdRef = useRef(openId);
  const hoveredRef = useRef<string | null>(null);
  const draggingRef = useRef<string | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickIdRef = useRef<string | null>(null);
  const hiddenRef = useRef(typeof document !== "undefined" ? Boolean(document.hidden) : false);
  const reducedRef = useRef(false);
  const observerRef = useRef<ResizeObserver | null>(null);
  const observedElsRef = useRef(new Set<Element>());
  const onStageSizeRef = useRef(onStageSize);
  if (engineRef.current !== engine) {
    engineRef.current = engine;
    nodesSigRef.current = "";
  }
  cardsRef.current = cards;
  prefsRef.current = prefs;
  openIdRef.current = openId;
  onStageSizeRef.current = onStageSize;

  const visibleCards = cards.filter((card) => !card.minimized);
  const visibleIds = new Set(visibleCards.map((card) => card.id));
  const links = visibleCards.flatMap((card) => card.parentId && card.parentId !== card.id && visibleIds.has(card.parentId) ? [{ childId: card.id, parentId: card.parentId }] : []);
  const cardsById = new Map(cards.map((card) => [card.id, card]));

  const writeFrame = useCallback((frame: OrbitFrame) => {
    frameRef.current = frame;
    const scale = frame.scale.toFixed(3);
    for (const [id, element] of cardElsRef.current) {
      const point = frame.points[id];
      if (point) element.style.transform = `translate3d(${point.x.toFixed(2)}px, ${point.y.toFixed(2)}px, 0) translate(-50%, -50%) scale(${scale})`;
    }
    if (coreRef.current) coreRef.current.style.transform = `translate3d(${frame.core.x.toFixed(2)}px, ${frame.core.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
    for (const [id, line] of tetherElsRef.current) {
      const point = frame.points[id];
      if (!point) continue;
      line.setAttribute("x1", frame.core.x.toFixed(2));
      line.setAttribute("y1", frame.core.y.toFixed(2));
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
      ellipse.setAttribute("fill", "none");
      ellipse.setAttribute("stroke", "rgba(253, 186, 116, 0.18)");
      ellipse.setAttribute("stroke-width", "1.2");
      ellipse.setAttribute("stroke-dasharray", "6 8");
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
    const nodes: OrbitNode[] = cardsRef.current.filter((card) => !card.minimized).map((card) => {
      const measured = sizesRef.current.get(card.id);
      const size = measured && measured.width > 0 && measured.height > 0 ? measured : (card.satellite ? SAT_SIZE : MAIN_SIZE);
      return { id: card.id, parentId: card.parentId, satellite: card.satellite, size };
    });
    const signature = nodes.map((node) => `${node.id}\u0001${node.parentId ?? ""}\u0001${node.satellite ? 1 : 0}\u0001${node.size.width}\u0001${node.size.height}`).join("\u0002");
    if (signature === nodesSigRef.current) return;
    nodesSigRef.current = signature;
    engineRef.current.setNodes(nodes);
  }, []);

  const frameNow = useCallback(() => {
    writeFrame(engineRef.current.step(0, { moving: false, speed: prefsRef.current.speed }));
  }, [writeFrame]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const cardMap = new Map<string, HTMLElement>();
    stage.querySelectorAll<HTMLElement>("[data-orbit-card-id]").forEach((element) => {
      const id = element.dataset.orbitCardId;
      if (id) cardMap.set(id, element);
    });
    cardElsRef.current = cardMap;
    const tetherMap = new Map<string, SVGLineElement>();
    stage.querySelectorAll<SVGLineElement>("[data-orbit-tether]").forEach((element) => {
      const id = element.getAttribute("data-orbit-tether");
      if (id) tetherMap.set(id, element);
    });
    tetherElsRef.current = tetherMap;
    const linkMap = new Map<string, SVGPathElement>();
    stage.querySelectorAll<SVGPathElement>("[data-orbit-link]").forEach((element) => {
      const id = element.getAttribute("data-orbit-link");
      if (id) linkMap.set(id, element);
    });
    linkElsRef.current = linkMap;
    linkParentsRef.current = new Map(links.map((link) => [link.childId, link.parentId]));
    const observer = observerRef.current;
    const nextObserved = new Set<Element>();
    for (const [id, element] of cardMap) {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      if (width > 0 && height > 0) {
        const previous = sizesRef.current.get(id);
        if (!previous || previous.width !== width || previous.height !== height) sizesRef.current.set(id, { width, height });
      }
      if (observer) {
        observer.observe(element);
        nextObserved.add(element);
      }
    }
    for (const element of observedElsRef.current) if (!nextObserved.has(element)) observer?.unobserve(element);
    observedElsRef.current = nextObserved;
    syncNodes();
    frameNow();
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
    const onVisibility = () => { hiddenRef.current = Boolean(document.hidden); };
    document.addEventListener("visibilitychange", onVisibility);
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    reducedRef.current = Boolean(media?.matches);
    const onMedia = (event: MediaQueryListEvent) => { reducedRef.current = event.matches; };
    media?.addEventListener?.("change", onMedia);
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      const reduced = reducedRef.current;
      const hidden = hiddenRef.current;
      const open = openIdRef.current !== null;
      const dragging = draggingRef.current !== null;
      const hovered = hoveredRef.current !== null;
      const currentPrefs = prefsRef.current;
      const moving = currentPrefs.running && !reduced && !hidden && !open && !dragging && !hovered;
      const canAdvance = !reduced && !hidden && !open;
      const dtParam = canAdvance && (dragging || moving || engineRef.current.settling()) ? dt : 0;
      const paused = reduced || hidden || open || dragging || hovered || !currentPrefs.running;
      if (stageRef.current && stageRef.current.dataset.paused !== String(paused)) stageRef.current.dataset.paused = String(paused);
      writeFrame(engineRef.current.step(dtParam, { moving, speed: currentPrefs.speed }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      media?.removeEventListener?.("change", onMedia);
    };
  }, [writeFrame]);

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
    if (hovered) {
      hoveredRef.current = id;
      setHoveredId(id);
    } else if (hoveredRef.current === id) {
      hoveredRef.current = null;
      setHoveredId(null);
    }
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
    const padX = Math.min(rect.width / 2, (measured.width * scale) / 2);
    const padY = Math.min(rect.height / 2, (measured.height * scale) / 2);
    const x = clamp(session.startPoint.x + dx, padX, Math.max(padX, rect.width - padX));
    const y = clamp(session.startPoint.y + dy, padY, Math.max(padY, rect.height - padY));
    engineRef.current.setDrag({ id: card.id, point: { x, y } });
  }, []);

  const finishDrag = useCallback((card: OrbitCardData, event: ReactPointerEvent<HTMLElement>) => {
    const session = dragRef.current;
    if (!session || session.id !== card.id || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (session.el.hasPointerCapture(event.pointerId)) session.el.releasePointerCapture(event.pointerId);
    } catch { /* optional */ }
    if (!session.moved) return;
    engineRef.current.setDrag(null);
    draggingRef.current = null;
    setDraggingId(null);
    suppressClickIdRef.current = card.id;
    window.setTimeout(() => { if (suppressClickIdRef.current === card.id) suppressClickIdRef.current = null; }, 0);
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

  const focusId = draggingId ?? hoveredId;
  const related = new Set<string>();
  if (focusId) {
    related.add(focusId);
    for (const card of cards) {
      if (card.id === focusId && card.parentId) related.add(card.parentId);
      if (card.parentId === focusId) related.add(card.id);
    }
  }
  const hasSatellites = visibleCards.some((card) => card.satellite);

  return <div ref={stageRef} className="orbit-stage">
    <svg className="orbit-stage-svg" aria-hidden="true">
      <defs>
        <marker id="dep-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#38BDF8" /></marker>
        <marker id="dep-arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#7DD3FC" /></marker>
      </defs>
      <g ref={ringsRef} />
      <g>
        {visibleCards.filter((card) => !card.satellite).map((card) => <line key={card.id} className="orbit-tether" data-orbit-tether={card.id} stroke={card.status === "waiting" ? "#FBBF24" : "#FDBA74"} strokeOpacity={card.status === "waiting" ? 0.62 : 0.26} strokeWidth="1.2" />)}
      </g>
      <g>
        {links.map((link) => {
          const linked = Boolean(focusId && (link.childId === focusId || link.parentId === focusId));
          const card = cardsById.get(link.childId);
          return <path key={link.childId} data-orbit-link={link.childId} fill="none" stroke={linked ? "#7DD3FC" : "#38BDF8"} strokeOpacity={!focusId ? 0.52 : linked ? 0.95 : 0.16} strokeWidth={!focusId ? 1.6 : linked ? 2.4 : 1.2} strokeDasharray={card?.satellite ? "4 3" : "5 5"} markerEnd={linked ? "url(#dep-arrow-active)" : "url(#dep-arrow)"} />;
        })}
      </g>
    </svg>
    {controls}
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
    {visibleCards.map((card) => {
      const parentName = card.parentName ?? (card.parentId ? cardsById.get(card.parentId)?.name : undefined);
      return <OrbitCard key={card.id} card={card} parentName={parentName} dimmed={Boolean(focusId && !related.has(card.id))} dragging={draggingId === card.id} onHoverChange={handleHoverChange} onOpen={handleOpen} onMinimize={onMinimize} onChoice={onChoice} onMenu={onCardMenu} onPointerDown={handleCardPointerDown} onPointerMove={handleCardPointerMove} onPointerUp={handleCardPointerUp} onPointerCancel={handleCardPointerCancel} />;
    })}
  </div>;
}
