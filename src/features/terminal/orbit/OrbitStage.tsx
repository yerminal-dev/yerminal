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
  const [hoveredId, setHoveredId] = useState<string | null>(null), [focusedId, setFocusedId] = useState<string | null>(null), [draggingId, setDraggingId] = useState<string | null>(null);
  const [frameView, setFrameView] = useState<{ compact: boolean; content: OrbitSize }>({ compact: false, content: { width: 0, height: 0 } });
  const viewRef = useRef(frameView);
  const stageRef = useRef<HTMLDivElement>(null), ringsRef = useRef<SVGGElement>(null), coreRef = useRef<HTMLDivElement>(null);
  const cardElsRef = useRef(new Map<string, HTMLElement>()), tetherElsRef = useRef(new Map<string, SVGLineElement>()), linkElsRef = useRef(new Map<string, SVGPathElement>());
  const linkParentsRef = useRef(new Map<string, string>()), sizesRef = useRef(new Map<string, OrbitSize>()), fullSizesRef = useRef(new Map<string, OrbitSize>()), nodesSigRef = useRef("");
  const frameRef = useRef<OrbitFrame | null>(null), engineRef = useRef(engine), cardsRef = useRef(cards);
  const prefsRef = useRef(prefs), openIdRef = useRef(openId), hoveredRef = useRef<string | null>(null);
  const focusedRef = useRef<string | null>(null), draggingRef = useRef<string | null>(null), rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0), wakeRef = useRef<() => void>(() => {}), dragRef = useRef<DragSession | null>(null);
  const suppressClickIdRef = useRef<string | null>(null), hiddenRef = useRef(typeof document !== "undefined" ? Boolean(document.hidden) : false), reducedRef = useRef(false);
  const observerRef = useRef<ResizeObserver | null>(null), observedElsRef = useRef(new Set<Element>()), onStageSizeRef = useRef(onStageSize);
  if (engineRef.current !== engine) { engineRef.current = engine; nodesSigRef.current = ""; }
  cardsRef.current = cards;
  prefsRef.current = prefs;
  openIdRef.current = openId;
  onStageSizeRef.current = onStageSize;
  const visibleCards = cards.filter((card) => !card.minimized), visibleIds = new Set(visibleCards.map((card) => card.id));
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
      for (const [name, value] of [["fill", "none"], ["stroke", "rgba(253, 186, 116, 0.18)"], ["stroke-width", "1.2"], ["stroke-dasharray", "6 8"]]) ellipse.setAttribute(name, value);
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
    const nodes: OrbitNode[] = cardsRef.current.filter((card) => !card.minimized).map((card) => {
      const measured = sizesRef.current.get(card.id);
      let size: OrbitSize;
      if (card.satellite) size = measured && measured.width > 0 && measured.height > 0 ? measured : SAT_SIZE;
      else if (compact) size = fullSizesRef.current.get(card.id) ?? MAIN_SIZE;
      else {
        size = measured && measured.width > 0 && measured.height > 0 ? measured : MAIN_SIZE;
        if (measured && measured.width > 0 && measured.height > 0) fullSizesRef.current.set(card.id, size);
      }
      return { id: card.id, parentId: card.parentId, satellite: card.satellite, size };
    });
    const signature = nodes.map((node) => `${node.id}\u0001${node.parentId ?? ""}\u0001${node.satellite ? 1 : 0}\u0001${node.size.width}\u0001${node.size.height}`).join("\u0002");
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
    tetherElsRef.current = collect<SVGLineElement>("[data-orbit-tether]", "data-orbit-tether");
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
      return prefsRef.current.running && openIdRef.current === null && hoveredRef.current === null && focusedRef.current === null;
    };
    const paused = () => reducedRef.current || hiddenRef.current || openIdRef.current !== null || draggingRef.current !== null || hoveredRef.current !== null || focusedRef.current !== null || !prefsRef.current.running;
    const advance = (dt: number) => {
      const reduced = reducedRef.current, hidden = hiddenRef.current, open = openIdRef.current !== null, dragging = draggingRef.current !== null;
      const hovered = hoveredRef.current !== null, focused = focusedRef.current !== null, prefs = prefsRef.current;
      const moving = prefs.running && !reduced && !hidden && !open && !dragging && !hovered && !focused;
      const settling = engineRef.current.settling();
      const stepDt = !reduced && !hidden && dt > 0 && (dragging || settling || (moving && !open)) ? dt : 0;
      writeFrame(engineRef.current.step(stepDt, { moving, speed: prefs.speed }));
      setPausedAttr(paused());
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
    setPausedAttr(paused());
    wakeRef.current();
    return () => {
      if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
      document.removeEventListener("visibilitychange", onVisibility);
      media?.removeEventListener?.("change", onMedia);
      wakeRef.current = () => {};
    };
  }, [writeFrame, setPausedAttr]);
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
  if (focusId) {
    related.add(focusId);
    for (const card of cards) {
      if (card.id === focusId && card.parentId) related.add(card.parentId);
      if (card.parentId === focusId) related.add(card.id);
    }
  }
  const hasSatellites = visibleCards.some((card) => card.satellite);
  return <div ref={stageRef} className="orbit-stage" tabIndex={-1}>
    <div className="orbit-stage-scroll">
      <div className="orbit-stage-content" style={frameView.content.width > 0 ? { width: frameView.content.width, height: frameView.content.height } : undefined}>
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
      return <OrbitCard key={card.id} card={card} parentName={parentName} dimmed={Boolean(focusId && !related.has(card.id))} dragging={draggingId === card.id} compact={frameView.compact} onHoverChange={handleHoverChange} onFocusChange={handleFocusChange} onOpen={handleOpen} onMinimize={onMinimize} onChoice={onChoice} onMenu={onCardMenu} onPointerDown={handleCardPointerDown} onPointerMove={handleCardPointerMove} onPointerUp={handleCardPointerUp} onPointerCancel={handleCardPointerCancel} />;
    })}
      </div>
    </div>
    {controls}
  </div>;
}
