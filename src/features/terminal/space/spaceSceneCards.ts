import { displayPath } from "../displayPath";
import { cardEndRadius, cardTextX, spaceCardMetrics, type SpaceCardMetrics } from "./spaceCardMetrics";
import { cardOutputPreview, stripGroupPrefix } from "./spaceCardText";
import { mixColors } from "./spaceColors";
import type { SpaceFrameSnapshot } from "./spaceFrame";
import { getTerminalPreviewLines } from "./spacePreviewStore";
import { breath, BREATH_SECONDS, type SceneMotion } from "./spaceSceneLinks";
import type { SceneBody } from "./spaceSceneModel";
import { css, sceneCardColors, type SceneCardColors, type ScenePalette } from "./spaceScenePalette";
import { diamond, fitSceneText, roundedRect, sceneTextWidth } from "./spaceSceneText";
import { terminalScreen } from "./terminalScreens";

const TAU = Math.PI * 2;
/** Smallest text size of a growing terminal; a real terminal takes over once its own text is this large. */
export const SCENE_MIN_TEXT = 10;
/** Width the Focus and Close buttons take in the header at 100%. */
const ACTIONS_WIDTH = 52;

export type SceneCardsArgs = {
  ctx: CanvasRenderingContext2D;
  snapshot: SpaceFrameSnapshot;
  bodies: readonly SceneBody[];
  palette: ScenePalette;
  motion: SceneMotion;
  /** Groups whose name is hidden right now; their lead card carries it instead. */
  hiddenLabels: ReadonlySet<string>;
  /** Entrance of a card: 0 not there yet, 1 in place. */
  entrance: (index: number) => number;
  /** Cards fully covered by their real terminal, so their text needs no painting. */
  covered: ReadonlySet<string>;
};

function arcSeed(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return ((hash >>> 0) % 1000) / 1000;
}

function drawMark(args: SceneCardsArgs, body: SceneBody, cx: number, cy: number, r: number, colors: SceneCardColors): void {
  const { ctx, palette, motion, snapshot } = args;
  const { card } = body;
  const ring = (alpha: number, width: number, radius: number, color = palette.violet) => {
    ctx.strokeStyle = css(color, alpha);
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.stroke();
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (card.state === "waiting") {
    ctx.fillStyle = css(colors.ink);
    diamond(ctx, cx, cy, Math.max(3.3, r * 0.84));
    ctx.fill();
    ctx.fillStyle = css(colors.fill);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, r * 0.24), 0, TAU);
    ctx.fill();
  } else if (card.state === "running") {
    ring(0.25, Math.max(1.2, r * 0.25), r * 0.88);
    const base = arcSeed(card.id) * TAU;
    const speed = motion.motion === "off" ? 0 : motion.motion === "lively" ? 1.45 : 0.9;
    const start = speed > 0 && snapshot.hovered !== card.id ? base + motion.time * speed : base * 0.15 - 0.75;
    const end = start + 1.95;
    ctx.strokeStyle = css(palette.violet, 0.98);
    ctx.lineWidth = Math.max(1.55, r * 0.34);
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.88, start, end);
    ctx.stroke();
    ctx.fillStyle = css(mixColors(palette.violet, [255, 255, 255], 0.35), 0.98);
    ctx.beginPath();
    ctx.arc(cx + Math.cos(end) * r * 0.88, cy + Math.sin(end) * r * 0.88, Math.max(1.15, r * 0.24), 0, TAU);
    ctx.fill();
  } else if (card.state === "reported") {
    ring(0.26, 1.1, r * 0.92, palette.success);
    ctx.strokeStyle = css(palette.success, 0.98);
    ctx.lineWidth = Math.max(1.55, r * 0.34);
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.46, cy + r * 0.04);
    ctx.lineTo(cx - r * 0.1, cy + r * 0.42);
    ctx.lineTo(cx + r * 0.52, cy - r * 0.36);
    ctx.stroke();
  } else if (card.state === "exited") {
    const s = r * 0.78;
    ctx.strokeStyle = css(palette.muted, 0.72);
    ctx.lineWidth = 1.2;
    roundedRect(ctx, cx - s, cy - s, s * 2, s * 2, Math.max(1.5, s * 0.35));
    ctx.moveTo(cx - s * 0.48, cy);
    ctx.lineTo(cx + s * 0.48, cy);
    ctx.stroke();
  } else if (card.kind === "lead") {
    ring(0.86, Math.max(1.3, r * 0.25), r * 0.88, palette.accent);
    ctx.fillStyle = css(palette.accent, 0.96);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1.7, r * 0.38), 0, TAU);
    ctx.fill();
  } else {
    ctx.strokeStyle = css(palette.muted, 0.86);
    ctx.lineWidth = Math.max(1.25, r * 0.26);
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.62, cy - r * 0.42);
    ctx.lineTo(cx - r * 0.08, cy + r * 0.04);
    ctx.lineTo(cx - r * 0.62, cy + r * 0.5);
    ctx.moveTo(cx + r * 0.12, cy + r * 0.5);
    ctx.lineTo(cx + r * 0.68, cy + r * 0.5);
    ctx.stroke();
  }
}

