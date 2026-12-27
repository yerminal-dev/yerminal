import type { SpaceArrangement, SpacePreparedGroup, SpacePreparedTile } from "./spaceTiles";

export const LANE_SPACING = {
  kidGapX: 62,
  kidStartOffsetX: 136,
  kidTop: 72,
  grandTopOffset: 282,
  grandGapX: 52,
  shellGapX: 148,
  shellStepGapX: 62,
  fallbackGapX: 80,
  shellOnlyGapX: 64,
  lanes: [
    { maxTerminals: 6, gapY: 300 },
    { maxTerminals: 22, gapY: 310 },
    { maxTerminals: Number.POSITIVE_INFINITY, gapY: 225 },
  ],
} as const;

type Placement = { cx: number; cy: number; width: number; height: number };
type GrandItem = { tile: SpacePreparedTile; x: number };

function laneGap(totalTerminals: number): number {
  const match = LANE_SPACING.lanes.find((item) => totalTerminals <= item.maxTerminals)
    ?? LANE_SPACING.lanes[LANE_SPACING.lanes.length - 1];
  return match.gapY;
}

function orderKidsForLane(
  kids: readonly SpacePreparedTile[],
  members: readonly SpacePreparedTile[],
): SpacePreparedTile[] {
  if (kids.length <= 2) return kids.slice();
  const withGrands: SpacePreparedTile[] = [];
  const plain: SpacePreparedTile[] = [];
  for (const kid of kids) {
    if (members.some((item) => item.parentId === kid.id && item.id !== kid.id)) withGrands.push(kid);
    else plain.push(kid);
  }
  if (withGrands.length === 0 || withGrands.length === kids.length) return kids.slice();
  const count = kids.length;
  const slots: Array<SpacePreparedTile | null> = new Array(count).fill(null);
  if (withGrands.length === 1) {
    const index = Math.min(count - 1, Math.max(1, Math.floor((count - 1) * 0.45)));
    slots[index] = withGrands[0];
  } else if (withGrands.length === 2 && count >= 4) {
    slots[1] = withGrands[0];
    slots[Math.min(count - 1, 3)] = withGrands[1];
  } else {
    for (let index = 0; index < withGrands.length; index += 1) {
      const target = Math.min(count - 1, Math.round(((index + 0.5) / withGrands.length) * (count - 1)));
      let slot = target;
      while (slot < count && slots[slot]) slot += 1;
      if (slot >= count) {
        slot = 0;
        while (slot < count && slots[slot]) slot += 1;
      }
      slots[slot] = withGrands[index];
    }
  }
  let plainIndex = 0;
  for (let index = 0; index < count; index += 1) {
    if (!slots[index]) {
      slots[index] = plain[plainIndex] ?? kids[index];
      plainIndex += 1;
    }
  }
  return slots as SpacePreparedTile[];
}

