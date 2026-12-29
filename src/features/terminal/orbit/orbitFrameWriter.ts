import type { MutableRefObject } from "react";
import type { OrbitFrame, OrbitSize } from "./orbitTypes";
import { linkPath } from "./orbitLinks";

const HUB_ORB_OFFSET_Y = 13;

export type OrbitFrameView = { compact: boolean; content: OrbitSize };

type Args = {
  frame: OrbitFrame;
  view: OrbitFrameView;
  frameRef: MutableRefObject<OrbitFrame | null>;
  viewRef: MutableRefObject<OrbitFrameView>;
  setFrameView(next: OrbitFrameView): void;
  cardElsRef: MutableRefObject<Map<string, HTMLElement>>;
  coreRef: MutableRefObject<HTMLDivElement | null>;
  hubElsRef: MutableRefObject<Map<string, HTMLElement>>;
  hubTetherElsRef: MutableRefObject<Map<string, SVGLineElement>>;
  tetherElsRef: MutableRefObject<Map<string, SVGLineElement>>;
  tetherGroupRef: MutableRefObject<Map<string, string>>;
  linkElsRef: MutableRefObject<Map<string, SVGPathElement>>;
  linkParentsRef: MutableRefObject<Map<string, string>>;
  ringsRef: MutableRefObject<SVGGElement | null>;
};

export function writeOrbitFrame({
  frame, view, frameRef, viewRef, setFrameView, cardElsRef, coreRef, hubElsRef, hubTetherElsRef, tetherElsRef, tetherGroupRef, linkElsRef, linkParentsRef, ringsRef,
}: Args): void {
  frameRef.current = frame;
  if (frame.compact !== view.compact || frame.content.width !== view.content.width || frame.content.height !== view.content.height) {
    const next = { compact: frame.compact, content: frame.content };
    viewRef.current = next;
    setFrameView(next);
  }
  const scale = frame.scale.toFixed(3);
  const hubs = frame.hubs;
  for (const [id, element] of cardElsRef.current) {
    const point = frame.points[id];
    if (point) {
      element.style.transform = `translate3d(${point.x.toFixed(2)}px, ${point.y.toFixed(2)}px, 0) translate(-50%, -50%) scale(${scale})`;
      if (element.style.getPropertyValue("--orbit-scale") !== scale) {
        element.style.setProperty("--orbit-scale", scale);
        element.style.setProperty("--orbit-hit", `${(24 / frame.scale).toFixed(2)}px`);
      }
    }
  }
  if (coreRef.current) coreRef.current.style.transform = `translate3d(${frame.core.x.toFixed(2)}px, ${frame.core.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
  for (const [groupId, element] of hubElsRef.current) {
    const point = hubs?.[groupId];
    if (point) {
      element.style.visibility = "";
      element.style.transform = `translate3d(${point.x.toFixed(2)}px, ${point.y.toFixed(2)}px, 0) translate(-50%, -50%) scale(${scale})`;
    } else {
      element.style.visibility = "hidden";
      element.style.transform = "translate3d(-9999px, -9999px, 0) translate(-50%, -50%)";
    }
  }
  for (const [groupId, line] of hubTetherElsRef.current) {
    const point = hubs?.[groupId];
    if (point) {
      line.style.visibility = "";
      line.setAttribute("x1", frame.core.x.toFixed(2));
      line.setAttribute("y1", frame.core.y.toFixed(2));
      line.setAttribute("x2", point.x.toFixed(2));
      line.setAttribute("y2", (point.y - HUB_ORB_OFFSET_Y * frame.scale).toFixed(2));
    } else {
      line.style.visibility = "hidden";
    }
  }
  for (const [id, line] of tetherElsRef.current) {
    const point = frame.points[id];
    if (!point) continue;
    const groupId = tetherGroupRef.current.get(id);
    const hub = groupId ? hubs?.[groupId] : undefined;
    const anchor = hub ? { x: hub.x, y: hub.y - HUB_ORB_OFFSET_Y * frame.scale } : frame.core;
    line.setAttribute("x1", anchor.x.toFixed(2));
    line.setAttribute("y1", anchor.y.toFixed(2));
    line.setAttribute("x2", point.x.toFixed(2));
    line.setAttribute("y2", point.y.toFixed(2));
  }
  for (const [childId, path] of linkElsRef.current) {
    const parentId = linkParentsRef.current.get(childId);
    const from = frame.points[childId];
    const to = parentId ? frame.points[parentId] : undefined;
    if (from && to) path.setAttribute("d", linkPath(from, to));
  }
  const rings = ringsRef.current;
  if (!rings) return;
  while (rings.childElementCount < frame.rings.length) {
    const ellipse = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
    ellipse.setAttribute("class", "orbit-ring");
    rings.appendChild(ellipse);
  }
  while (rings.childElementCount > frame.rings.length) rings.lastElementChild?.remove();
  frame.rings.forEach((ring, index) => {
    const ellipse = rings.children[index] as SVGEllipseElement | undefined;
    if (!ellipse) return;
    ellipse.setAttribute("cx", frame.core.x.toFixed(2));
    ellipse.setAttribute("cy", frame.core.y.toFixed(2));
    ellipse.setAttribute("rx", ring.rx.toFixed(2));
    ellipse.setAttribute("ry", ring.ry.toFixed(2));
  });
}
