import type { SpaceFrameSnapshot } from "./spaceFrame";
import type { SpaceTileKind } from "./spaceModel";
import type { SpaceSize } from "./spaceTypes";
import { spaceCardMetrics, type SpaceCardMetrics } from "./spaceCardMetrics";
import type { SpaceCardState } from "./spaceCardText";

export type SpaceCardRefs = {
  root: HTMLElement | null;
  header?: HTMLElement | null;
  name?: HTMLElement | null;
  tool?: HTMLElement | null;
  output?: HTMLElement | null;
};

export type SpaceCardPaintOptions = {
  kind: SpaceTileKind;
  state: SpaceCardState;
  selected?: boolean;
  waitingChild?: boolean;
  tileSize?: SpaceSize;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function px(value: number): string {
  return `${Number.isFinite(value) ? value : 0}px`;
}

function pct(value: number): string {
  return `${(clamp01(value) * 100).toFixed(3)}%`;
}

/** Applies one frame snapshot to one card's DOM refs without React state. */
export function paintSpaceCard(
  refs: SpaceCardRefs,
  id: string,
  frame: SpaceFrameSnapshot,
  options: SpaceCardPaintOptions,
): SpaceCardMetrics | null {
  const root = refs.root;
  if (!root) return null;
  const pose = frame.poses[id];
  if (!pose) {
    root.style.display = "none";
    return null;
  }
  const zoom = Number.isFinite(frame.camera.z) && frame.camera.z > 0 ? frame.camera.z : 1;
  const metrics = spaceCardMetrics(pose, zoom, {
    kind: options.kind,
    state: options.state,
    selected: options.selected,
    waitingChild: options.waitingChild,
    tileSize: options.tileSize,
  });
  const live = frame.live.has(id);
  const combinedFade = 1 - (1 - clamp01(pose.fade)) * metrics.exitedFade;
  const zOrder = Math.round(metrics.order)
    + (options.selected ? 100000 : 0)
    + (options.state === "waiting" ? 20000 : 0)
    + (options.kind === "lead" ? 10000 : 0);
  const set = (name: string, value: string) => root.style.setProperty(name, value);

  root.style.display = "block";
  root.style.visibility = "visible";
  root.style.left = px(pose.x);
  root.style.top = px(pose.y);
  root.style.width = px(pose.width);
  root.style.height = px(pose.height);
  root.dataset.kind = options.kind;
  root.dataset.status = options.state;
  root.dataset.live = live ? "true" : "false";
  root.dataset.fullZoom = Math.abs(zoom - 1) <= 1e-6 ? "true" : "false";
  root.dataset.showOutput = metrics.showOutput ? "true" : "false";
  root.dataset.showSeparator = metrics.showSeparator ? "true" : "false";
  root.dataset.showPath = metrics.alphas.path > 0.001 ? "true" : "false";
  root.dataset.toolAllowed = metrics.showToolAllowed ? "true" : "false";
  root.dataset.dashed = metrics.dashed ? "true" : "false";

  set("--space-z", String(zoom));
  set("--inv", String(1 / zoom));
  set("--space-card-z", String(zOrder));
  set("--card-scale", String(metrics.scale));
  set("--card-fade-pct", pct(combinedFade));
  set("--card-fade-rest", pct(1 - combinedFade));
  set("--card-progress", String(metrics.progress));
  set("--card-screen-w", px(metrics.screenWidth));
  set("--card-screen-h", px(metrics.screenHeight));
  set("--card-tile-w", px(metrics.tileScreenWidth));
  set("--card-tile-h", px(metrics.tileScreenHeight));
  set("--card-radius", px(metrics.radius));
  set("--card-tile-radius", px(metrics.tileRadius));
  set("--card-end-radius", px(metrics.endRadius));
  set("--card-border-w", px(metrics.borderWidth));
  set("--card-dash-length", px(metrics.dashLength));
  set("--card-dash-gap", px(metrics.dashGap));
  set("--card-pad-x", px(metrics.padX));
  set("--card-row1-y", px(metrics.row1Y));
  set("--card-row2-y", px(metrics.row2Y));
  set("--card-header-h", px(metrics.headerHeight));
  set("--card-header-target", px(metrics.headerTarget));
  set("--card-mark-r", px(metrics.markRadius));
  set("--card-name-size", px(metrics.nameSize));
  set("--card-name-weight", String(metrics.nameWeight));
  set("--card-tool-size", px(metrics.toolSize));
  set("--card-tool-weight", String(metrics.toolWeight));
  set("--card-tool-h", px(metrics.toolPillHeight));
  set("--card-tool-r", px(metrics.toolPillRadius));
  set("--card-tool-pad-x", px(metrics.toolPillPadX));
  set("--card-tool-fill-pct", pct(metrics.toolFillMix));
  set("--card-output-size", px(metrics.outputSize));
  set("--card-output-weight", String(metrics.outputWeight));
  set("--card-path-size", px(metrics.pathSize));
  set("--card-path-weight", String(metrics.pathWeight));
  set("--card-select-w", px(metrics.selectedRingWidth));
  set("--card-select-offset", px(metrics.selectedRingOffset));
  set("--card-select-alpha", String(metrics.selectedRingAlpha));
  set("--card-wait-ring-w", px(metrics.waitingRingWidth));
  set("--card-wait-ring-offset", px(metrics.waitingRingOffset));
  set("--card-wait-ring-alpha", String(metrics.waitingRingAlpha));
  set("--card-header-alpha", String(metrics.alphas.header));
  set("--card-body-alpha", String(metrics.alphas.body));
  set("--card-body-pct", pct(metrics.alphas.body));
  set("--card-text-alpha", String(metrics.alphas.terminalText));
  set("--card-summary-alpha", String(metrics.alphas.summary));
  set("--card-path-alpha", String(metrics.alphas.path));
  set("--card-links-alpha", String(metrics.alphas.links));
  set("--card-terminal-alpha", String(live ? metrics.alphas.terminalText : 0));
  set("--card-output-alpha", String(live ? metrics.alphas.summary : Math.max(metrics.alphas.summary, metrics.alphas.terminalText)));
  return metrics;
}
