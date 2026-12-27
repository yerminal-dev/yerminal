import { useEffect, useRef } from "react";
import type { SpaceFrameSource } from "./spaceFrame";

type Props = {
  frame: SpaceFrameSource;
  waitingIds: readonly string[];
  isFiltered: (id: string) => boolean;
  terminalNames: Record<string, string>;
  onFlyTo: (id: string) => void;
};

export function SpaceEdgeMarkers({ frame, waitingIds, isFiltered, terminalNames, onFlyTo }: Props) {
  const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
  const ids = waitingIds.filter((id) => !isFiltered(id));
  const idsKey = ids.join("\u0000");
  useEffect(() => {
    const update = () => {
      const { camera, viewport, poses } = frame.get();
      const width = Math.max(1, viewport.width);
      const height = Math.max(1, viewport.height);
      const margin = 28;
      for (const id of ids) {
        const button = buttonsRef.current.get(id);
        const pose = poses[id];
        if (!button || !pose) continue;
        const screen = { x: (pose.x + pose.width / 2 - camera.x) * camera.z, y: (pose.y + pose.height / 2 - camera.y) * camera.z };
        const halfW = (pose.width * camera.z) / 2;
        const halfH = (pose.height * camera.z) / 2;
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
    return frame.subscribe(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, idsKey]);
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
