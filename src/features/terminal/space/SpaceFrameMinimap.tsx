import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import { safeReleasePointerCapture, safeSetPointerCapture } from "./spaceInteraction";
import {
  createMinimapProjection, minimapGroupBounds, minimapGutterWidth, minimapPoseBounds,
  minimapProjectX, minimapProjectY, minimapUnprojectPoint, placeMinimapGutterLabels, placeMinimapLabels,
  type MiniBox, type MinimapProjection,
} from "./spaceMinimapMath";
import type { SpaceFilter, SpacePoint, SpaceRect } from "./spaceTypes";

export type SpaceFrameMinimapGroup = { id: string; terminalIds?: readonly string[] };

type Props = {
  frame: SpaceFrameSource;
  groups: readonly SpaceFrameMinimapGroup[];
  groupNames: Readonly<Record<string, string>>;
  terminalStates: Readonly<Record<string, string>>;
  selectedId: string | null;
  filter: SpaceFilter;
  onCenter: (point: SpacePoint, animate: boolean) => void;
};

const WIDTH = 168;
const HEIGHT = 98;
const PAD = 6;
/** The turning Orbit disk is redrawn this often; on a map this small more would not be visible. */
const ORBIT_REFRESH_MS = 160;

function setBox(element: SVGElement | undefined | null, box: MiniBox): void {
  if (!element) return;
  for (const name of ["x", "y", "width", "height"] as const) {
    const value = box[name].toFixed(1);
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  }
}

function show(element: SVGElement, on: boolean): void {
  const display = on ? "" : "none";
  if (element.style.display !== display) element.style.display = display;
}

