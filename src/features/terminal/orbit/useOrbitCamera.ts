import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { clampOrbitZoom, placeOrbitCamera, stepOrbitZoom, wheelOrbitZoom, zoomOrbitCamera } from "./orbitCamera";
import type { OrbitPoint, OrbitSize } from "./orbitTypes";

type Options = {
  stageRef: RefObject<HTMLDivElement | null>;
  contentSize: OrbitSize;
  zoom: number;
  onZoomChange?(zoom: number): void;
  resetToken?: number;
  commandsRef?: MutableRefObject<OrbitZoomCommands | null>;
};

/** Zoom commands the controls use: one step about the centre of the visible stage. */
export type OrbitZoomCommands = { step(direction: 1 | -1): void };

export type OrbitCamera = {
  scrollRef: RefObject<HTMLDivElement | null>;
  pan: OrbitPoint;
  zoomRef: MutableRefObject<number>;
  applyZoom(next: number, anchor?: OrbitPoint | null): void;
  resetZoom(): void;
  getOrigin(): { zoom: number; originX: number; originY: number };
};

const BLOCKED_TARGET = ".orbit-dock, .orbit-dialog, .orbit-dialog-backdrop, [role='dialog'], [role='alertdialog'], [aria-modal='true'], input, textarea, select, [contenteditable='true'], .orbit-hub-rename-overlay, .orbit-modal, .monaco-code-editor";
const PAN_IGNORE = ".orbit-card, .orbit-hub-wrap, .orbit-controls, .orbit-hub-rename-overlay, button, input, textarea, select, [contenteditable='true'], [role='dialog']";