/** The terminal's own rows, at its own cell grid but never smaller than readable. */
function drawTerminalText(args: SceneCardsArgs, body: SceneBody, top: number, alpha: number): void {
  const { ctx, snapshot } = args;
  const screen = terminalScreen(body.card.id);
  if (!screen) return;
  const z = snapshot.camera.z;
  const scale = Math.max(z, Math.min(1, SCENE_MIN_TEXT / screen.fontSize));
  const { cellHeight: lineHeight, cellWidth: cell } = screen;
  // Everything below is in terminal pixels. Scaling the canvas instead of the font keeps one font size through a
  // whole zoom; a new size in every frame would make the browser shape and rasterise all of the text again.
  const bottom = (body.y + body.h - top) / scale - (screen.top * z) / scale;
  const right = (Math.min(body.x + body.w, snapshot.viewport.width) - body.x - screen.left * z) / scale;
  const above = -(top + screen.top * z) / scale;
  const below = above + snapshot.viewport.height / scale;
  const dim = body.card.state === "exited" ? 0.62 : 1;
  const font = `${screen.fontSize}px ${screen.fontFamily}`;
  ctx.save();
  ctx.translate(body.x + screen.left * z, top + screen.top * z);
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  const base = ctx.globalAlpha;
  let bold: boolean | null = null;
  for (let row = 0; row < screen.rows.length; row += 1) {
    const y = lineHeight * (row + 0.5);
    // A line arrives softly as the frame makes room for it.
    const room = Math.min(1, (bottom - (y + lineHeight / 2)) / lineHeight);
    if (room <= 0 || y - lineHeight > below) break;
    if (y + lineHeight < above) continue;
    ctx.globalAlpha = base * alpha * room * dim;
    for (const run of screen.rows[row]) {
      const x = run.col * cell;
      if (x > right) break;
      if (run.back) {
        ctx.fillStyle = css(run.back);
        ctx.fillRect(x, y - lineHeight / 2, run.cells * cell, lineHeight);
      }
      if (bold !== run.bold) {
        bold = run.bold;
        ctx.font = bold ? `bold ${font}` : font;
      }
      ctx.fillStyle = css(run.color);
      ctx.fillText(run.text, x, y);
    }
  }
  ctx.restore();
}

function drawBody(args: SceneCardsArgs, body: SceneBody, m: SpaceCardMetrics, radius: number, colors: SceneCardColors): void {
  const { ctx, palette } = args;
  if (m.progress <= 0 || body.h - m.headerHeight < 0.5) return;
  const top = body.y + m.headerHeight;
  ctx.save();
  roundedRect(ctx, body.x, body.y, body.w, body.h, radius);
  ctx.clip();
  ctx.fillStyle = css(mixColors(colors.fill, palette.terminal, m.alphas.body));
  ctx.fillRect(body.x, top, body.w, body.h - m.headerHeight);
  ctx.fillStyle = css(palette.border, m.alphas.body);
  ctx.fillRect(body.x, top, body.w, 1);
  if (m.progress > 0.2 && m.alphas.terminalText <= 0.01) terminalScreen(body.card.id);
  if (m.alphas.terminalText > 0.01 && body.h - m.headerHeight > 30 && !args.covered.has(body.card.id)) {
    drawTerminalText(args, body, top + 1, m.alphas.terminalText);
  }
  ctx.restore();
}

