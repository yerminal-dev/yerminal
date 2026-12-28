import type { OrbitPoint } from "./orbitTypes";

/** Quadratic curve between two card centres, matching the reference orbit links. */
export function linkPath(from: OrbitPoint, to: OrbitPoint): string {
  const x1 = from.x;
  const y1 = from.y;
  const x2 = to.x;
  const y2 = to.y;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const curve = Math.min(48, len * 0.18);
  const cx = mx - (dy / len) * curve;
  const cy = my + (dx / len) * curve;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
