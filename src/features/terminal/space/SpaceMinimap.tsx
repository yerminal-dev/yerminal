import { useEffect, useMemo, useRef, type KeyboardEvent, type MutableRefObject, type PointerEvent } from "react";
import { safeReleasePointerCapture, safeSetPointerCapture } from "./spaceInteraction";
import type { SpaceGroupInfo } from "./spaceLayouts";
import { minimapGutterWidth, placeMinimapGutterLabels, placeMinimapLabels } from "./spaceMinimapMath";
import type { SpaceCamera, SpaceFilter, SpaceLayoutKind, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

type Props = {
  cameraRef: MutableRefObject<SpaceCamera>;
  subscribeCamera: (listener: (camera: SpaceCamera) => void) => () => void;
  viewport: SpaceSize;
  rects: Record<string, SpaceRect>;
  groups: SpaceGroupInfo[];
  groupNames: Record<string, string>;
  worldBounds: SpaceRect;
  waitingIds: string[];
  selectedId: string | null;
  filter: SpaceFilter;
  layout: SpaceLayoutKind;
  terminalState: (id: string) => string;
  onCenter: (point: SpacePoint, animate: boolean) => void;
};

const WIDTH = 168;
const HEIGHT = 98;
const PAD = 6;

export function SpaceMinimap(props: Props) {
  const { cameraRef, subscribeCamera, viewport, rects, groups, groupNames, worldBounds, waitingIds, selectedId, filter, layout, terminalState, onCenter } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const viewRef = useRef<SVGRectElement | null>(null);
  const draggingRef = useRef(false);
  const minX = worldBounds.x - 60;
  const minY = worldBounds.y - 60;
  const spanX = Math.max(1, worldBounds.width + 120);
  const spanY = Math.max(1, worldBounds.height + 120);
  const laneGutter = layout === "lanes" ? minimapGutterWidth(groups.map((group) => groupNames[group.id] ?? group.id)) : 0;
  const scaleX = (WIDTH - PAD * 2 - laneGutter) / spanX;
  const scaleY = (HEIGHT - PAD * 2) / spanY;
  const mapX = (x: number) => PAD + laneGutter + (x - minX) * scaleX;
  const mapY = (y: number) => PAD + (y - minY) * scaleY;
  const mapW = (width: number) => Math.max(1.5, width * scaleX);
  const mapH = (height: number) => Math.max(1.5, height * scaleY);

  const labelDefs = useMemo(() => groups.map((group) => ({
    id: group.id,
    text: groupNames[group.id] ?? group.id,
    box: { x: mapX(group.bounds.x), y: mapY(group.bounds.y), width: mapW(group.bounds.width), height: mapH(group.bounds.height) },
  })), [groups, groupNames, rects, layout, worldBounds.width, worldBounds.height]);
  const markerBoxes = useMemo(() => Object.values(rects).map((rect) => ({
    x: mapX(rect.x) - 0.5, y: mapY(rect.y) - 0.5, width: mapW(rect.width) + 1, height: mapH(rect.height) + 1,
  })), [rects, layout, worldBounds.width, worldBounds.height]);
  const placements = useMemo(() => {
    if (labelDefs.length === 0) return {};
    return layout === "lanes" ? placeMinimapGutterLabels(labelDefs, HEIGHT) : placeMinimapLabels(labelDefs, markerBoxes, WIDTH, HEIGHT);
  }, [labelDefs, markerBoxes, layout]);

  useEffect(() => {
    const updateView = () => {
      const element = viewRef.current;
      if (!element) return;
      const camera = cameraRef.current;
      const viewWorld = { x: camera.x, y: camera.y, width: viewport.width / camera.z, height: viewport.height / camera.z };
      element.setAttribute("x", mapX(viewWorld.x).toFixed(2));
      element.setAttribute("y", mapY(viewWorld.y).toFixed(2));
      element.setAttribute("width", Math.max(2, mapW(viewWorld.width)).toFixed(2));
      element.setAttribute("height", Math.max(2, mapH(viewWorld.height)).toFixed(2));
    };
    updateView();
    return subscribeCamera(updateView);
    // Mapping props change only on layout/resize, not on camera moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraRef, subscribeCamera, viewport.width, viewport.height, minX, minY, spanX, spanY, laneGutter]);

  const pointFromEvent = (event: PointerEvent<SVGSVGElement>): SpacePoint | null => {
    const element = svgRef.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const py = ((event.clientY - rect.top) / rect.height) * HEIGHT;
    return { x: minX + (px - PAD) / scaleX, y: minY + (py - PAD) / scaleY };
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
    const camera = cameraRef.current;
    const center = { x: camera.x + viewport.width / (2 * camera.z), y: camera.y + viewport.height / (2 * camera.z) };
    const stepX = Math.max(40, worldBounds.width * 0.12);
    const stepY = Math.max(40, worldBounds.height * 0.12);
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
      {groups.map((group) => <g key={group.id} className="space-minimap-group" data-dim={filter !== "all" && group.id !== filter ? "true" : undefined}>
        <rect x={mapX(group.bounds.x)} y={mapY(group.bounds.y)} width={mapW(group.bounds.width)} height={mapH(group.bounds.height)} rx={3} />
      </g>)}
      {Object.entries(rects).map(([id, rect]) => (
        <rect
          key={id}
          className="space-minimap-terminal"
          data-state={terminalState(id)}
          data-waiting={waitingIds.includes(id) ? "true" : undefined}
          data-selected={id === selectedId ? "true" : undefined}
          x={mapX(rect.x) - 1}
          y={mapY(rect.y) - 1}
          width={Math.min(7, Math.max(3, mapW(rect.width)))}
          height={Math.min(5, Math.max(2.4, mapH(rect.height)))}
          rx={0.8}
        />
      ))}
      <rect ref={viewRef} className="space-minimap-view" x={0} y={0} width={10} height={10} rx={1.5} />
      {groups.map((group) => {
        const placement = placements[group.id];
        if (!placement) return null;
        return <text
          key={group.id}
          className="space-minimap-label"
          data-dim={filter !== "all" && group.id !== filter ? "true" : undefined}
          x={placement.x}
          y={placement.baseline}
        >{groupNames[group.id] ?? group.id}</text>;
      })}
    </svg>
  </div>;
}
