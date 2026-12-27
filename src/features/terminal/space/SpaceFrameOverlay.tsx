import { useEffect, useMemo, useRef } from "react";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import { LINK_OPACITY, spaceLinkFade, spaceLinkPath, type SpaceLink } from "./spaceLinks";
import type { SpaceFilter } from "./spaceTypes";

export type SpaceFrameOverlayGroup = { id: string; terminalIds?: readonly string[] };

type Props = {
  frame: SpaceFrameSource;
  links: readonly SpaceLink[];
  groups: readonly SpaceFrameOverlayGroup[];
  groupNames: Readonly<Record<string, string>>;
  filter?: SpaceFilter;
  isFiltered?: (id: string) => boolean;
  onSelectGroup?: (groupId: string) => void;
};

type WorldBox = { minX: number; minY: number; maxX: number; maxY: number };

function groupWorldBox(poses: SpaceFrameSnapshot["poses"], ids: readonly string[] | undefined): WorldBox | null {
  if (!ids) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of ids) {
    const pose = poses[id];
    if (!pose || ![pose.x, pose.y, pose.width, pose.height].every(Number.isFinite)) continue;
    minX = Math.min(minX, pose.x);
    minY = Math.min(minY, pose.y);
    maxX = Math.max(maxX, pose.x + pose.width);
    maxY = Math.max(maxY, pose.y + pose.height);
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function pathFromPoints(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let index = 1; index < points.length; index += 1) {
    d += ` L ${points[index].x.toFixed(1)} ${points[index].y.toFixed(1)}`;
  }
  return d;
}