/** A modal (the terminal dialog, or any aria-modal) blocks zoom only where it is drawn over the pointer. */
function modalCoversPoint(x: number, y: number): boolean {
  for (const el of document.querySelectorAll<HTMLElement>("[aria-modal='true'], .orbit-dialog-backdrop")) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  }
  return false;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function useOrbitCamera({ stageRef, contentSize, zoom, onZoomChange, resetToken, commandsRef }: Options): OrbitCamera {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pan, setPanState] = useState<OrbitPoint>({ x: 0, y: 0 });
  const panRef = useRef(pan);
  panRef.current = pan;
  const logicalRef = useRef({ zoom: clampOrbitZoom(zoom), originX: 0, originY: 0 });
  const pendingRef = useRef<{ zoom: number; originX: number; originY: number } | null>(null);
  const zoomRef = useRef(clampOrbitZoom(zoom));
  const contentRef = useRef(contentSize);
  contentRef.current = contentSize;
  const onChangeRef = useRef(onZoomChange);
  onChangeRef.current = onZoomChange;
  const resetTokenRef = useRef(resetToken);
  const stopPanRef = useRef<(() => void) | null>(null);

  const measure = useCallback(() => {
    const stage = stageRef.current;
    const scroll = scrollRef.current;
    const rect = stage?.getBoundingClientRect();
    const content = contentRef.current;
    const width = stage?.clientWidth || rect?.width || content.width || 1;
    const height = stage?.clientHeight || rect?.height || content.height || 1;
    return {
      stage: { width, height },
      rect: rect ?? { left: 0, top: 0 },
      scrollLeft: scroll?.scrollLeft ?? 0,
      scrollTop: scroll?.scrollTop ?? 0,
    };
  }, [stageRef]);

  const setPan = useCallback((next: OrbitPoint) => {
    const current = panRef.current;
    if (Math.abs(current.x - next.x) < 0.001 && Math.abs(current.y - next.y) < 0.001) return;
    panRef.current = next;
    setPanState(next);
  }, []);

  const updatePannable = useCallback((zoomNow: number, stageSize: OrbitSize) => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const content = contentRef.current;
    const pannable = content.width * zoomNow > stageSize.width + 1 || content.height * zoomNow > stageSize.height + 1;
    if (stageEl.dataset.pannable !== String(pannable)) stageEl.dataset.pannable = String(pannable);
  }, [stageRef]);

  const reflow = useCallback(() => {
    if (pendingRef.current) return;
    const { stage, scrollLeft, scrollTop } = measure();
    const zoomNow = logicalRef.current.zoom;
    const placement = placeOrbitCamera({
      zoom: zoomNow, originX: panRef.current.x - scrollLeft, originY: panRef.current.y - scrollTop,
      content: contentRef.current, stage,
    });
    const scroll = scrollRef.current;
    if (scroll) {
      if (Math.abs(scroll.scrollLeft - placement.scrollLeft) > 0.01) scroll.scrollLeft = placement.scrollLeft;
      if (Math.abs(scroll.scrollTop - placement.scrollTop) > 0.01) scroll.scrollTop = placement.scrollTop;
    }
    const actualScrollLeft = scroll ? scroll.scrollLeft : placement.scrollLeft;
    const actualScrollTop = scroll ? scroll.scrollTop : placement.scrollTop;
    logicalRef.current = { zoom: placement.zoom, originX: placement.originX, originY: placement.originY };
    zoomRef.current = placement.zoom;
    setPan({ x: placement.originX + actualScrollLeft, y: placement.originY + actualScrollTop });
    updatePannable(placement.zoom, stage);
  }, [measure, setPan, updatePannable]);

  const applyZoom = useCallback((next: number, anchor?: OrbitPoint | null) => {
    const target = clampOrbitZoom(next);
    const logical = logicalRef.current;
    if (Math.abs(target - logical.zoom) < 1e-6) return;
    const { stage, scrollLeft, scrollTop } = measure();
    let originX = logical.originX;
    let originY = logical.originY;
    if (!pendingRef.current) {
      originX = panRef.current.x - scrollLeft;
      originY = panRef.current.y - scrollTop;
    }
    const point = anchor ?? { x: stage.width / 2, y: stage.height / 2 };
    const placement = zoomOrbitCamera({
      zoom: logical.zoom, originX, originY, nextZoom: target, anchor: point,
      content: contentRef.current, stage,
    });
    pendingRef.current = { zoom: placement.zoom, originX: placement.originX, originY: placement.originY };
    logicalRef.current = { zoom: placement.zoom, originX: placement.originX, originY: placement.originY };
    zoomRef.current = placement.zoom;
    panRef.current = { x: placement.panX, y: placement.panY };
    setPanState({ x: placement.panX, y: placement.panY });
    onChangeRef.current?.(placement.zoom);
  }, [measure]);

  const resetZoom = useCallback(() => applyZoom(1, null), [applyZoom]);

  const stepZoom = useCallback((direction: 1 | -1) => {
    const { stage } = measure();
    applyZoom(stepOrbitZoom(logicalRef.current.zoom, direction), { x: stage.width / 2, y: stage.height / 2 });
  }, [applyZoom, measure]);

  useEffect(() => {
    if (!commandsRef) return;
    commandsRef.current = { step: stepZoom };
    return () => { commandsRef.current = null; };
  }, [commandsRef, stepZoom]);

  const getOrigin = useCallback(() => {
    const scroll = scrollRef.current;
    const placementPan = panRef.current;
    return {
      zoom: logicalRef.current.zoom,
      originX: placementPan.x - (scroll?.scrollLeft ?? 0),
      originY: placementPan.y - (scroll?.scrollTop ?? 0),
    };
  }, []);

  useLayoutEffect(() => {
    const zoomNow = clampOrbitZoom(zoom);
    if (resetToken !== undefined && resetToken !== resetTokenRef.current) {
      resetTokenRef.current = resetToken;
      pendingRef.current = { zoom: zoomNow, originX: 0, originY: 0 };
    }
    const { stage, scrollLeft, scrollTop } = measure();
    const pending = pendingRef.current;
    let desiredOriginX: number;
    let desiredOriginY: number;
    if (pending) {
      if (Math.abs(pending.zoom - zoomNow) > 0.0006) return;
      desiredOriginX = pending.originX;
      desiredOriginY = pending.originY;
      pendingRef.current = null;
    } else {
      desiredOriginX = panRef.current.x - scrollLeft;
      desiredOriginY = panRef.current.y - scrollTop;
    }
    const placement = placeOrbitCamera({
      zoom: zoomNow, originX: desiredOriginX, originY: desiredOriginY,
      content: contentRef.current, stage,
    });
    const scroll = scrollRef.current;
    if (scroll) {
      if (Math.abs(scroll.scrollLeft - placement.scrollLeft) > 0.01) scroll.scrollLeft = placement.scrollLeft;
      if (Math.abs(scroll.scrollTop - placement.scrollTop) > 0.01) scroll.scrollTop = placement.scrollTop;
    }
    const actualScrollLeft = scroll ? scroll.scrollLeft : placement.scrollLeft;
    const actualScrollTop = scroll ? scroll.scrollTop : placement.scrollTop;
    logicalRef.current = { zoom: placement.zoom, originX: placement.originX, originY: placement.originY };
    zoomRef.current = placement.zoom;
    setPan({ x: placement.originX + actualScrollLeft, y: placement.originY + actualScrollTop });
    updatePannable(placement.zoom, stage);
  }, [zoom, pan.x, pan.y, contentSize.width, contentSize.height, resetToken, measure, setPan, updatePannable]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const root = stage.closest<HTMLElement>(".orbit-view") ?? stage;
    const scroll = scrollRef.current;
    const onScroll = () => {
      if (pendingRef.current) return;
      const origin = {
        zoom: logicalRef.current.zoom,
        originX: panRef.current.x - (scroll?.scrollLeft ?? 0),
        originY: panRef.current.y - (scroll?.scrollTop ?? 0),
      };
      logicalRef.current = origin;
    };
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.ctrlKey) {
        event.preventDefault();
        if (target?.closest(BLOCKED_TARGET) || modalCoversPoint(event.clientX, event.clientY)) return;
        const rect = stage.getBoundingClientRect();
        applyZoom(wheelOrbitZoom(logicalRef.current.zoom, event.deltaY, event.deltaMode), {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
        return;
      }
      if (!target || !stage.contains(target) || target.closest(BLOCKED_TARGET)) return;
      if (!scroll) return;
      const { stage: stageSize } = measure();
      const content = contentRef.current;
      const currentZoom = logicalRef.current.zoom;
      const maxX = Math.max(0, content.width * currentZoom - stageSize.width);
      const maxY = Math.max(0, content.height * currentZoom - stageSize.height);
      if (maxX <= 0 && maxY <= 0) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stageSize.height : 1;
      let dx = event.deltaX * unit;
      let dy = event.deltaY * unit;
      if (event.shiftKey) {
        dx += dy;
        dy = 0;
      }
      if (dx !== 0 && maxX > 0) {
        event.preventDefault();
        scroll.scrollLeft = clamp(scroll.scrollLeft + dx, 0, maxX);
        logicalRef.current.originX = panRef.current.x - scroll.scrollLeft;
      }
      if (dy !== 0 && maxY > 0) {
        event.preventDefault();
        scroll.scrollTop = clamp(scroll.scrollTop + dy, 0, maxY);
        logicalRef.current.originY = panRef.current.y - scroll.scrollTop;
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target === scroll || target.closest(PAN_IGNORE)) return;
      if (!scroll) return;
      const { stage: stageSize } = measure();
      const currentZoom = logicalRef.current.zoom;
      const content = contentRef.current;
      const maxX = Math.max(0, content.width * currentZoom - stageSize.width);
      const maxY = Math.max(0, content.height * currentZoom - stageSize.height);
      if (maxX <= 0 && maxY <= 0) return;
      const start = { x: event.clientX, y: event.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, pointerId: event.pointerId };
      stage.dataset.panning = "true";
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== start.pointerId) return;
        const live = measure();
        const liveZoom = logicalRef.current.zoom;
        const liveContent = contentRef.current;
        const liveMaxX = Math.max(0, liveContent.width * liveZoom - live.stage.width);
        const liveMaxY = Math.max(0, liveContent.height * liveZoom - live.stage.height);
        scroll.scrollLeft = clamp(start.left - (moveEvent.clientX - start.x), 0, liveMaxX);
        scroll.scrollTop = clamp(start.top - (moveEvent.clientY - start.y), 0, liveMaxY);
        logicalRef.current.originX = panRef.current.x - scroll.scrollLeft;
        logicalRef.current.originY = panRef.current.y - scroll.scrollTop;
        if (moveEvent.cancelable) moveEvent.preventDefault();
      };
      const stop = () => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", stop, true);
        window.removeEventListener("pointercancel", stop, true);
        window.removeEventListener("blur", stop);
        delete stage.dataset.panning;
        stopPanRef.current = null;
      };
      stopPanRef.current = stop;
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", stop, true);
      window.addEventListener("pointercancel", stop, true);
      window.addEventListener("blur", stop);
    };
    const onResize = () => reflow();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    observer?.observe(stage);
    window.addEventListener("resize", onResize);
    root.addEventListener("wheel", onWheel, { passive: false, capture: true });
    scroll?.addEventListener("scroll", onScroll, { passive: true });
    scroll?.addEventListener("pointerdown", onPointerDown);
    return () => {
      stopPanRef.current?.();
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
      root.removeEventListener("wheel", onWheel, { capture: true });
      scroll?.removeEventListener("scroll", onScroll);
      scroll?.removeEventListener("pointerdown", onPointerDown);
    };
  }, [stageRef, applyZoom, measure, reflow]);

  return { scrollRef, pan, zoomRef, applyZoom, resetZoom, getOrigin };
}
