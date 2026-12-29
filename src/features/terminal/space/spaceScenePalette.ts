import { mixColors, parseCssColor, type RgbColor } from "./spaceColors";
import type { SpaceTileKind } from "./spaceModel";
import type { SpaceCardState } from "./spaceCardText";

export type ScenePalette = {
  /** Page colour of the space: the theme background lifted a little towards the surface. */
  base: RgbColor;
  bg: RgbColor;
  surface: RgbColor;
  raised: RgbColor;
  terminal: RgbColor;
  text: RgbColor;
  muted: RgbColor;
  border: RgbColor;
  accent: RgbColor;
  success: RgbColor;
  amber: RgbColor;
  violet: RgbColor;
  /** Ember stays flat: no card shadow. */
  flat: boolean;
  uiFont: string;
  monoFont: string;
};

export type SceneCardColors = {
  fill: RgbColor;
  border: RgbColor;
  ink: RgbColor;
  sub: RgbColor;
  waiting: boolean;
};

const WHITE: RgbColor = [255, 255, 255];
const FALLBACKS = {
  "--theme-background": "#120d07",
  "--theme-surface": "#201b13",
  "--theme-raised": "#241f17",
  "--theme-terminal": "#120d07",
  "--theme-text": "#ece1d4",
  "--theme-muted": "#d4c4b0",
  "--theme-border": "#504535",
  "--theme-accent": "#ffc665",
  "--theme-success": "#22c55e",
  "--text-amber": "#e5a93c",
  "--text-violet": "#a99cf7",
} as const;

export function readScenePalette(shell: Element | null): ScenePalette {
  const style = shell ? getComputedStyle(shell) : null;
  const color = (name: keyof typeof FALLBACKS): RgbColor =>
    parseCssColor(style?.getPropertyValue(name) ?? "") ?? parseCssColor(FALLBACKS[name])!;
  const bg = color("--theme-background");
  const surface = color("--theme-surface");
  return {
    bg,
    base: mixColors(bg, surface, 0.24),
    surface,
    raised: color("--theme-raised"),
    terminal: color("--theme-terminal"),
    text: color("--theme-text"),
    muted: color("--theme-muted"),
    border: color("--theme-border"),
    accent: color("--theme-accent"),
    success: color("--theme-success"),
    amber: color("--text-amber"),
    violet: color("--text-violet"),
    flat: shell?.getAttribute("data-theme") === "ember",
    uiFont: style?.getPropertyValue("--font-ui").trim() || "system-ui, sans-serif",
    monoFont: style?.getPropertyValue("--font-mono-ui").trim() || "ui-monospace, monospace",
  };
}

export function css(color: RgbColor, alpha = 1): string {
  const r = Math.round(color[0]);
  const g = Math.round(color[1]);
  const b = Math.round(color[2]);
  if (alpha >= 1) return `rgb(${r},${g},${b})`;
  return `rgba(${r},${g},${b},${(alpha > 0 ? alpha : 0).toFixed(3)})`;
}

function buildCardColors(palette: ScenePalette, kind: SpaceTileKind, state: SpaceCardState, waits: boolean): SceneCardColors {
  const { text, muted, border, raised, surface, bg, amber } = palette;
  const card = (fill: RgbColor, edge: RgbColor, ink: RgbColor = text, sub: RgbColor = muted): SceneCardColors =>
    ({ fill, border: waits && state !== "exited" ? mixColors(edge, amber, 0.36) : edge, ink, sub, waiting: false });
  if (state === "waiting") {
    const fill = mixColors(amber, [255, 220, 148], 0.24);
    return { fill, border: mixColors(fill, [255, 248, 228], 0.42), ink: [22, 14, 5], sub: [36, 24, 8], waiting: true };
  }
  if (state === "exited") {
    return card(mixColors(bg, surface, 0.7), mixColors(border, muted, 0.36), mixColors(muted, text, 0.24));
  }
  if (kind === "lead") {
    return card(mixColors(raised, text, 0.135), mixColors(border, text, 0.28), mixColors(text, WHITE, 0.2), mixColors(muted, text, 0.15));
  }
  if (kind === "shell") return card(mixColors(surface, text, 0.052), mixColors(border, text, 0.1), mixColors(text, muted, 0.14));
  if (state === "running") return card(mixColors(raised, text, 0.088), mixColors(border, palette.violet, 0.3));
  if (state === "reported") return card(mixColors(raised, text, 0.078), mixColors(border, palette.success, 0.28));
  return card(mixColors(raised, text, 0.082), mixColors(border, text, 0.16));
}

const cache = new WeakMap<ScenePalette, Map<string, SceneCardColors>>();

/** Card colours for one state; `fade` moves everything towards the page so cards stay opaque. */
export function sceneCardColors(
  palette: ScenePalette,
  kind: SpaceTileKind,
  state: SpaceCardState,
  waits: boolean,
  fade = 0,
): SceneCardColors {
  let map = cache.get(palette);
  if (!map) cache.set(palette, map = new Map());
  // 1/64 steps are below one 8-bit colour level for every theme, so the cache stays small without banding.
  const step = Math.round(Math.min(1, Math.max(0, fade)) * 64);
  const key = `${kind}|${state}|${waits ? 1 : 0}|${step}`;
  const known = map.get(key);
  if (known) return known;
  const pure = buildCardColors(palette, kind, state, waits);
  const amount = step / 64;
  const colors = amount === 0 ? pure : {
    fill: mixColors(pure.fill, palette.base, amount),
    border: mixColors(pure.border, palette.base, amount),
    ink: mixColors(pure.ink, palette.base, amount),
    sub: mixColors(pure.sub, palette.base, amount),
    waiting: pure.waiting,
  };
  map.set(key, colors);
  return colors;
}