export function SpaceFrameOverlay({ frame, links, groups, groupNames, filter = "all", isFiltered, onSelectGroup }: Props) {
  const linkRefs = useRef(new Map<string, SVGPathElement>());
  const ringLayerRef = useRef<SVGGElement | null>(null);
  const ringRefs = useRef(new Map<string, SVGPathElement>());
  const laneLayerRef = useRef<SVGGElement | null>(null);
  const laneRefs = useRef(new Map<string, SVGLineElement>());
  const labelRefs = useRef(new Map<string, HTMLButtonElement>());
  const groupOf = useMemo(() => {
    const map: Record<string, string> = {};
    for (const group of groups) for (const id of group.terminalIds ?? []) map[id] = group.id;
    return map;
  }, [groups]);

  useEffect(() => {
    const hidden = (id: string) => {
      if (isFiltered) return isFiltered(id);
      return filter !== "all" && groupOf[id] !== undefined && groupOf[id] !== filter;
    };
    const update = (snapshot: SpaceFrameSnapshot) => {
      const { camera, poses, layout, rings, labels } = snapshot;
      const scale = camera.z;
      const project = (x: number, y: number) => ({ x: (x - camera.x) * scale, y: (y - camera.y) * scale });
      const screenRect = (rect: { x: number; y: number; width: number; height: number }) => {
        const point = project(rect.x, rect.y);
        return { x: point.x, y: point.y, width: rect.width * scale, height: rect.height * scale };
      };
      const groupBoxes = new Map<string, WorldBox>();
      for (const group of groups) {
        const box = groupWorldBox(poses, group.terminalIds);
        if (box) groupBoxes.set(group.id, box);
      }

      for (const link of links) {
        const path = linkRefs.current.get(link.id);
        if (!path) continue;
        const parent = poses[link.parentId];
        const child = poses[link.childId];
        if (!parent || !child || hidden(link.parentId) || hidden(link.childId)) {
          path.style.display = "none";
          continue;
        }
        let corridor: number | undefined;
        if (layout === "lanes") {
          const parentGroup = groupOf[link.parentId];
          const childGroup = groupOf[link.childId];
          if (parentGroup && parentGroup === childGroup) {
            const box = groupBoxes.get(parentGroup);
            if (box) corridor = (box.minY + 42 - camera.y) * scale;
          }
        }
        path.style.display = "";
        path.setAttribute("d", spaceLinkPath(screenRect(parent), screenRect(child), layout, corridor));
        const fade = spaceLinkFade(Math.max(parent.progress ?? 0, child.progress ?? 0));
        path.style.opacity = (LINK_OPACITY[link.state] * fade).toFixed(3);
        if (fade <= 0.001) path.style.display = "none";
      }

      const ringLayer = ringLayerRef.current;
      if (ringLayer) {
        const activeRings = new Set<string>();
        if (layout === "orbit") {
          for (const ring of rings) {
            activeRings.add(ring.id);
            let element = ringRefs.current.get(ring.id);
            if (!element) {
              element = document.createElementNS("http://www.w3.org/2000/svg", "path");
              element.setAttribute("class", "space-frame-ring");
              element.setAttribute("data-kind", ring.kind);
              if (ring.groupId) element.setAttribute("data-group", ring.groupId);
              ringLayer.appendChild(element);
              ringRefs.current.set(ring.id, element);
            }
            const points = ring.points.map((point) => project(point.x, point.y));
            element.setAttribute("d", pathFromPoints(points));
            element.style.display = points.length > 1 ? "" : "none";
          }
        }
        for (const [id, element] of [...ringRefs.current]) {
          if (activeRings.has(id)) continue;
          element.remove();
          ringRefs.current.delete(id);
        }
      }

      const laneLayer = laneLayerRef.current;
      if (laneLayer) {
        const activeLanes = new Set<string>();
        if (layout === "lanes") {
          for (const group of groups) {
            const box = groupBoxes.get(group.id);
            if (!box) continue;
            activeLanes.add(group.id);
            let line = laneRefs.current.get(group.id);
            if (!line) {
              line = document.createElementNS("http://www.w3.org/2000/svg", "line");
              line.setAttribute("class", "space-frame-lane-separator");
              laneLayer.appendChild(line);
              laneRefs.current.set(group.id, line);
            }
            const start = project(box.minX - 12, box.maxY + 14);
            const end = project(box.maxX + 12, box.maxY + 14);
            line.setAttribute("x1", start.x.toFixed(1));
            line.setAttribute("y1", start.y.toFixed(1));
            line.setAttribute("x2", end.x.toFixed(1));
            line.setAttribute("y2", end.y.toFixed(1));
            line.style.display = filter !== "all" && group.id !== filter ? "none" : "";
          }
        }
        for (const [id, line] of [...laneRefs.current]) {
          if (activeLanes.has(id)) continue;
          line.remove();
          laneRefs.current.delete(id);
        }
      }

      const orbitLabels = new Map(labels.map((label) => [label.groupId, label]));
      for (const group of groups) {
        const button = labelRefs.current.get(group.id);
        if (!button) continue;
        let worldX: number;
        let worldY: number;
        let count: number;
        if (layout === "orbit") {
          const label = orbitLabels.get(group.id);
          if (!label) {
            button.style.display = "none";
            continue;
          }
          worldX = label.x;
          worldY = label.y;
          count = label.count;
        } else {
          const box = groupBoxes.get(group.id);
          if (!box) {
            button.style.display = "none";
            continue;
          }
          worldX = box.minX;
          worldY = box.minY;
          count = group.terminalIds?.length ?? 0;
        }
        button.style.display = "";
        button.dataset.anchor = layout === "orbit" ? "center" : "left";
        const screen = project(worldX, worldY);
        button.style.left = `${screen.x.toFixed(1)}px`;
        button.style.top = `${screen.y.toFixed(1)}px`;
        const countSpan = button.querySelector(".space-group-count");
        if (countSpan) countSpan.textContent = String(count);
      }
    };
    update(frame.get());
    return frame.subscribe(update);
  }, [frame, links, groups, groupNames, filter, isFiltered, groupOf]);

  return <div className="space-frame-overlay">
    <svg className="space-frame-links" aria-hidden="true">
      {links.map((link) => <path
        key={link.id}
        ref={(element) => {
          if (element) linkRefs.current.set(link.id, element);
          else linkRefs.current.delete(link.id);
        }}
        className="space-link"
        data-state={link.state}
        vectorEffect="non-scaling-stroke"
      />)}
    </svg>
    <svg className="space-frame-rings" aria-hidden="true"><g ref={ringLayerRef} /></svg>
    <svg className="space-frame-lanes" aria-hidden="true"><g ref={laneLayerRef} /></svg>
    <div className="space-frame-labels">
      {groups.map((group) => {
        const dim = filter !== "all" && group.id !== filter;
        const name = groupNames[group.id] ?? group.id;
        return <button
          key={group.id}
          type="button"
          ref={(element) => {
            if (element) labelRefs.current.set(group.id, element);
            else labelRefs.current.delete(group.id);
          }}
          className="space-group-label space-frame-group-label"
          data-group={group.id}
          data-dim={dim ? "true" : undefined}
          style={{ display: "none" }}
          title={`Fly to group ${name}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onSelectGroup?.(group.id);
          }}
        >
          <span className="space-group-mark" aria-hidden="true" />
          <span className="space-group-name">{name}</span>
          <span className="space-group-count">{group.terminalIds?.length ?? 0}</span>
        </button>;
      })}
    </div>
  </div>;
}
