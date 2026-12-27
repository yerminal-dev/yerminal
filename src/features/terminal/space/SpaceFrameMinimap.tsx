import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import { safeReleasePointerCapture, safeSetPointerCapture } from "./spaceInteraction";
import {
  createMinimapProjection, minimapGroupBounds, minimapGutterWidth, minimapPoseBounds,
  minimapProjectX, minimapProjectY, minimapUnprojectPoint, placeMinimapGutterLabels, placeMinimapLabels,
  type MiniBox, type MinimapProjection,
} from "./spaceMinimapMath";
import type { SpaceFilter, SpacePoint } from "./spaceTypes";

export type SpaceFrameMinimapGroup = { id: string; terminalIds?: readonly string[] };

type Props = {
  frame: SpaceFrameSource;
  groups: readonly SpaceFrameMinimapGroup[];
  groupNames: Readonly<Record<string, string>>;
  waitingIds: readonly string[];
  selectedId: string | null;
  filter: SpaceFilter;
  terminalState: (id: string) => string;
  onCenter: (point: SpacePoint, animate: boolean) => void;
};

const WIDTH = 168;
const HEIGHT = 98;
const PAD = 6;
const SVG_NS = "http://www.w3.org/2000/svg";

export function SpaceFrameMinimap(props: Props) {
  const { frame, groups, groupNames, waitingIds, selectedId, filter, terminalState, onCenter } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const viewRef = useRef<SVGRectElement | null>(null);
  const terminalsRef = useRef<SVGGElement | null>(null);
  const groupRefs = useRef(new Map<string, SVGRectElement>());
  const labelRefs = useRef(new Map<string, SVGTextElement>());
  const terminalRefs = useRef(new Map<string, SVGRectElement>());
  const projectionRef = useRef<MinimapProjection>(createMinimapProjection({ x: 0, y: 0, width: 1, height: 1 }, WIDTH, HEIGHT, PAD, 0));
  const draggingRef = useRef(false);

  useEffect(() => {
    const update = (snapshot: SpaceFrameSnapshot) => {
      const { poses, camera, viewport, layout } = snapshot;
      const bounds = minimapPoseBounds(poses) ?? { x: 0, y: 0, width: 1, height: 1 };
      const gutter = layout === "lanes" ? minimapGutterWidth(groups.map((group) => groupNames[group.id] ?? group.id)) : 0;
      const projection = createMinimapProjection(bounds, WIDTH, HEIGHT, PAD, gutter);
      projectionRef.current = projection;
      const mapX = (x: number) => minimapProjectX(projection, x);
      const mapY = (y: number) => minimapProjectY(projection, y);
      const mapW = (width: number) => Math.max(1.5, width * projection.scaleX);
      const mapH = (height: number) => Math.max(1.5, height * projection.scaleY);

      const groupBoxes = minimapGroupBounds(groups, poses);
      const markerBoxes: MiniBox[] = [];
      const activeTerminals = new Set<string>();
      const terminalsLayer = terminalsRef.current;
      if (terminalsLayer) {
        for (const [id, pose] of Object.entries(poses)) {
          if (![pose.x, pose.y, pose.width, pose.height].every(Number.isFinite)) continue;
          activeTerminals.add(id);
          let marker = terminalRefs.current.get(id);
          if (!marker) {
            marker = document.createElementNS(SVG_NS, "rect");
            marker.setAttribute("class", "space-minimap-terminal");
            terminalsLayer.appendChild(marker);
            terminalRefs.current.set(id, marker);
          }
          marker.setAttribute("data-state", terminalState(id));
          if (waitingIds.includes(id)) marker.setAttribute("data-waiting", "true");
          else marker.removeAttribute("data-waiting");
          if (id === selectedId) marker.setAttribute("data-selected", "true");
          else marker.removeAttribute("data-selected");
          const x = mapX(pose.x) - 0.5;
          const y = mapY(pose.y) - 0.5;
          const width = mapW(pose.width) + 1;
          const height = mapH(pose.height) + 1;
          marker.setAttribute("x", x.toFixed(2));
          marker.setAttribute("y", y.toFixed(2));
          marker.setAttribute("width", Math.min(7, Math.max(3, width)).toFixed(2));
          marker.setAttribute("height", Math.min(5, Math.max(2.4, height)).toFixed(2));
          marker.setAttribute("rx", "0.8");
          markerBoxes.push({ x, y, width, height });
        }
        for (const [id, marker] of [...terminalRefs.current]) {
          if (activeTerminals.has(id)) continue;
          marker.remove();
          terminalRefs.current.delete(id);
        }
      }

      for (const group of groups) {
        const rect = groupRefs.current.get(group.id);
        const label = labelRefs.current.get(group.id);
        const world = groupBoxes[group.id];
        if (!world) {
          if (rect) rect.style.display = "none";
          if (label) label.style.display = "none";
          continue;
        }
        if (rect) {
          rect.style.display = "";
          rect.setAttribute("x", mapX(world.x).toFixed(2));
          rect.setAttribute("y", mapY(world.y).toFixed(2));
          rect.setAttribute("width", mapW(world.width).toFixed(2));
          rect.setAttribute("height", mapH(world.height).toFixed(2));
          rect.setAttribute("rx", "3");
        }
      }

      const labelDefs = groups
        .map((group) => {
          const world = groupBoxes[group.id];
          if (!world) return null;
          return {
            id: group.id,
            text: groupNames[group.id] ?? group.id,
            box: {
              x: mapX(world.x), y: mapY(world.y),
              width: mapW(world.width), height: mapH(world.height),
            },
          };
        })
        .filter((item): item is { id: string; text: string; box: MiniBox } => Boolean(item));
      const placements = labelDefs.length === 0 ? {}
        : layout === "lanes" ? placeMinimapGutterLabels(labelDefs, HEIGHT) : placeMinimapLabels(labelDefs, markerBoxes, WIDTH, HEIGHT);
      for (const group of groups) {
        const label = labelRefs.current.get(group.id);
        if (!label) continue;
        const placement = placements[group.id];
        if (!placement) {
          label.style.display = "none";
          continue;
        }
        label.style.display = "";
        label.setAttribute("x", placement.x.toFixed(2));
        label.setAttribute("y", placement.baseline.toFixed(2));
      }

      const view = viewRef.current;
      if (view) {
        const viewWorld = { x: camera.x, y: camera.y, width: viewport.width / camera.z, height: viewport.height / camera.z };
        view.setAttribute("x", mapX(viewWorld.x).toFixed(2));
        view.setAttribute("y", mapY(viewWorld.y).toFixed(2));
        view.setAttribute("width", Math.max(2, mapW(viewWorld.width)).toFixed(2));
        view.setAttribute("height", Math.max(2, mapH(viewWorld.height)).toFixed(2));
      }
    };
    update(frame.get());
    return frame.subscribe(update);
  }, [frame, groups, groupNames, waitingIds, selectedId, filter, terminalState]);

  const pointFromEvent = (event: PointerEvent<SVGSVGElement>): SpacePoint | null => {
    const element = svgRef.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const py = ((event.clientY - rect.top) / rect.height) * HEIGHT;
    return minimapUnprojectPoint(projectionRef.current, { x: px, y: py });
  };
  const moveTo = (event: PointerEvent<SVGSVGElement>, animate: boolean) => {
    const point = pointFromEvent(event);
    if (point) onCenter(point, animate);
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const snapshot = frame.get();
    const camera = snapshot.camera;
    const projection = projectionRef.current;
    const center = { x: camera.x + snapshot.viewport.width / (2 * camera.z), y: camera.y + snapshot.viewport.height / (2 * camera.z) };
    const stepX = Math.max(40, projection.spanX * 0.12);
    const stepY = Math.max(40, projection.spanY * 0.12);
    if (event.key === "ArrowLeft") center.x -= stepX;
    else if (event.key === "ArrowRight") center.x += stepX;
    else if (event.key === "ArrowUp") center.y -= stepY;
    else center.y += stepY;
    onCenter(center, false);
  };

  return <div className="space-minimap" data-space-chrome="true" aria-label="Minimap">
    <div className="space-minimap-head"><span>Map</span><span>click or drag</span></div>
    <svg
      ref={svgRef}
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
        moveTo(event, false);
      }}
      onPointerMove={(event) => { if (draggingRef.current) moveTo(event, false); }}
      onPointerUp={(event) => {
        draggingRef.current = false;
        safeReleasePointerCapture(event.currentTarget, event.pointerId);
      }}
      onPointerCancel={() => { draggingRef.current = false; }}
      onWheel={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={onKeyDown}
    >
      {groups.map((group) => <g
        key={group.id}
        className="space-minimap-group"
        data-group={group.id}
        data-dim={filter !== "all" && group.id !== filter ? "true" : undefined}
      >
        <rect
          ref={(element) => {
            if (element) groupRefs.current.set(group.id, element);
            else groupRefs.current.delete(group.id);
          }}
          style={{ display: "none" }}
        />
      </g>)}
      <g ref={terminalsRef} />
      <rect ref={viewRef} className="space-minimap-view" x={0} y={0} width={10} height={10} rx={1.5} />
      {groups.map((group) => <text
        key={group.id}
        ref={(element) => {
          if (element) labelRefs.current.set(group.id, element);
          else labelRefs.current.delete(group.id);
        }}
        className="space-minimap-label"
        data-dim={filter !== "all" && group.id !== filter ? "true" : undefined}
        style={{ display: "none" }}
      >{groupNames[group.id] ?? group.id}</text>)}
    </svg>
  </div>;
}
