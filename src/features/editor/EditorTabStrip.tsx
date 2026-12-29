import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

type ScrollbarMetrics = { overflow: boolean; thumbLeft: number; thumbWidth: number; value: number; max: number };

export function computeTabScrollbar(clientWidth: number, scrollWidth: number, scrollLeft: number): ScrollbarMetrics {
  const max = Math.max(0, scrollWidth - clientWidth);
  if (clientWidth <= 0 || max <= 0.5) return { overflow: false, thumbLeft: 0, thumbWidth: 0, value: Math.max(0, Math.round(scrollLeft)), max: Math.max(0, Math.round(max)) };
  const thumbWidth = Math.min(clientWidth, Math.max(28, (clientWidth * clientWidth) / scrollWidth));
  const trackSpan = Math.max(0, clientWidth - thumbWidth);
  const clampedLeft = Math.max(0, Math.min(max, scrollLeft));
  return {
    overflow: true,
    thumbLeft: trackSpan > 0 ? (clampedLeft / max) * trackSpan : 0,
    thumbWidth,
    value: Math.round(clampedLeft),
    max: Math.round(max),
  };
}

/** Scrolls `strip` just enough that `tab` is fully inside its visible area. */
export function revealTabInStrip(strip: HTMLElement, tab: HTMLElement) {
  const viewWidth = strip.clientWidth;
  if (viewWidth <= 0) return;
  const max = Math.max(0, strip.scrollWidth - viewWidth);
  const left = tab.offsetLeft;
  const right = left + tab.offsetWidth;
  const current = strip.scrollLeft;
  if (left < current) strip.scrollLeft = Math.max(0, Math.min(max, left));
  else if (right > current + viewWidth) strip.scrollLeft = Math.max(0, Math.min(max, right - viewWidth));
}

type DragState = {
  pointerId: number;
  startX: number;
  startScrollLeft: number;
  maxScroll: number;
  trackWidth: number;
  thumbWidth: number;
};

type EditorTabStripProps = {
  groupName: string;
  activeTabId: string | null;
  tabKey: string;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  children: ReactNode;
};

export function EditorTabStrip({ groupName, activeTabId, tabKey, onContextMenu, children }: EditorTabStripProps) {
  const tabsId = "editor-tabs-" + useId();
  const stripRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const metricsRef = useRef<ScrollbarMetrics>({ overflow: false, thumbLeft: 0, thumbWidth: 0, value: 0, max: 0 });
  const [metrics, setMetrics] = useState(metricsRef.current);
  const [dragging, setDragging] = useState(false);

  const sync = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const next = computeTabScrollbar(strip.clientWidth, strip.scrollWidth, strip.scrollLeft);
    const previous = metricsRef.current;
    if (previous.overflow === next.overflow && Math.abs(previous.thumbLeft - next.thumbLeft) < 0.25
      && Math.abs(previous.thumbWidth - next.thumbWidth) < 0.25 && previous.value === next.value && previous.max === next.max) return;
    metricsRef.current = next;
    setMetrics(next);
  }, []);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const max = strip.scrollWidth - strip.clientWidth;
      if (max <= 0) return;
      const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!raw) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
      const before = strip.scrollLeft;
      const next = Math.max(0, Math.min(max, before + raw * unit));
      // At either end the strip cannot move: leave the event to the page.
      if (next === before) return;
      event.preventDefault();
      strip.scrollLeft = next;
      sync();
    };
    const bar = barRef.current;
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    strip.addEventListener("wheel", onWheel, { passive: false });
    strip.addEventListener("scroll", sync, { passive: true });
    bar?.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", sync);
    fonts?.addEventListener?.("loadingdone", sync);
    sync();
    return () => {
      strip.removeEventListener("wheel", onWheel);
      strip.removeEventListener("scroll", sync);
      bar?.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", sync);
      fonts?.removeEventListener?.("loadingdone", sync);
    };
  }, [sync]);

  // The strip and every tab are observed: a tab that gets wider or narrower (rename, dirty mark, icon, font) moves the thumb.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => sync());
    observer.observe(strip);
    strip.querySelectorAll<HTMLElement>(".editor-file-tab").forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [sync, tabKey]);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const active = strip.querySelector<HTMLElement>(".editor-file-tab.selected");
    if (active) revealTabInStrip(strip, active);
    sync();
  }, [activeTabId, tabKey, sync]);

  const onBarPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const strip = stripRef.current;
    const bar = barRef.current;
    if (!strip || !bar) return;
    const maxScroll = strip.scrollWidth - strip.clientWidth;
    if (maxScroll <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = bar.getBoundingClientRect();
    const trackWidth = rect.width;
    const current = computeTabScrollbar(strip.clientWidth, strip.scrollWidth, strip.scrollLeft);
    let scrollLeft = strip.scrollLeft;
    const clickX = event.clientX - rect.left;
    if (clickX < current.thumbLeft || clickX > current.thumbLeft + current.thumbWidth) {
      const span = Math.max(0, trackWidth - current.thumbWidth);
      const thumbLeft = Math.max(0, Math.min(span, clickX - current.thumbWidth / 2));
      scrollLeft = span > 0 ? (thumbLeft / span) * maxScroll : 0;
      strip.scrollLeft = scrollLeft;
      sync();
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: scrollLeft,
      maxScroll,
      trackWidth,
      thumbWidth: current.thumbWidth,
    };
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    setDragging(true);
  };

  const onBarPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const strip = stripRef.current;
    if (!drag || !strip || event.pointerId !== drag.pointerId) return;
    const span = Math.max(1, drag.trackWidth - drag.thumbWidth);
    const next = Math.max(0, Math.min(drag.maxScroll, drag.startScrollLeft + ((event.clientX - drag.startX) * (drag.maxScroll / span))));
    strip.scrollLeft = next;
    sync();
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || event.pointerId !== dragRef.current.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
    sync();
  };

  return <>
    <nav ref={stripRef} id={tabsId} className="editor-file-tabs" role="tablist" aria-label={groupName + " open files"} onContextMenu={onContextMenu}>
      {children}
    </nav>
    <div
      ref={barRef}
      className="editor-file-tabs-scrollbar"
      data-overflow={metrics.overflow ? "true" : "false"}
      data-dragging={dragging ? "true" : "false"}
      role="scrollbar"
      aria-controls={tabsId}
      aria-label={`Scroll ${groupName} tabs`}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={metrics.max}
      aria-valuenow={metrics.value}
      aria-hidden={metrics.overflow ? undefined : true}
      onPointerDown={onBarPointerDown}
      onPointerMove={onBarPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div className="editor-file-tabs-scrollbar-thumb" style={{ left: `${metrics.thumbLeft}px`, width: `${metrics.thumbWidth}px` }} />
    </div>
  </>;
}