function drawHeader(args: SceneCardsArgs, body: SceneBody, m: SpaceCardMetrics, colors: SceneCardColors): void {
  const { ctx, palette, motion, snapshot } = args;
  const { card, x, y, w } = body;
  const exited = card.state === "exited";
  const orbit = snapshot.layout === "orbit";
  const row = y + m.row1Y;
  const markX = x + m.padX + m.markRadius;
  drawMark(args, body, markX, row, m.markRadius, colors);

  const textX = x + cardTextX(m);
  const fullZoom = Math.abs(snapshot.camera.z - 1) <= 1e-6;
  const actions = fullZoom && (card.selected || snapshot.hovered === card.id);
  let right = x + w - m.padX - (actions ? ACTIONS_WIDTH : 0);
  const nameFont = `${m.nameWeight} ${m.nameSize}px ${palette.uiFont}`;
  const toolFont = `${m.toolWeight} ${m.toolSize}px ${palette.uiFont}`;
  const lead = card.kind === "lead";
  const name = orbit && lead && args.hiddenLabels.has(card.groupId) && !card.name.startsWith(card.groupName) ? `${card.groupName} ${card.name}` : card.name;
  const waitMark = card.waits && !colors.waiting && !exited;
  const nameWidth = sceneTextWidth(ctx, nameFont, name);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  if (m.showToolAllowed && card.tool) {
    const pill = sceneTextWidth(ctx, toolFont, card.tool) + m.toolPillPadX * 2;
    if (textX - x + nameWidth + 8 + (waitMark ? 15 : 0) + pill + m.padX <= m.tileScreenWidth + 0.5) {
      const left = right - pill;
      ctx.fillStyle = colors.waiting ? "rgba(22,14,5,0.11)" : css(palette.text, exited ? 0.04 : m.toolFillMix);
      roundedRect(ctx, left, row - m.toolPillHeight / 2 + 0.2, pill, m.toolPillHeight, m.toolPillRadius);
      ctx.fill();
      ctx.fillStyle = colors.waiting ? "rgba(22,14,5,0.78)" : css(colors.sub, exited ? 0.72 : 0.88);
      ctx.font = toolFont;
      ctx.fillText(card.tool, left + m.toolPillPadX, row + 0.5);
      right = left - 6;
    }
  }
  const groupWidth = orbit && lead ? sceneTextWidth(ctx, nameFont, card.groupName) + 8 : 0;
  if (waitMark && !(groupWidth > 0 && right - textX < groupWidth)) {
    const wobble = motion.motion === "off" ? 1 : 0.78 + 0.22 * (0.5 + 0.5 * Math.sin((motion.time * TAU) / BREATH_SECONDS[motion.motion]));
    ctx.fillStyle = css(mixColors(colors.fill, palette.amber, wobble));
    diamond(ctx, right - 5, row, 3.8);
    ctx.fill();
    ctx.strokeStyle = css(colors.fill);
    ctx.lineWidth = 1.2;
    ctx.stroke();
    right -= 12;
  }

  const room = Math.max(0, right - textX);
  let shown = name;
  if (nameWidth > room) {
    const short = stripGroupPrefix(name, card.groupName);
    shown = fitSceneText(ctx, nameFont, short === name ? name : orbit && lead ? card.groupName : short, room);
  }
  if (shown && !card.editing) {
    ctx.font = nameFont;
    ctx.fillStyle = css(colors.ink, colors.waiting ? 1 : exited ? 0.78 : 0.98);
    ctx.fillText(shown, textX, row + 0.4);
    const pathX = textX + sceneTextWidth(ctx, nameFont, shown) + 9;
    if (m.alphas.path > 0 && card.path && right - pathX > 60) {
      const font = `${m.pathWeight} ${m.pathSize}px ${palette.monoFont}`;
      const text = fitSceneText(ctx, font, displayPath(card.path) ?? card.path, right - pathX);
      ctx.font = font;
      ctx.fillStyle = colors.waiting ? `rgba(24,16,6,${(0.7 * m.alphas.path).toFixed(3)})` : css(colors.sub, 0.85 * m.alphas.path);
      ctx.fillText(text, pathX, row + 0.5);
    }
  }
}

