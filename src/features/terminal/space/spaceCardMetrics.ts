import type { SpacePose, SpaceTileKind } from "./spaceModel";
import type { MorphPhaseAlphas } from "./spaceMorph";
import { easedProgress, morphPhaseAlphas } from "./spaceMorph";
import { SPACE_TILE_SIZES } from "./spaceTiles";
import type { SpaceSize } from "./spaceTypes";
import type { SpaceCardState } from "./spaceCardText";

export type SpaceCardMetricsOptions = {
  kind?: SpaceTileKind;
  state?: SpaceCardState;
  /** Explicit tile world size (Orbit uses its own card sizes). */
  tileSize?: SpaceSize;
  selected?: boolean;
  waitingChild?: boolean;
};

export type SpaceCardMetrics = {
  kind: SpaceTileKind;
  state: SpaceCardState;
  progress: number;
  ease: number;
  zoom: number;
  screenWidth: number;
  screenHeight: number;
  tileScreenWidth: number;
  tileScreenHeight: number;
  headerTarget: number;
  headerHeight: number;
  padX: number;
  row1Y: number;
  row2Y: number;
  showOutput: boolean;
  showSeparator: boolean;
  showToolAllowed: boolean;
  radius: number;
  tileRadius: number;
  endRadius: number;
  borderWidth: number;
  dashed: boolean;
  dashLength: number;
  dashGap: number;
  markRadius: number;
  nameSize: number;
  nameWeight: number;
  toolSize: number;
  toolWeight: number;
  toolPillHeight: number;
  toolPillRadius: number;
  toolPillPadX: number;
  toolFillMix: number;
  outputSize: number;
  outputWeight: number;
  pathSize: number;
  pathWeight: number;
  selectedRingOffset: number;
  selectedRingWidth: number;
  waitingRingOffset: number;
  waitingRingWidth: number;
  waitingRingAlpha: number;
  selectedRingAlpha: number;
  exitedFade: number;
  scale: number;
  fade: number;
  order: number;
  alphas: MorphPhaseAlphas;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp(value, 0, 1);
}