/** Overview map. It shows the arrangement as it looks zoomed out, so it stays still while the cards grow. */
export function SpaceFrameMinimap({ frame, groups, groupNames, terminalStates, selectedId, filter, onCenter }: Props) {
  const viewRef = useRef<SVGRectElement | null>(null);
  const groupRefs = useRef(new Map<string, SVGRectElement>());
  const labelRefs = useRef(new Map<string, SVGTextElement>());
  const terminalRefs = useRef(new Map<string, SVGRectElement>());
  const projectionRef = useRef<MinimapProjection>(createMinimapProjection({ x: 0, y: 0, width: 1, height: 1 }, WIDTH, HEIGHT, PAD, 0));
  const draggingRef = useRef(false);
  const terminalIds = useMemo(() => groups.flatMap((group) => group.terminalIds ?? []), [groups]);

  useEffect(() => {
    let drawn: Readonly<Record<string, SpaceRect>> | null = null;
    let drawnAt = 0;
    const mapBox = (rect: SpaceRect): MiniBox => {
      const projection = projectionRef.current;
      return {
        x: minimapProjectX(projection, rect.x),
        y: minimapProjectY(projection, rect.y),
        width: Math.max(1.5, rect.width * projection.scaleX),
        height: Math.max(1.5, rect.height * projection.scaleY),
      };
    };
    const drawArrangement = (rects: Readonly<Record<string, SpaceRect>>, lanes: boolean) => {
      const bounds = minimapPoseBounds(rects) ?? { x: 0, y: 0, width: 1, height: 1 };
      const gutter = lanes ? minimapGutterWidth(groups.map((group) => groupNames[group.id] ?? group.id)) : 0;
      projectionRef.current = createMinimapProjection(bounds, WIDTH, HEIGHT, PAD, gutter);
      const markers: MiniBox[] = [];
      for (const [id, marker] of terminalRefs.current) {
        show(marker, Boolean(rects[id]));
        if (!rects[id]) continue;
        const box = mapBox(rects[id]);
        const grown = { x: box.x - 0.5, y: box.y - 0.5, width: box.width + 1, height: box.height + 1 };
        setBox(marker, { ...grown, width: Math.min(7, Math.max(3, grown.width)), height: Math.min(5, Math.max(2.4, grown.height)) });
        markers.push(grown);
      }
      const groupBoxes = minimapGroupBounds(groups, rects);
      const labels = groups.flatMap(({ id }) => {
        const element = groupRefs.current.get(id);
        if (element) show(element, Boolean(groupBoxes[id]));
        if (!groupBoxes[id]) return [];
        const box = mapBox(groupBoxes[id]);
        setBox(element, box);
        return [{ id, text: groupNames[id] ?? id, box }];
      });
      const placements = labels.length === 0 ? {}
        : lanes ? placeMinimapGutterLabels(labels, HEIGHT) : placeMinimapLabels(labels, markers, WIDTH, HEIGHT);
      for (const [id, label] of labelRefs.current) {
        const placement = placements[id];
        show(label, Boolean(placement));
        if (!placement) continue;
        label.setAttribute("x", placement.x.toFixed(1));
        label.setAttribute("y", placement.baseline.toFixed(1));
      }
    };
    const update = (snapshot: SpaceFrameSnapshot) => {
      const orbit = snapshot.layout === "orbit";
      const now = performance.now();
      if (orbit && drawn && now - drawnAt < ORBIT_REFRESH_MS && snapshot.moving === false) return;
      const { rects, view } = snapshot.overview();
      if (rects !== drawn && !(orbit && drawn && now - drawnAt < ORBIT_REFRESH_MS)) {
        drawn = rects;
        drawnAt = now;
        drawArrangement(rects, snapshot.layout === "lanes");
      }
      const box = mapBox(view);
      setBox(viewRef.current, { ...box, width: Math.max(2, box.width), height: Math.max(2, box.height) });
    };
    update(frame.get());
    return frame.subscribe(update);
  }, [frame, groups, groupNames, terminalIds]);

  const moveTo = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const point = minimapUnprojectPoint(projectionRef.current, {
      x: ((event.clientX - rect.left) / rect.width) * WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * HEIGHT,
    });
    onCenter(frame.get().overview().toWorld(point), false);
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const { view, toWorld } = frame.get().overview();
    const { spanX, spanY } = projectionRef.current;
    onCenter(toWorld({
      x: view.x + view.width / 2 + step[0] * Math.max(40, spanX * 0.12),
      y: view.y + view.height / 2 + step[1] * Math.max(40, spanY * 0.12),
    }), false);
  };
  const keep = <T extends SVGElement>(refs: Map<string, T>, id: string) => (element: T | null) => {
    if (element) refs.set(id, element);
    else refs.delete(id);
  };
  const dimmed = (groupId: string) => (filter !== "all" && groupId !== filter ? "true" : undefined);

  return <div className="space-minimap" data-space-chrome="true" aria-label="Minimap">
    <div className="space-minimap-head"><span>Map</span><span>click or drag</span></div>
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      preserveAspectRatio="none"
      tabIndex={0}
      role="img"
      aria-label="Minimap: groups, terminals coloured by status, and the current view"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        draggingRef.current = true;
        safeSetPointerCapture(event.currentTarget, event.pointerId);
        moveTo(event);
      }}
      onPointerMove={(event) => { if (draggingRef.current) moveTo(event); }}
      onPointerUp={(event) => {
        draggingRef.current = false;
        safeReleasePointerCapture(event.currentTarget, event.pointerId);
      }}
      onPointerCancel={() => { draggingRef.current = false; }}
      onWheel={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={onKeyDown}
    >
      {groups.map((group) => <g key={group.id} className="space-minimap-group" data-group={group.id} data-dim={dimmed(group.id)}>
        <rect ref={keep(groupRefs.current, group.id)} rx={3} />
      </g>)}
      {terminalIds.map((id) => <rect
        key={id}
        ref={keep(terminalRefs.current, id)}
        className="space-minimap-terminal"
        data-terminal={id}
        data-state={terminalStates[id]}
        data-selected={id === selectedId ? "true" : undefined}
        rx={0.8}
      />)}
      <rect ref={viewRef} className="space-minimap-view" rx={1.5} />
      {groups.map((group) => <text
        key={group.id}
        ref={keep(labelRefs.current, group.id)}
        className="space-minimap-label"
        data-dim={dimmed(group.id)}
      >{groupNames[group.id] ?? group.id}</text>)}
    </svg>
  </div>;
}