function drawOutput(args: SceneCardsArgs, body: SceneBody, m: SpaceCardMetrics, colors: SceneCardColors): void {
  const { ctx, palette, snapshot } = args;
  if (!m.showOutput || m.alphas.summary <= 0.01) return;
  const exited = body.card.state === "exited";
  const row2 = body.y + m.row2Y;
  if (m.showSeparator) {
    const middle = (body.y + m.row1Y + row2) / 2;
    const y = snapshot.layout === "orbit" ? middle : Math.round(middle) + 0.5;
    ctx.strokeStyle = colors.waiting ? `rgba(24,16,6,${(0.13 * m.alphas.summary).toFixed(3)})` : css(palette.border, 0.42 * m.alphas.summary);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(body.x + m.padX, y);
    ctx.lineTo(body.x + body.w - m.padX, y);
    ctx.stroke();
  }
  const font = `${m.outputWeight} ${m.outputSize}px ${palette.monoFont}`;
  const text = fitSceneText(ctx, font, cardOutputPreview(getTerminalPreviewLines(body.card.id)), body.w - m.padX * 2 - 2);
  if (!text) return;
  ctx.font = font;
  ctx.fillStyle = colors.waiting ? `rgba(24,16,6,${(0.78 * m.alphas.summary).toFixed(3)})` : css(colors.sub, (exited ? 0.68 : 0.84) * m.alphas.summary);
  ctx.fillText(text, body.x + m.padX + 1, row2 + 0.4);
}

function drawCard(args: SceneCardsArgs, body: SceneBody): void {
  const { ctx, snapshot, palette, motion } = args;
  const { card, pose } = body;
  const enter = args.entrance(body.index);
  if (enter <= 0.01) return;
  const outsiders = motion.familyMix > 0 && card.rootId !== motion.familyRoot ? 0.13 * motion.familyMix : 0;
  const fade = 1 - (1 - pose.fade) * (card.state === "exited" ? 0.86 : 1) * (1 - outsiders);
  const colors = sceneCardColors(palette, card.kind, card.state, card.waits, fade);
  const m = spaceCardMetrics(pose, snapshot.camera.z, {
    kind: card.kind,
    state: card.state,
    tileSize: { width: card.tileSize.width * pose.scale, height: card.tileSize.height * pose.scale },
  });
  const radius = m.tileRadius + (cardEndRadius(m.zoom) - m.tileRadius) * m.ease;
  const placed = enter < 1 ? { ...body, y: body.y + (1 - enter) * 9 } : body;
  const { x, y, w, h } = placed;
  if (enter < 1) {
    ctx.save();
    ctx.globalAlpha = enter;
  }
  if (!palette.flat && card.state !== "exited") {
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    roundedRect(ctx, x, y + 1.5, w, h, radius);
    ctx.fill();
  }
  ctx.fillStyle = css(colors.fill);
  roundedRect(ctx, x, y, w, h, radius);
  ctx.fill();
  drawBody(args, placed, m, radius, colors);

  if (colors.waiting && !card.selected) {
    const off = m.waitingRingOffset;
    ctx.strokeStyle = css(colors.fill, Math.max(0.06, m.waitingRingAlpha + breath(motion)));
    ctx.lineWidth = m.waitingRingWidth;
    roundedRect(ctx, x - off, y - off, w + off * 2, h + off * 2, radius + off);
    ctx.stroke();
  }
  if (m.dashed) ctx.setLineDash([m.dashLength, m.dashGap]);
  ctx.lineCap = "butt";
  ctx.strokeStyle = css(snapshot.hovered === card.id && !colors.waiting ? mixColors(colors.border, palette.text, 0.35) : colors.border);
  ctx.lineWidth = m.borderWidth;
  roundedRect(ctx, x, y, w, h, radius);
  ctx.stroke();
  if (m.dashed) ctx.setLineDash([]);
  if (card.selected) {
    const off = m.selectedRingOffset;
    ctx.strokeStyle = css(palette.accent, m.selectedRingAlpha);
    ctx.lineWidth = m.selectedRingWidth;
    roundedRect(ctx, x - off, y - off, w + off * 2, h + off * 2, radius + off);
    ctx.stroke();
  }
  drawHeader(args, placed, m, colors);
  drawOutput(args, placed, m, colors);
  if (enter < 1) ctx.restore();
}

export function drawSceneCards(args: SceneCardsArgs): void {
  // Orbit cards drift by fractions of a pixel; precise glyph placement keeps their text from jittering.
  args.ctx.textRendering = args.snapshot.layout === "orbit" ? "geometricPrecision" : "auto";
  for (const body of args.bodies) if (body.onScreen) drawCard(args, body);
}
