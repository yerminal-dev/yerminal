import { useEffect, useRef, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { fromWorldPoint } from "./spaceOverlayMath";
import { spaceLinkPath, type SpaceLink } from "./spaceLinks";
import type { SpaceGroupInfo } from "./spaceLayouts";
import type { SpaceCamera, SpaceFilter, SpaceLayoutKind, SpaceRect, SpaceSize } from "./spaceTypes";

export function SpaceLinksLayer({
  links,
  rects,
  groupOf,
  groupBounds,
  groups,
  worldBounds,
  layout,
  filter,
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
  filter: SpaceFilter;
  isFiltered: (id: string) => boolean;
  groupNames: Record<string, string>;
  onSelectGroup: (id: string) => void;
}) {
  return <>
    {groups.map((group) => <div
      key={`region-${group.id}`}
      className="space-group-region"
      data-group={group.id}
      data-dim={filter !== "all" && group.id !== filter ? "true" : undefined}
      style={{ left: group.bounds.x, top: group.bounds.y, width: group.bounds.width, height: group.bounds.height }}
    />)}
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
        data-group={group.id}
        data-dim={filter !== "all" && group.id !== filter ? "true" : undefined}
        style={{ left: group.label.x, top: group.label.y }}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={(event) => { event.stopPropagation(); onSelectGroup(group.id); }}
        title={`Fly to group ${groupNames[group.id] ?? group.id}`}
      >
        <span className="space-group-mark" aria-hidden="true" />
        <span className="space-group-name">{groupNames[group.id] ?? group.id}</span>
        <span className="space-group-count">{group.terminalIds.length}</span>
      </button>
    ))}
  </>;
}

export function SpaceEdgeMarkers({
  waitingIds,
  rects,
  cameraRef,
  subscribeCamera,
  viewport,
  isFiltered,
  terminalNames,
  onFlyTo,
}: {
  waitingIds: string[];
  rects: Record<string, SpaceRect>;
  cameraRef: MutableRefObject<SpaceCamera>;
  subscribeCamera: (listener: (camera: SpaceCamera) => void) => () => void;
  viewport: SpaceSize;
  isFiltered: (id: string) => boolean;
  terminalNames: Record<string, string>;
  onFlyTo: (id: string) => void;
}) {
  const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
  const ids = waitingIds.filter((id) => rects[id] && !isFiltered(id));
  useEffect(() => {
    const update = () => {
      const width = Math.max(1, viewport.width);
      const height = Math.max(1, viewport.height);
      const camera = cameraRef.current;
      const margin = 28;
      for (const id of ids) {
        const button = buttonsRef.current.get(id);
        const rect = rects[id];
        if (!button || !rect) continue;
        const screen = fromWorldPoint(rect.x + rect.width / 2, rect.y + rect.height / 2, camera);
        const halfW = (rect.width * camera.z) / 2;
        const halfH = (rect.height * camera.z) / 2;
        const visible = screen.x + halfW > 6 && screen.x - halfW < width - 6 && screen.y + halfH > 6 && screen.y - halfH < height - 6;
        if (visible) {
          button.style.display = "none";
          continue;
        }
        button.style.display = "";
        let dx = screen.x - width / 2;
        let dy = screen.y - height / 2;
        if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) { dx = 0; dy = -1; }
        const maxX = Math.max(1, width / 2 - margin);
        const maxY = Math.max(1, height / 2 - margin);
        const tx = Math.abs(dx) > 0.0001 ? maxX / Math.abs(dx) : Infinity;
        const ty = Math.abs(dy) > 0.0001 ? maxY / Math.abs(dy) : Infinity;
        const t = Math.min(tx, ty);
        let px = width / 2 + dx * t;
        let py = height / 2 + dy * t;
        const miniLeft = width - 196;
        const miniTop = height - 166;
        if (px > miniLeft && py > miniTop && dx >= 0 && dy >= 0) {
          if (px - miniLeft < py - miniTop) px = miniLeft; else py = miniTop;
        }
        px = Math.min(width - margin, Math.max(margin, px));
        py = Math.min(height - margin, Math.max(margin, py));
        const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        button.style.transform = `translate(${(px - 15).toFixed(1)}px, ${(py - 15).toFixed(1)}px)`;
        const arrow = button.firstElementChild as HTMLElement | null;
        if (arrow) arrow.style.transform = `rotate(${angle.toFixed(1)}deg)`;
      }
    };
    update();
    return subscribeCamera(update);
  }, [cameraRef, subscribeCamera, ids.join("\u0000"), rects, viewport.width, viewport.height]);

  return <div className="space-edge-markers" aria-label="Off-screen waiting terminals">
    {ids.map((id) => <button
      key={id}
      ref={(element) => {
        if (element) buttonsRef.current.set(id, element);
        else buttonsRef.current.delete(id);
      }}
      type="button"
      className="space-edge-marker"
      aria-label={`Fly to waiting terminal ${terminalNames[id] ?? id}`}
      title={`Waiting: ${terminalNames[id] ?? id}`}
      style={{ display: "none" }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => onFlyTo(id)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h16M13 6l6 6-6 6" /></svg>
    </button>)}
  </div>;
}

export function stopChromePointer(event: ReactPointerEvent<HTMLElement>) {
  event.stopPropagation();
}
