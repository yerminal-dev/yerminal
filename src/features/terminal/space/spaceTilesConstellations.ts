import type { SpaceArrangement, SpacePreparedGroup, SpacePreparedTile } from "./spaceTiles";

export const CONSTELLATION_SPACING = {
  kidGapY: 54,
  grandGapY: 44,
  parentKidGapX: 148,
  arcMaxX: 102,
  twoKidArcX: 28,
  kidGrandGapX: 132,
  shellGapY: 104,
  shellStackGapY: 56,
  parentBlockGapY: 110,
  shellOnlyGapY: 62,
  fallbackGapY: 60,
  shellIndentX: 32,
  shellIndentStepX: 18,
  columns: 2,
  groups: [
    { maxTerminals: 6, gapX: 420, gapY: 320 },
    { maxTerminals: 22, gapX: 380, gapY: 350 },
    { maxTerminals: Number.POSITIVE_INFINITY, gapX: 330, gapY: 255 },
  ],
} as const;

type Placement = { cx: number; cy: number; width: number; height: number };
type Cluster = { id: string; placed: Map<string, Placement>; width: number; height: number };

function groupGap(totalTerminals: number): { x: number; y: number } {
  const match = CONSTELLATION_SPACING.groups.find((item) => totalTerminals <= item.maxTerminals)
    ?? CONSTELLATION_SPACING.groups[CONSTELLATION_SPACING.groups.length - 1];
  return { x: match.gapX, y: match.gapY };
}