function arrangeLane(group: SpacePreparedGroup): { placed: Map<string, Placement>; width: number; height: number } | null {
  const S = LANE_SPACING;
  const members = group.members;
  if (members.length === 0) return null;
  const byId = new Map(members.map((member) => [member.id, member]));
  const hasParentInGroup = (member: SpacePreparedTile) =>
    member.parentId !== undefined && member.parentId !== member.id && byId.has(member.parentId);
  const childrenOf = (id: string) => members.filter((member) => member.parentId === id && member.id !== id);
  const placed = new Map<string, Placement>();
  const leads = members.filter((member) => member.kind === "lead");
  const shells = members.filter((member) => member.kind !== "lead" && !hasParentInGroup(member));
  let rightEdge = 0;
  let laneBottom = 0;

  if (leads.length > 0) {
    const lead = leads[0];
    placed.set(lead.id, {
      cx: lead.width * 0.5,
      cy: lead.height * 0.5,
      width: lead.width,
      height: lead.height,
    });
    rightEdge = lead.width;
    laneBottom = lead.height;
    const rawKids = childrenOf(lead.id).filter((kid) => kid.kind !== "lead");
    const kids = orderKidsForLane(rawKids, members);
    const kidsStartX = lead.width + S.kidStartOffsetX;
    let kx = kidsStartX;
    const grandItems: GrandItem[] = [];
    for (const kid of kids) {
      const kidCx = kx + kid.width * 0.5;
      const kidCy = S.kidTop + kid.height * 0.5;
      placed.set(kid.id, { cx: kidCx, cy: kidCy, width: kid.width, height: kid.height });
      rightEdge = Math.max(rightEdge, kx + kid.width);
      laneBottom = Math.max(laneBottom, S.kidTop + kid.height);
      const grands = childrenOf(kid.id).filter((grand) => grand.id !== lead.id
        && grand.id !== kid.id && !kids.some((other) => other.id === grand.id) && !placed.has(grand.id));
      if (grands.length > 0) {
        const totalWidth = grands.reduce((sum, grand) => sum + grand.width, 0) + (grands.length - 1) * S.grandGapX;
        let gx = Math.max(kidsStartX, kidCx - totalWidth * 0.5);
        for (const grand of grands) {
          grandItems.push({ tile: grand, x: gx });
          gx += grand.width + S.grandGapX;
        }
      }
      kx += kid.width + S.kidGapX;
    }
    if (grandItems.length > 0) {
      grandItems.sort((first, second) => first.x - second.x);
      for (let index = 1; index < grandItems.length; index += 1) {
        const previous = grandItems[index - 1];
        const current = grandItems[index];
        if (current.x < previous.x + previous.tile.width + S.grandGapX) {
          current.x = previous.x + previous.tile.width + S.grandGapX;
        }
      }
      const last = grandItems[grandItems.length - 1];
      const maxGrandRight = last.x + last.tile.width;
      if (maxGrandRight > rightEdge && grandItems[0].x > kidsStartX) {
        const pull = Math.min(maxGrandRight - rightEdge, grandItems[0].x - kidsStartX);
        for (const item of grandItems) item.x -= pull;
      }
      const grandTop = S.kidTop + S.grandTopOffset;
      for (const item of grandItems) {
        const grand = item.tile;
        placed.set(grand.id, {
          cx: item.x + grand.width * 0.5,
          cy: grandTop + grand.height * 0.5,
          width: grand.width,
          height: grand.height,
        });
        rightEdge = Math.max(rightEdge, item.x + grand.width);
        laneBottom = Math.max(laneBottom, grandTop + grand.height);
      }
    }
    if (shells.length > 0) {
      const shellX = rightEdge + S.shellGapX;
      const hasSecondRow = grandItems.length > 0;
      const secondRowTop = S.kidTop + S.grandTopOffset;
      for (let index = 0; index < shells.length; index += 1) {
        const shell = shells[index];
        if (placed.has(shell.id)) continue;
        let sx = shellX;
        let sy: number;
        if (index === 0) sy = S.kidTop;
        else if (hasSecondRow && index === 1) sy = secondRowTop;
        else {
          sx = shellX + index * (shell.width + S.shellStepGapX);
          sy = S.kidTop;
        }
        placed.set(shell.id, {
          cx: sx + shell.width * 0.5,
          cy: sy + shell.height * 0.5,
          width: shell.width,
          height: shell.height,
        });
        rightEdge = Math.max(rightEdge, sx + shell.width);
        laneBottom = Math.max(laneBottom, sy + shell.height);
      }
    }
  } else if (shells.length > 0) {
    let sx = 0;
    for (const shell of shells) {
      placed.set(shell.id, {
        cx: sx + shell.width * 0.5,
        cy: shell.height * 0.5,
        width: shell.width,
        height: shell.height,
      });
      sx += shell.width + S.shellOnlyGapX;
      rightEdge = Math.max(rightEdge, sx - S.shellOnlyGapX);
      laneBottom = Math.max(laneBottom, shell.height);
    }
  }

  for (const member of members) {
    if (placed.has(member.id)) continue;
    placed.set(member.id, {
      cx: rightEdge + S.fallbackGapX + member.width * 0.5,
      cy: member.height * 0.5,
      width: member.width,
      height: member.height,
    });
    rightEdge += S.fallbackGapX + member.width;
    laneBottom = Math.max(laneBottom, member.height);
  }
  return { placed, width: rightEdge, height: laneBottom };
}

/** Places each group in a horizontal lane: leader, one row of agents, grands below. */
export function arrangeLanes(groups: readonly SpacePreparedGroup[], totalTerminals: number): SpaceArrangement {
  const rects: SpaceArrangement["rects"] = {};
  const groupBounds: SpaceArrangement["groupBounds"] = {};
  const gapY = laneGap(totalTerminals);
  let laneY = 0;
  for (const group of groups) {
    const lane = arrangeLane(group);
    if (!lane) continue;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const [id, placement] of lane.placed) {
      const rect = {
        x: placement.cx - placement.width * 0.5,
        y: laneY + placement.cy - placement.height * 0.5,
        width: placement.width,
        height: placement.height,
      };
      rects[id] = rect;
      minX = Math.min(minX, rect.x);
      minY = Math.min(minY, rect.y);
      maxX = Math.max(maxX, rect.x + rect.width);
      maxY = Math.max(maxY, rect.y + rect.height);
    }
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      groupBounds[group.id] = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
    laneY += lane.height + gapY;
  }
  return { rects, groupBounds };
}
