import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { SpaceGroupInfo } from "./spaceLayouts";
import type { SpaceCamera, SpacePoint, SpaceRect, SpaceSize } from "./spaceTypes";

type Props = {
  camera: SpaceCamera;
  viewport: SpaceSize;
  rects: Record<string, SpaceRect>;
  groups: SpaceGroupInfo[];
  groupNames: Record<string, string>;
  worldBounds: SpaceRect;
  waitingIds: string[];
  selectedId: string | null;
  terminalState: (id: string) => string;
  onCenter: (point: SpacePoint, animate: boolean) => void;
};

const WIDTH = 168;
const HEIGHT = 98;
const PAD = 6;

export function SpaceMinimap({ camera, viewport, rects, groups, groupNames, worldBounds, waitingIds, selectedId, terminalState, onCenter }: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);
  const minX = worldBounds.x - 60;
  const minY = worldBounds.y - 60;
  const spanX = Math.max(1, worldBounds.width + 120);
  const spanY = Math.max(1, worldBounds.height + 120);
  const scaleX = (WIDTH - PAD * 2) / spanX;
  const scaleY = (HEIGHT - PAD * 2) / spanY;
  const mapX = (x: number) => PAD + (x - minX) * scaleX;
  const mapY = (y: number) => PAD + (y - minY) * scaleY;
  const mapW = (width: number) => Math.max(1.5, width * scaleX);
  const mapH = (height: number) => Math.max(1.5, height * scaleY);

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
    const center = { x: camera.x + viewport.width / (2 * camera.z), y: camera.y + viewport.height / (2 * camera.z) };
    const stepX = Math.max(40, worldBounds.width * 0.12);
    const stepY = Math.max(40, worldBounds.height * 0.12);
    if (event.key === "ArrowLeft") center.x -= stepX;
    else if (event.key === "ArrowRight") center.x += stepX;
    else if (event.key === "ArrowUp") center.y -= stepY;
    else center.y += stepY;
    onCenter(center, false);
  };

  const viewWorld = {
    x: camera.x,
    y: camera.y,
    width: viewport.width / camera.z,
    height: viewport.height / camera.z,
  };
  return <div className="space-minimap" data-space-chrome="true" aria-label="Minimap">
    <svg
      ref={svgRef}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      preserveAspectRatio="none"
      tabIndex={0}
      role="img"
      aria-label="Minimap: click or drag to move the camera"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        draggingRef.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        moveTo(event, false);
      }}
      onPointerMove={(event) => { if (draggingRef.current) moveTo(event, false); }}
      onPointerUp={(event) => {
        draggingRef.current = false;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
      }}
      onPointerCancel={() => { draggingRef.current = false; }}
      onWheel={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={onKeyDown}
    >
      {groups.map((group) => (
        <g key={group.id} className="space-minimap-group">
          <rect x={mapX(group.bounds.x)} y={mapY(group.bounds.y)} width={mapW(group.bounds.width)} height={mapH(group.bounds.height)} rx={3} />
          <text x={mapX(group.label.x + 16)} y={mapY(group.label.y + 22)}>{groupNames[group.id] ?? group.id}</text>
        </g>
      ))}
      {Object.entries(rects).map(([id, rect]) => (
        <rect
          key={id}
          className="space-minimap-terminal"
          data-state={terminalState(id)}
          data-waiting={waitingIds.includes(id) ? "true" : undefined}
          data-selected={id === selectedId ? "true" : undefined}
          x={mapX(rect.x)}
          y={mapY(rect.y)}
          width={mapW(rect.width)}
          height={mapH(rect.height)}
          rx={1.5}
        />
      ))}
      <rect
        className="space-minimap-view"
        x={mapX(viewWorld.x)}
        y={mapY(viewWorld.y)}
        width={Math.max(2, mapW(viewWorld.width))}
        height={Math.max(2, mapH(viewWorld.height))}
      />
    </svg>
  </div>;
}
