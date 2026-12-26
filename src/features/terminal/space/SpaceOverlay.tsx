import type { PointerEvent as ReactPointerEvent } from "react";
import { fromWorldPoint } from "./spaceOverlayMath";
import { spaceLinkPath, type SpaceLink } from "./spaceLinks";
import type { SpaceGroupInfo } from "./spaceLayouts";
import type { SpaceCamera, SpaceLayoutKind, SpaceRect, SpaceSize } from "./spaceTypes";

export function SpaceLinksLayer({
  links,
  rects,
  groupOf,
  groupBounds,
  groups,
  worldBounds,
  layout,
  isFiltered,
  groupNames,
  onSelectGroup,
}: {
  links: SpaceLink[];
  rects: Record<string, SpaceRect>;
  groupOf: Record<string, string>;
  groupBounds: Record<string, SpaceRect>;
  groups: SpaceGroupInfo[];
  worldBounds: SpaceRect;
  layout: SpaceLayoutKind;
  isFiltered: (id: string) => boolean;
  groupNames: Record<string, string>;
  onSelectGroup: (id: string) => void;
}) {
  return <>
    <svg
      className="space-links"
      viewBox={`${worldBounds.x} ${worldBounds.y} ${worldBounds.width} ${worldBounds.height}`}
      style={{ left: worldBounds.x, top: worldBounds.y, width: worldBounds.width, height: worldBounds.height }}
      aria-hidden="true"
    >
      {links.map((link) => {
        const parent = rects[link.parentId];
        const child = rects[link.childId];
        if (!parent || !child || isFiltered(link.parentId) || isFiltered(link.childId)) return null;
        const parentGroup = groupOf[link.parentId];
        const corridor = layout === "lanes" && parentGroup && parentGroup === groupOf[link.childId]
          ? (groupBounds[parentGroup]?.y ?? parent.y) + 42
          : undefined;
        return <path
          key={link.id}
          className="space-link"
          data-state={link.state}
          d={spaceLinkPath(parent, child, layout, corridor)}
          vectorEffect="non-scaling-stroke"
        />;
      })}
    </svg>
    {groups.map((group) => (
      <button
        key={group.id}
        type="button"
        className="space-group-label"
        data-dim={isFiltered(group.terminalIds[0] ?? "") ? "true" : undefined}
        style={{ left: group.label.x + 8, top: group.label.y + 8 }}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={(event) => { event.stopPropagation(); onSelectGroup(group.id); }}
      >{groupNames[group.id] ?? group.id}</button>
    ))}
  </>;
}

export function SpaceEdgeMarkers({
  waitingIds,
  rects,
  camera,
  viewport,
  isFiltered,
  terminalNames,
  onFlyTo,
}: {
  waitingIds: string[];
  rects: Record<string, SpaceRect>;
  camera: SpaceCamera;
  viewport: SpaceSize;
  isFiltered: (id: string) => boolean;
  terminalNames: Record<string, string>;
  onFlyTo: (id: string) => void;
}) {
  const width = Math.max(1, viewport.width);
  const height = Math.max(1, viewport.height);
  const margin = 28;
  return <div className="space-edge-markers" aria-label="Off-screen waiting terminals">
    {waitingIds.map((id) => {
      const rect = rects[id];
      if (!rect || isFiltered(id)) return null;
      const screen = fromWorldPoint(rect.x + rect.width / 2, rect.y + rect.height / 2, camera);
      const visible = screen.x + rect.width * camera.z / 2 > 6 && screen.x - rect.width * camera.z / 2 < width - 6
        && screen.y + rect.height * camera.z / 2 > 6 && screen.y - rect.height * camera.z / 2 < height - 6;
      if (visible) return null;
      let dx = screen.x - width / 2;
      let dy = screen.y - height / 2;
      if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) { dx = 0; dy = -1; }
      const halfW = Math.max(1, width / 2 - margin);
      const halfH = Math.max(1, height / 2 - margin);
      const tx = Math.abs(dx) > 0.0001 ? halfW / Math.abs(dx) : Infinity;
      const ty = Math.abs(dy) > 0.0001 ? halfH / Math.abs(dy) : Infinity;
      const t = Math.min(tx, ty);
      let px = width / 2 + dx * t;
      let py = height / 2 + dy * t;
      const miniLeft = width - 196;
      const miniTop = height - 156;
      if (px > miniLeft && py > miniTop) {
        if (dx >= 0 && dy >= 0) {
          if (px - miniLeft < py - miniTop) px = miniLeft; else py = miniTop;
        }
      }
      px = Math.min(width - margin, Math.max(margin, px));
      py = Math.min(height - margin, Math.max(margin, py));
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      return <button
        key={id}
        type="button"
        className="space-edge-marker"
        aria-label={`Fly to waiting terminal ${terminalNames[id] ?? id}`}
        title={`Waiting: ${terminalNames[id] ?? id}`}
        style={{ transform: `translate(${px - 15}px, ${py - 15}px)` }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => onFlyTo(id)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${angle}deg)` }}><path d="M3 12h16M13 6l6 6-6 6" /></svg>
      </button>;
    })}
  </div>;
}

export function stopChromePointer(event: ReactPointerEvent<HTMLElement>) {
  event.stopPropagation();
}
