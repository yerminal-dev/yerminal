import { fitCardText } from "./spaceCardText";

const widths = new Map<string, number>();
const WIDTH_CACHE_LIMIT = 4000;

/** Text width in the given font; measured once per text and font. Leaves `ctx.font` set to that font. */
export function sceneTextWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number {
  ctx.font = font;
  const key = `${font}|${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  if (widths.size >= WIDTH_CACHE_LIMIT) widths.clear();
  const width = ctx.measureText(text).width;
  widths.set(key, width);
  return width;
}

/** Web fonts may finish loading after the first paint, which makes every cached width wrong. */
export function clearSceneTextCache(): void {
  widths.clear();
}

export function fitSceneText(ctx: CanvasRenderingContext2D, font: string, text: string, maxWidth: number): string {
  return fitCardText(text, maxWidth, (part) => sceneTextWidth(ctx, font, part));
}

export function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Square of side 2 x size standing on its corner. */
export function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, half: number): void {
  const size = half * Math.SQRT2;
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.lineTo(x + size, y);
  ctx.lineTo(x, y + size);
  ctx.lineTo(x - size, y);
  ctx.closePath();
}
