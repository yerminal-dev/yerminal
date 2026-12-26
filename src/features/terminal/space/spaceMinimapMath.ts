export type MiniBox = { x: number; y: number; width: number; height: number };
export type MiniLabel = { id: string; box: MiniBox; text: string };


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
    const lw = Math.max(12, label.text.length * charWidth + 3);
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
