import type { SpaceFrameSnapshot } from "./spaceFrame";
import { easedProgress, morphProgress } from "./spaceMorph";
import type { SceneBody, SpaceSceneModel } from "./spaceSceneModel";
import { css, type ScenePalette } from "./spaceScenePalette";
import { roundedRect, sceneTextWidth } from "./spaceSceneText";

export type SceneLabel = { id: string; name: string; count: string; x: number; y: number; w: number; h: number; alpha: number };

const HEIGHT = 19;
const MARK_WIDTH = 10;
const nameFont = (palette: ScenePalette) => `680 11.5px ${palette.uiFont}`;
const countFont = (palette: ScenePalette) => `600 9.5px ${palette.uiFont}`;

/** Group names: above the group's top-left corner, or above the lead card in Orbit. */
export function layoutSceneLabels(
  ctx: CanvasRenderingContext2D,
  snapshot: SpaceFrameSnapshot,
  model: SpaceSceneModel,
  bodies: readonly SceneBody[],
  palette: ScenePalette,
): SceneLabel[] {
  const labels: SceneLabel[] = [];
  const { camera, viewport } = snapshot;
  const flat = easedProgress(morphProgress(camera.z));
  for (const group of model.groups) {
    const count = String(group.count);
    const w = MARK_WIDTH + sceneTextWidth(ctx, nameFont(palette), group.name) + 5 + sceneTextWidth(ctx, countFont(palette), count) + 4;
    const own = bodies.filter((body) => body.card.groupId === group.id);
    if (own.length === 0) continue;
    let x = Math.min(...own.map((body) => body.x)) + 1;
    let y = Math.min(...own.map((body) => body.y)) - HEIGHT - 5;
    let alpha = 1;
    if (snapshot.layout === "orbit") {
      const anchor = snapshot.labels.find((label) => label.groupId === group.id);
      if (!anchor) continue;
      x = (anchor.x - camera.x) * camera.z - w / 2;
      y = (anchor.y - camera.y) * camera.z - HEIGHT - 2;
      // From the side the disc is a line: names would pile up, so the lead cards carry them there.
      alpha = Math.max(flat, Math.min(1, Math.max(0, (snapshot.facing - 0.25) / 0.25)));
      const covered = bodies.some((body) => body.card.groupId !== group.id
        && x < body.x + body.w && x + w > body.x && y < body.y + body.h && y + HEIGHT > body.y);
      if (covered) alpha = 0;
    }
    if (x + w < -80 || x > viewport.width + 80 || y + HEIGHT < -80 || y > viewport.height + 80) continue;
    labels.push({ id: group.id, name: group.name, count, x, y, w, h: HEIGHT, alpha });
  }
  return labels;
}

export function drawSceneLabels(ctx: CanvasRenderingContext2D, labels: readonly SceneLabel[], palette: ScenePalette, alpha: number): void {
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const label of labels) {
    if (label.alpha * alpha <= 0.01) continue;
    const middle = label.y + label.h / 2;
    ctx.globalAlpha = label.alpha * alpha;
    ctx.fillStyle = css(palette.accent, 0.88);
    roundedRect(ctx, label.x, middle - 2, 5, 5, 1.5);
    ctx.fill();
    const width = sceneTextWidth(ctx, nameFont(palette), label.name);
    ctx.fillStyle = css(palette.text, 0.92);
    ctx.fillText(label.name, label.x + MARK_WIDTH, middle + 0.5);
    ctx.font = countFont(palette);
    ctx.fillStyle = css(palette.muted, 0.78);
    ctx.fillText(label.count, label.x + MARK_WIDTH + width + 5, middle + 0.8);
  }
  ctx.globalAlpha = 1;
}
