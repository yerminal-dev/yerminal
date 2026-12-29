import { cardTextX, spaceCardMetrics } from "./spaceCardMetrics";
import type { SpaceFrameSnapshot } from "./spaceFrame";
import type { SpaceTileKind } from "./spaceModel";
import { screenBox } from "./spaceSceneModel";
import type { SpaceSize } from "./spaceTypes";

export type SpaceCardElements = {
  /** Input box of the card: always as large as its terminal window, brought to screen size by a transform. */
  root: HTMLElement;
  row: HTMLElement;
  terminal: HTMLElement;
};

export type SpaceCardBoxOptions = {
  kind: SpaceTileKind;
  windowSize: SpaceSize;
  tileSize?: SpaceSize;
  selected: boolean;
  waiting: boolean;
  editing: boolean;
};

const written = new WeakMap<HTMLElement, Record<string, string>>();

/** Writes a style only when its value changed; most frames move cards without changing anything else. */
function write(element: HTMLElement, name: string, value: string): void {
  let known = written.get(element);
  if (!known) written.set(element, known = {});
  if (known[name] === value) return;
  known[name] = value;
  element.style.setProperty(name, value);
}

function mark(element: HTMLElement, name: string, value: string): void {
  if (element.dataset[name] !== value) element.dataset[name] = value;
}

const LAG_FRAMES = 8;

/**
 * Decides whether a card's box is placed in this frame. Moving a box costs the browser far more than painting its
 * card, and only the pointer needs it, so boxes trail a moving view by a few frames, each card on its own turn.
 */
export function createCardBoxPacer(turn: number): (frame: Pick<SpaceFrameSnapshot, "moving" | "drifting">, visible: boolean) => boolean {
  let count = turn;
  return (frame, visible) => {
    count += 1;
    return visible || !(frame.moving || frame.drifting) || count % LAG_FRAMES === 0;
  };
}

/** Keeps a card's input box over its painted card. The box never changes size, so moving it costs no layout. */
export function placeSpaceCard({ root, row, terminal }: SpaceCardElements, id: string, frame: SpaceFrameSnapshot, options: SpaceCardBoxOptions): void {
  const pose = frame.poses[id];
  write(root, "display", pose ? "block" : "none");
  if (!pose) return;
  const { windowSize } = options;
  const { z } = frame.camera;
  const box = screenBox(pose, frame.camera, window.devicePixelRatio || 1);
  const scaleX = box.w / windowSize.width;
  const scaleY = box.h / windowSize.height;
  write(root, "transform", `translate(${box.x.toFixed(2)}px, ${box.y.toFixed(2)}px) scale(${scaleX.toFixed(5)}, ${scaleY.toFixed(5)})`);
  const order = Math.round(pose.order) + (options.selected ? 100000 : 0) + (options.waiting ? 20000 : 0) + (options.kind === "lead" ? 10000 : 0);
  write(root, "z-index", String(order));

  const fullZoom = Math.abs(z - 1) <= 1e-6;
  const live = frame.live.has(id) && !frame.zooming;
  mark(root, "fullZoom", String(fullZoom));
  mark(root, "live", String(live));
  if (root === document.activeElement) write(root, "outline-width", `${(2 / Math.min(scaleX, scaleY)).toFixed(1)}px`);
  if (!live && !fullZoom && !options.editing) return;
  const metrics = spaceCardMetrics(pose, z, { kind: options.kind, tileSize: options.tileSize });
  write(terminal, "top", `${(metrics.headerHeight / scaleY).toFixed(2)}px`);
  write(terminal, "border-radius", `0 0 ${(metrics.endRadius / scaleX).toFixed(1)}px ${(metrics.endRadius / scaleX).toFixed(1)}px`);
  // The row holds real controls, so it keeps its screen size while the card around it is scaled.
  write(row, "transform", `scale(${(1 / scaleX).toFixed(5)}, ${(1 / scaleY).toFixed(5)})`);
  write(row, "width", `${box.w.toFixed(1)}px`);
  write(row, "height", `${(metrics.row1Y * 2).toFixed(1)}px`);
  write(row, "padding", `0 ${metrics.padX}px 0 ${cardTextX(metrics)}px`);
}
