export type MiniBox = { x: number; y: number; width: number; height: number };
export type MiniLabel = { id: string; box: MiniBox; text: string };


export type MiniPose = { x: number; y: number; width: number; height: number };

/** Union of the given pose rects (all poses when ids is omitted); null when none are valid. */
export function minimapPoseBounds(
  poses: Readonly<Record<string, MiniPose>>,
  ids?: readonly string[],
): MiniBox | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const keys = ids ?? Object.keys(poses);
  for (const id of keys) {
    const pose = poses[id];
    if (!pose) continue;
    if (![pose.x, pose.y, pose.width, pose.height].every(Number.isFinite)) continue;
    minX = Math.min(minX, pose.x);
    minY = Math.min(minY, pose.y);
    maxX = Math.max(maxX, pose.x + pose.width);
    maxY = Math.max(maxY, pose.y + pose.height);
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/** Group frames are the union of the projected cards that belong to each group. */
export function minimapGroupBounds(
  groups: readonly { id: string; terminalIds?: readonly string[] }[],
  poses: Readonly<Record<string, MiniPose>>,
): Record<string, MiniBox> {
  const result: Record<string, MiniBox> = {};
  for (const group of groups) {
    const box = minimapPoseBounds(poses, group.terminalIds);
    if (box) result[group.id] = box;
  }
  return result;
}

export type MinimapProjection = {
  minX: number;
  minY: number;
  spanX: number;
  spanY: number;
  scaleX: number;
  scaleY: number;
  pad: number;
  gutter: number;
};

export function createMinimapProjection(worldBounds: MiniBox, width: number, height: number, pad: number, gutter: number): MinimapProjection {
  const minX = worldBounds.x - 60;
  const minY = worldBounds.y - 60;
  const spanX = Math.max(1, worldBounds.width + 120);
  const spanY = Math.max(1, worldBounds.height + 120);
  return {
    minX, minY, spanX, spanY,
    scaleX: (width - pad * 2 - gutter) / spanX,
    scaleY: (height - pad * 2) / spanY,
    pad, gutter,
  };
}

export function minimapProjectX(projection: MinimapProjection, x: number): number {
  return projection.pad + projection.gutter + (x - projection.minX) * projection.scaleX;
}

export function minimapProjectY(projection: MinimapProjection, y: number): number {
  return projection.pad + (y - projection.minY) * projection.scaleY;
}

export function minimapProjectPoint(projection: MinimapProjection, point: { x: number; y: number }): { x: number; y: number } {
  return { x: minimapProjectX(projection, point.x), y: minimapProjectY(projection, point.y) };
}

export function minimapUnprojectPoint(projection: MinimapProjection, point: { x: number; y: number }): { x: number; y: number } {
  return {
    x: projection.minX + (point.x - projection.pad - projection.gutter) / projection.scaleX,
    y: projection.minY + (point.y - projection.pad) / projection.scaleY,
  };
}

export function minimapLabelWidth(text: string, charWidth = 5.8): number {
  return Math.max(12, text.length * charWidth + 3);
}

export function minimapGutterWidth(names: readonly string[], charWidth = 5.8): number {
  const widest = names.reduce((max, text) => Math.max(max, minimapLabelWidth(text, charWidth)), 0);
  return Math.min(64, Math.max(20, widest + 6));
}

function overlapArea(first: MiniBox, second: MiniBox): number {
  const ix = Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x);
  const iy = Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y);
  return ix > 0 && iy > 0 ? ix * iy : 0;
}

export function placeMinimapLabels(
  labels: readonly MiniLabel[],
  markers: readonly MiniBox[],
  width: number,
  height: number,
  charWidth = 5.8,
  labelHeight = 11,
): Record<string, { x: number; baseline: number }> {
  const result: Record<string, { x: number; baseline: number }> = {};
  const placed: MiniBox[] = [];
  const lh = labelHeight;
  for (const label of labels) {
    const lw = minimapLabelWidth(label.text, charWidth);
    const preferredX = label.box.x - 2;
    const preferredY = label.box.y - 1;
    const xMin = Math.max(1, label.box.x - 4);
    const xMax = Math.max(xMin, Math.min(width - lw - 1, label.box.x + label.box.width - lw + 3));
    const yMin = Math.max(lh + 1, Math.min(label.box.y + lh, label.box.y - lh - 2));
    const yMax = Math.max(yMin, Math.min(height - 1, label.box.y + label.box.height + 3));
    let best = { x: Math.min(Math.max(preferredX, 1), Math.max(1, width - lw - 1)), y: Math.min(Math.max(preferredY, lh), height - 1), score: Infinity };
    for (let y = yMin; y <= yMax + 0.01; y += 2) {
      for (let x = xMin; x <= xMax + 0.01; x += 2) {
        const box: MiniBox = { x, y: y - lh + 1, width: lw, height: lh };
        let overlap = 0;
        for (const marker of markers) overlap += overlapArea(box, marker);
        for (const other of placed) overlap += overlapArea(box, other);
        const score = overlap * 1000 + Math.hypot(x - preferredX, y - preferredY) * 0.05;
        if (score < best.score) best = { x, y, score };
      }
    }
    const finalBox: MiniBox = { x: best.x, y: best.y - lh + 1, width: lw, height: lh };
    placed.push(finalBox);
    result[label.id] = { x: best.x, baseline: best.y };
  }
  return result;
}

/** Places lanes labels in a fixed left gutter, clear of every map marker. */
export function placeMinimapGutterLabels(
  labels: readonly MiniLabel[],
  height: number,
  charWidth = 5.8,
  labelHeight = 11,
): Record<string, { x: number; baseline: number }> {
  const result: Record<string, { x: number; baseline: number }> = {};
  const placed: MiniBox[] = [];
  const lh = labelHeight;
  for (const label of labels) {
    const lw = minimapLabelWidth(label.text, charWidth);
    const x = 4;
    const preferred = label.box.y + label.box.height / 2 + lh / 3;
    let best = { y: Math.min(height - 1, Math.max(lh, preferred)), score: Infinity };
    for (let y = lh; y <= height - 0.01; y += 1) {
      const box: MiniBox = { x, y: y - lh + 1, width: lw, height: lh };
      let overlap = 0;
      for (const other of placed) overlap += overlapArea(box, other);
      const score = overlap * 1000 + Math.abs(y - preferred);
      if (score < best.score) best = { y, score };
    }
    placed.push({ x, y: best.y - lh + 1, width: lw, height: lh });
    result[label.id] = { x, baseline: best.y };
  }
  return result;
}