function arrangeCluster(group: SpacePreparedGroup): Cluster | null {
  const members = group.members;
  if (members.length === 0) return null;
  const S = CONSTELLATION_SPACING;
  const byId = new Map(members.map((member) => [member.id, member]));
  const hasParentInGroup = (member: SpacePreparedTile) =>
    member.parentId !== undefined && member.parentId !== member.id && byId.has(member.parentId);
  const childrenOf = (id: string) => members.filter((member) => member.parentId === id && member.id !== id);
  const placed = new Map<string, Placement>();
  const parents = members.filter((member) => member.kind === "lead");
  const shells = members.filter((member) => member.kind !== "lead" && !hasParentInGroup(member));
  let cursorY = 0;

  for (const parent of parents) {
    if (placed.has(parent.id)) continue;
    const pSz = { width: parent.width, height: parent.height };
    const kids = childrenOf(parent.id).filter((kid) => !placed.has(kid.id) && kid.kind !== "lead");
    const kidSlots = kids.map((kid) => {
      const grands = childrenOf(kid.id).filter((grand) => grand.id !== parent.id
        && grand.id !== kid.id && !placed.has(grand.id) && !kids.some((other) => other.id === grand.id));
      const gStackH = grands.length
        ? grands.reduce((sum, grand) => sum + grand.height, 0) + (grands.length - 1) * S.grandGapY
        : 0;
      return { kid, grands, slotH: Math.max(kid.height, gStackH) };
    });
    const totalKidsH = kidSlots.length
      ? kidSlots.reduce((sum, slot) => sum + slot.slotH, 0) + (kidSlots.length - 1) * S.kidGapY
      : pSz.height;
    const shellStackH = shells.length
      ? shells.reduce((sum, shell) => sum + shell.height, 0) + (shells.length - 1) * S.shellStackGapY
      : 0;
    const leftStackH = pSz.height + (shells.length ? S.shellGapY + shellStackH : 0);
    const totalH = Math.max(totalKidsH, leftStackH);
    const kidsStartY = cursorY + (totalH - totalKidsH) * 0.5;
    let ky = kidsStartY;
    const kidCount = kidSlots.length;
    for (let index = 0; index < kidSlots.length; index += 1) {
      const slot = kidSlots[index];
      const midY = ky + slot.slotH * 0.5;
      const norm = kidCount > 1 ? (index / (kidCount - 1)) * 2 - 1 : 0;
      const arcX = kidCount > 2
        ? Math.round((1 - norm * norm) * S.arcMaxX)
        : (kidCount === 2 ? S.twoKidArcX : 0);
      const kidLeft = pSz.width + S.parentKidGapX + arcX;
      placed.set(slot.kid.id, {
        cx: kidLeft + slot.kid.width * 0.5,
        cy: midY,
        width: slot.kid.width,
        height: slot.kid.height,
      });
      if (slot.grands.length > 0) {
        const gStackH = slot.grands.reduce((sum, grand) => sum + grand.height, 0)
          + (slot.grands.length - 1) * S.grandGapY;
        let gy = midY - gStackH * 0.5;
        const grandLeft = kidLeft + slot.kid.width + S.kidGrandGapX;
        for (const grand of slot.grands) {
          placed.set(grand.id, {
            cx: grandLeft + grand.width * 0.5,
            cy: gy + grand.height * 0.5,
            width: grand.width,
            height: grand.height,
          });
          gy += grand.height + S.grandGapY;
        }
      }
      ky += slot.slotH + S.kidGapY;
    }
    let leftTop = cursorY + (totalH - leftStackH) * 0.5;
    if (shells.length > 0 && totalKidsH > leftStackH) {
      leftTop = cursorY + Math.max(0, totalKidsH * 0.42 - pSz.height * 0.5);
      if (leftTop + leftStackH > cursorY + totalH) leftTop = cursorY + totalH - leftStackH;
    }
    placed.set(parent.id, {
      cx: pSz.width * 0.5,
      cy: leftTop + pSz.height * 0.5,
      width: pSz.width,
      height: pSz.height,
    });
    if (shells.length > 0) {
      let sy = leftTop + pSz.height + S.shellGapY;
      for (let index = 0; index < shells.length; index += 1) {
        const shell = shells[index];
        if (placed.has(shell.id)) continue;
        const indent = S.shellIndentX + (index % 2) * S.shellIndentStepX;
        placed.set(shell.id, {
          cx: indent + shell.width * 0.5,
          cy: sy + shell.height * 0.5,
          width: shell.width,
          height: shell.height,
        });
        sy += shell.height + S.shellStackGapY;
      }
    }
    cursorY += totalH + S.parentBlockGapY;
  }

  if (parents.length === 0 && shells.length > 0) {
    let sy = 0;
    for (const shell of shells) {
      if (placed.has(shell.id)) continue;
      placed.set(shell.id, {
        cx: shell.width * 0.5,
        cy: sy + shell.height * 0.5,
        width: shell.width,
        height: shell.height,
      });
      sy += shell.height + S.shellOnlyGapY;
    }
    cursorY = Math.max(cursorY, sy);
  }

  for (const member of members) {
    if (placed.has(member.id)) continue;
    placed.set(member.id, {
      cx: member.width * 0.5,
      cy: cursorY + member.height * 0.5,
      width: member.width,
      height: member.height,
    });
    cursorY += member.height + S.fallbackGapY;
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const placement of placed.values()) {
    minX = Math.min(minX, placement.cx - placement.width * 0.5);
    minY = Math.min(minY, placement.cy - placement.height * 0.5);
    maxX = Math.max(maxX, placement.cx + placement.width * 0.5);
    maxY = Math.max(maxY, placement.cy + placement.height * 0.5);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  for (const placement of placed.values()) {
    placement.cx -= minX;
    placement.cy -= minY;
  }
  return { id: group.id, placed, width: maxX - minX, height: maxY - minY };
}

/** Places groups in two columns of clusters: a leader with an arc of children. */
export function arrangeConstellations(groups: readonly SpacePreparedGroup[], totalTerminals: number): SpaceArrangement {
  const clusters = groups
    .map((group) => arrangeCluster(group))
    .filter((cluster): cluster is Cluster => cluster !== null);
  const gap = groupGap(totalTerminals);
  const columns: Cluster[][] = [[], []];
  clusters.forEach((cluster, index) => { columns[index % CONSTELLATION_SPACING.columns].push(cluster); });
  const columnWidths = columns.map((list) => list.reduce((max, cluster) => Math.max(max, cluster.width), 0));
  const columnX = [0, columnWidths[0] + (columns[1].length > 0 ? gap.x : 0)];
  const rects: SpaceArrangement["rects"] = {};
  const groupBounds: SpaceArrangement["groupBounds"] = {};
  for (let column = 0; column < columns.length; column += 1) {
    let y = 0;
    for (const cluster of columns[column]) {
      const offsetX = columnX[column];
      const offsetY = y;
      for (const [id, placement] of cluster.placed) {
        rects[id] = {
          x: offsetX + placement.cx - placement.width * 0.5,
          y: offsetY + placement.cy - placement.height * 0.5,
          width: placement.width,
          height: placement.height,
        };
      }
      groupBounds[cluster.id] = { x: offsetX, y: offsetY, width: cluster.width, height: cluster.height };
      y += cluster.height + gap.y;
    }
  }
  return { rects, groupBounds };
}