function smooth01(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

export function cardTileRadius(kind: SpaceTileKind, screenHeight: number): number {
  const base = kind === "lead" ? 11.5 : kind === "grand" ? 7 : 8.5;
  return clamp(Math.min(base, screenHeight * 0.27), 4, 12);
}

export function cardEndRadius(zoom: number): number {
  return clamp(10 * zoom, 6, 12);
}

/** Where a card's name starts, right after its status mark. */
export function cardTextX(metrics: Pick<SpaceCardMetrics, "padX" | "markRadius" | "tileScreenWidth">): number {
  return metrics.padX + metrics.markRadius * 2 + (metrics.tileScreenWidth >= 145 ? 7 : 5);
}

export function cardHeaderHeight(screenHeight: number, zoom: number, progress: number): number {
  const target = clamp(42 * zoom, 30, 40);
  return lerp(screenHeight, Math.min(screenHeight, target), smooth01(progress / 0.6));
}

function nameSizeFor(kind: SpaceTileKind, tileScreenHeight: number): number {
  if (kind === "lead") return tileScreenHeight >= 56 ? 13.8 : tileScreenHeight >= 36 ? 12.4 : 11.4;
  if (kind === "grand") return tileScreenHeight >= 46 ? 11.2 : tileScreenHeight >= 25 ? 10.4 : 10;
  return tileScreenHeight >= 50 ? 12 : tileScreenHeight >= 30 ? 11.2 : 10.5;
}

function nameWeightFor(kind: SpaceTileKind, state: SpaceCardState): number {
  if (kind === "lead") return 700;
  if (state === "waiting") return 680;
  if (kind === "shell" || state === "exited") return 560;
  return 620;
}

function markRadiusFor(kind: SpaceTileKind, tileScreenHeight: number): number {
  if (kind === "lead") return tileScreenHeight >= 52 ? 6.2 : 5.2;
  if (kind === "grand") return tileScreenHeight >= 44 ? 4.5 : 3.9;
  return tileScreenHeight >= 46 ? 5.0 : 4.4;
}

function borderWidthFor(kind: SpaceTileKind, state: SpaceCardState): number {
  if (state === "waiting") return 1.5;
  if (state === "exited") return 1.15;
  if (kind === "lead") return 1.4;
  if (kind === "shell") return 1.0;
  if (state === "running") return 1.18;
  if (state === "reported") return 1.15;
  return 1.1;
}

export function spaceCardMetrics(
  pose: SpacePose,
  zoom: number,
  options: SpaceCardMetricsOptions = {},
): SpaceCardMetrics {
  const kind = options.kind ?? "agent";
  const state = options.state ?? "shell";
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const progress = clamp01(pose.progress);
  const ease = easedProgress(progress);
  const tile = options.tileSize && options.tileSize.width > 0 && options.tileSize.height > 0
    ? options.tileSize
    : SPACE_TILE_SIZES[kind];
  const tileScreenWidth = tile.width * z;
  const tileScreenHeight = tile.height * z;
  const screenWidth = Math.max(0, pose.width) * z;
  const screenHeight = Math.max(0, pose.height) * z;
  const headerTarget = clamp(42 * z, 30, 40);
  const headerHeight = cardHeaderHeight(screenHeight, z, progress);
  const padX = tileScreenWidth >= 170 ? 11 : tileScreenWidth >= 122 ? 8 : 6.5;
  const showOutput = tileScreenHeight >= 49 && tileScreenWidth >= 156;
  const showSeparator = tileScreenHeight >= 58;
  const tileRow1 = showOutput ? Math.max(15.5, Math.min(22, tileScreenHeight * 0.34)) : tileScreenHeight * 0.5;
  const row1Y = lerp(tileRow1, headerTarget * 0.5, smooth01(progress / 0.6));
  const row2Y = tileScreenHeight - Math.max(11.5, Math.min(17.5, tileScreenHeight * 0.27));
  const tileRadius = cardTileRadius(kind, screenHeight);
  const endRadius = cardEndRadius(z);
  const radius = lerp(tileRadius, endRadius, ease);
  const alphas = morphPhaseAlphas(progress);
  return {
    kind,
    state,
    progress,
    ease,
    zoom: z,
    screenWidth,
    screenHeight,
    tileScreenWidth,
    tileScreenHeight,
    headerTarget,
    headerHeight,
    padX,
    row1Y,
    row2Y,
    showOutput,
    showSeparator,
    showToolAllowed: tileScreenHeight >= 27,
    radius,
    tileRadius,
    endRadius,
    borderWidth: borderWidthFor(kind, state),
    dashed: state === "exited",
    dashLength: 4.5,
    dashGap: 3.5,
    markRadius: markRadiusFor(kind, tileScreenHeight),
    nameSize: nameSizeFor(kind, tileScreenHeight),
    nameWeight: nameWeightFor(kind, state),
    toolSize: 9.8,
    toolWeight: 580,
    toolPillHeight: 14.5,
    toolPillRadius: 4,
    toolPillPadX: 4.5,
    toolFillMix: 0.065,
    outputSize: 10,
    outputWeight: 400,
    pathSize: 10.5,
    pathWeight: 400,
    selectedRingOffset: 3,
    selectedRingWidth: 1.75,
    waitingRingOffset: 2.4,
    waitingRingWidth: 1.1,
    waitingRingAlpha: 0.44,
    selectedRingAlpha: 0.96,
    exitedFade: state === "exited" ? 0.86 : 1,
    scale: Number.isFinite(pose.scale) ? pose.scale : 1,
    fade: clamp01(pose.fade),
    order: Number.isFinite(pose.order) ? pose.order : 0,
    alphas,
  };
}
