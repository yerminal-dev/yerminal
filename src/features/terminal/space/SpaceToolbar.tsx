import { useLayoutEffect, useRef } from "react";
import type { SpaceMotion } from "./spaceModel";
import type { SpaceFilter, SpaceLayoutKind } from "./spaceTypes";

type Props = {
  layout: SpaceLayoutKind;
  onLayout: (layout: SpaceLayoutKind) => void;
  filter: SpaceFilter;
  onFilter: (filter: SpaceFilter) => void;
  groups: Array<{ id: string; name: string }>;
  motion: SpaceMotion;
  onMotion: (motion: SpaceMotion) => void;
  reducedMotion: boolean;
  nearCount: number;
  waitingCount: number;
  onFitAll: () => void;
  onFitGroup: () => void;
  onZoom100: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onNextWaiting: () => void;
  onHeightChange?: (height: number) => void;
};

export function SpaceToolbar(props: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onHeightChangeRef = useRef(props.onHeightChange);
  onHeightChangeRef.current = props.onHeightChange;
  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    let last = -1;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const height = rect.height > 0 ? rect.height : element.offsetHeight > 0 ? element.offsetHeight : 32;
      if (Math.abs(height - last) < 0.01) return;
      last = height;
      onHeightChangeRef.current?.(height);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return <div ref={rootRef} className="space-toolbar" data-space-chrome="true" role="toolbar" aria-label="Space controls" title="At 100% the wheel scrolls this terminal; Ctrl+wheel zooms" onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
    <div className="space-toolbar-group" role="group" aria-label="Space layout">
      <button type="button" aria-pressed={props.layout === "constellations"} onClick={() => props.onLayout("constellations")} title="Arrange groups and sub-agents as constellations">Constellations</button>
      <button type="button" aria-pressed={props.layout === "lanes"} onClick={() => props.onLayout("lanes")} title="Arrange each group in a horizontal lane">Lanes</button>
      <button type="button" aria-pressed={props.layout === "orbit"} onClick={() => props.onLayout("orbit")} title="Arrange groups on one shared orbit">Orbit</button>
    </div>
    <label className="space-filter-label">
      <span>Group</span>
      <select aria-label="Group filter" value={props.filter} onChange={(event) => props.onFilter(event.currentTarget.value)}>
        <option value="all">All</option>
        {props.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select>
    </label>
    <div className="space-toolbar-group">
      <button type="button" onClick={props.onFitAll} title="Fit all terminals (F)">Fit all</button>
      <button type="button" onClick={props.onFitGroup} title="Fit the selected or filtered group (G)">Fit group</button>
      <button type="button" onClick={props.onZoom100} title="Zoom to 100% on the selected terminal (1)">100%</button>
      <button type="button" onClick={props.onZoomOut} aria-label="Zoom out" title="Zoom out (-)">−</button>
      <button type="button" onClick={props.onZoomIn} aria-label="Zoom in" title="Zoom in (+)">+</button>
    </div>
    <div className="space-toolbar-group" role="group" aria-label="Motion" title={props.reducedMotion ? "Reduced motion is on" : "Space and orbit motion"}>
      <button type="button" aria-pressed={props.motion === "off"} disabled={props.reducedMotion} onClick={() => props.onMotion("off")} title={props.reducedMotion ? "Reduced motion is on" : "No orbiting, flights or smoothing"}>Off</button>
      <button type="button" aria-pressed={props.motion === "calm"} disabled={props.reducedMotion} onClick={() => props.onMotion("calm")} title={props.reducedMotion ? "Reduced motion is on" : "Calm motion"}>Calm</button>
      <button type="button" aria-pressed={props.motion === "lively"} disabled={props.reducedMotion} onClick={() => props.onMotion("lively")} title={props.reducedMotion ? "Reduced motion is on" : "Lively motion"}>Lively</button>
    </div>
    <button type="button" disabled={props.waitingCount === 0} onClick={props.onNextWaiting} title={props.waitingCount ? `Fly to the next waiting terminal (${props.waitingCount} waiting) (N)` : "No terminal is waiting"}>Next waiting</button>
    <span className="space-detail-count" aria-label="Terminals at full detail">Full detail {props.nearCount}/8</span>
    <span className="space-hint" title="At 100% the wheel scrolls this terminal; Ctrl+wheel zooms">At 100%: wheel scrolls · Ctrl+wheel zooms</span>
  </div>;
}
