import { boundsOfRects, clampWindowRect, unionRects } from "./spaceCamera";
import type { SpaceLayoutKind, SpaceRect, SpaceTerminalGroup, SpaceTerminalRef } from "./spaceTypes";

export const DEFAULT_WINDOW_WIDTH = 520;
export const DEFAULT_WINDOW_HEIGHT = 340;

export type SpaceLayoutInput = {
  groups: readonly SpaceTerminalGroup[];
  terminals: readonly SpaceTerminalRef[];
  layout: SpaceLayoutKind;
  manual?: Readonly<Record<string, SpaceRect>>;
};

export type SpaceGroupInfo = {
  id: string;
  bounds: SpaceRect;
  label: { x: number; y: number };
  terminalIds: string[];
};

export type SpaceLayoutResult = {
  rects: Record<string, SpaceRect>;
  groupBounds: Record<string, SpaceRect>;
  groups: SpaceGroupInfo[];
  groupOf: Record<string, string>;
  worldBounds: SpaceRect;
};

type Node = {
  id: string;
  width: number;
  height: number;
  parentId?: string;
  x: number;
  y: number;
  outAngle: number;
};

type GroupMembers = { id: string; members: Node[] };

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

function groupMembers(input: SpaceLayoutInput): GroupMembers[] {
  const terminalById = new Map(input.terminals.map((terminal) => [terminal.id, terminal]));
  const seen = new Set<string>();
  const groups: GroupMembers[] = [];
  const makeNode = (id: string): Node => {
    const terminal = terminalById.get(id);
    return {
      id,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
      parentId: terminal?.parentId,
      x: 0,
      y: 0,
      outAngle: 0,
    };
  };
  for (const group of input.groups) {
    const members: Node[] = [];
    for (const id of group.terminalIds) {
      if (!terminalById.has(id) || seen.has(id)) continue;
      seen.add(id);
      members.push(makeNode(id));
    }
    groups.push({ id: group.id, members });
  }
  const ungrouped = input.terminals.filter((terminal) => !seen.has(terminal.id));
  if (ungrouped.length > 0) {
    const existing = groups.find((group) => group.members.length === 0);
    const target = existing ?? { id: "__ungrouped__", members: [] };
    for (const terminal of ungrouped) target.members.push(makeNode(terminal.id));
    if (!existing) groups.push(target);
  }
  return groups.filter((group) => group.members.length > 0);
}

function support(node: Node, angle: number): number {
  return (node.width / 2) * Math.abs(Math.cos(angle)) + (node.height / 2) * Math.abs(Math.sin(angle));
}

function resolveOverlaps(nodes: Node[], gap: number): void {
  for (let iteration = 0; iteration < 80; iteration += 1) {
    let moved = false;
    for (let index = 0; index < nodes.length; index += 1) {
      for (let other = index + 1; other < nodes.length; other += 1) {
        const first = nodes[index];
        const second = nodes[other];
        const overlapX = Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x) + gap;
        const overlapY = Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y) + gap;
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        if (overlapX < overlapY) {
          const shift = overlapX / 2;
          if (first.x + first.width / 2 <= second.x + second.width / 2) {
            first.x -= shift;
            second.x += shift;
          } else {
            first.x += shift;
            second.x -= shift;
          }
        } else {
          const shift = overlapY / 2;
          if (first.y + first.height / 2 <= second.y + second.height / 2) {
            first.y -= shift;
            second.y += shift;
          } else {
            first.y += shift;
            second.y -= shift;
          }
        }
      }
    }
    if (!moved) break;
  }
}

function constellationNodes(members: Node[], groupIndex: number): { rects: Record<string, SpaceRect>; width: number; height: number } {
  const byId = new Map(members.map((node) => [node.id, node]));
  const placed = new Set<string>();
  const childrenOf = (id: string) => members.filter((node) => node.parentId === id && node.id !== id);
  const rootOf = (node: Node) => {
    const seen = new Set<string>([node.id]);
    let current = node;
    while (current.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
      const parent = byId.get(current.parentId)!;
      seen.add(parent.id);
      current = parent;
    }
    return current;
  };
  const roots = members.filter((node) => rootOf(node) === node);
  const baseAngles = [200, 340, 205, 25];
  const base = baseAngles[groupIndex % baseAngles.length] * DEG;
  const gap = 92;

  const placeTree = (node: Node, angleFromParent: number | null) => {
    if (placed.has(node.id)) return;
    placed.add(node.id);
    const children = childrenOf(node.id).filter((child) => !placed.has(child.id));
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      let angle: number;
      if (angleFromParent === null) angle = base + (index * TAU) / Math.max(1, children.length);
      else if (children.length === 1) angle = angleFromParent;
      else angle = angleFromParent + (index - (children.length - 1) / 2) * 100 * DEG;
      const distance = support(node, angle) + support(child, angle) + gap;
      const parentCenterX = node.x + node.width / 2;
      const parentCenterY = node.y + node.height / 2;
      child.x = parentCenterX + Math.cos(angle) * distance - child.width / 2;
      child.y = parentCenterY + Math.sin(angle) * distance - child.height / 2;
      child.outAngle = angle;
      placeTree(child, angle);
    }
  };

  let cursorX = 0;
  for (const root of roots) {
    if (placed.has(root.id)) continue;
    if (placed.size === 0) {
      root.x = -root.width / 2;
      root.y = -root.height / 2;
    } else {
      root.x = cursorX;
      root.y = -root.height / 2;
    }
    root.outAngle = 0;
    placeTree(root, null);
    const currentBounds = boundsOfRects(members.filter((node) => placed.has(node.id)).map(toRect));
    cursorX = currentBounds.x + currentBounds.width + gap;
  }
  for (const node of members) {
    if (placed.has(node.id)) continue;
    node.x = cursorX;
    node.y = 0;
    placed.add(node.id);
    cursorX += node.width + gap;
  }
  resolveOverlaps(members, gap * 0.92);
  const raw = boundsOfRects(members.map(toRect));
  const pad = Math.round(64 + 0.032 * Math.max(raw.width, raw.height));
  const rects: Record<string, SpaceRect> = {};
  for (const node of members) {
    rects[node.id] = {
      x: node.x - raw.x + pad,
      y: node.y - raw.y + pad,
      width: node.width,
      height: node.height,
    };
  }
  return { rects, width: raw.width + pad * 2, height: raw.height + pad * 2 };
}

function depthOf(node: Node, byId: Map<string, Node>): number {
  let depth = 0;
  const seen = new Set<string>([node.id]);
  let current = node;
  while (current.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
    const parent = byId.get(current.parentId)!;
    seen.add(parent.id);
    current = parent;
    depth += 1;
  }
  return depth;
}

function lanesLayout(groups: GroupMembers[]): { rects: Record<string, SpaceRect>; groupBounds: Record<string, SpaceRect> } {
  const maxWidth = DEFAULT_WINDOW_WIDTH;
  const maxHeight = DEFAULT_WINDOW_HEIGHT;
  const gapX = Math.round(70 + 0.065 * maxWidth);
  const padX = Math.round(70 + 0.035 * maxWidth);
  const padY = Math.round(104 + 0.09 * maxHeight);
  const laneGap = Math.round(160 + 0.17 * maxWidth);
  const rects: Record<string, SpaceRect> = {};
  const groupBounds: Record<string, SpaceRect> = {};
  let y = 0;
  for (const group of groups) {
    const byId = new Map(group.members.map((node) => [node.id, node]));
    const ordered = group.members.slice().sort((first, second) => {
      const depthDifference = depthOf(first, byId) - depthOf(second, byId);
      if (depthDifference !== 0) return depthDifference;
      return group.members.indexOf(first) - group.members.indexOf(second);
    });
    const rowHeight = Math.max(...ordered.map((node) => node.height));
    const totalWidth = padX * 2 + ordered.reduce((sum, node) => sum + node.width, 0) + gapX * Math.max(0, ordered.length - 1);
    const laneHeight = rowHeight + padY * 2;
    let x = padX;
    for (const node of ordered) {
      rects[node.id] = {
        x,
        y: y + padY + (rowHeight - node.height) / 2,
        width: node.width,
        height: node.height,
      };
      x += node.width + gapX;
    }
    groupBounds[group.id] = { x: 0, y, width: totalWidth, height: laneHeight };
    y += laneHeight + laneGap;
  }
  return { rects, groupBounds };
}

function constellationsLayout(groups: GroupMembers[]): { rects: Record<string, SpaceRect>; groupBounds: Record<string, SpaceRect> } {
  const layouts = groups.map((group, index) => ({ group, ...constellationNodes(group.members, index) }));
  const columns = 2;
  const gap = 190 + 0.16 * DEFAULT_WINDOW_WIDTH;
  const colWidths = Array.from({ length: columns }, () => 0);
  const rowHeights: number[] = [];
  layouts.forEach((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    colWidths[column] = Math.max(colWidths[column], item.width);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, item.height);
  });
  const colX = colWidths.map((_, index) => colWidths.slice(0, index).reduce((sum, width) => sum + width + gap, 0));
  const rowY = rowHeights.map((_, index) => rowHeights.slice(0, index).reduce((sum, height) => sum + height + gap, 0));
  const rects: Record<string, SpaceRect> = {};
  const groupBounds: Record<string, SpaceRect> = {};
  layouts.forEach((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = colX[column] + (colWidths[column] - item.width) / 2;
    const y = rowY[row] + (rowHeights[row] - item.height) / 2;
    for (const [id, rect] of Object.entries(item.rects)) {
      rects[id] = { ...rect, x: rect.x + x, y: rect.y + y };
    }
    groupBounds[item.group.id] = { x, y, width: item.width, height: item.height };
  });
  return { rects, groupBounds };
}

export function computeSpaceLayout(input: SpaceLayoutInput): SpaceLayoutResult {
  const groups = groupMembers(input);
  const relative = input.layout === "lanes" ? lanesLayout(groups) : constellationsLayout(groups);
  const rects: Record<string, SpaceRect> = { ...relative.rects };
  const groupOf: Record<string, string> = {};
  for (const group of groups) {
    for (const node of group.members) groupOf[node.id] = group.id;
  }
  for (const [id, manual] of Object.entries(input.manual ?? {})) {
    if (!(id in rects)) continue;
    if (![manual.x, manual.y, manual.width, manual.height].every(Number.isFinite)) continue;
    rects[id] = clampWindowRect(manual);
  }
  const groupBounds: Record<string, SpaceRect> = {};
  const groupInfos: SpaceGroupInfo[] = [];
  for (const group of groups) {
    const memberRects = group.members.map((node) => rects[node.id]).filter((rect): rect is SpaceRect => Boolean(rect));
    if (memberRects.length === 0) continue;
    const raw = boundsOfRects(memberRects);
    const pad = Math.round(64 + 0.032 * Math.max(raw.width, raw.height));
    const bounds: SpaceRect = { x: raw.x - pad, y: raw.y - pad, width: raw.width + pad * 2, height: raw.height + pad * 2 };
    // Keep the pre-arranged group box too, so an empty or moved lane keeps its lane corridor.
    const autoBounds = relative.groupBounds[group.id];
    const finalBounds = autoBounds && input.layout === "constellations" ? unionRects(autoBounds, bounds) : bounds;
    groupBounds[group.id] = finalBounds;
    groupInfos.push({ id: group.id, bounds: finalBounds, label: { x: finalBounds.x, y: finalBounds.y }, terminalIds: group.members.map((node) => node.id) });
  }
  const worldBounds = boundsOfRects([...Object.values(rects), ...Object.values(groupBounds)]);
  return { rects, groupBounds, groups: groupInfos, groupOf, worldBounds };
}

function toRect(node: Node): SpaceRect {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

export function nextFreeDrawOrder(ids: readonly string[], previous: readonly string[] = []): string[] {
  const rank = new Map(previous.map((id, index) => [id, index]));
  return ids.slice().sort((first, second) => {
    const firstRank = rank.get(first);
    const secondRank = rank.get(second);
    if (firstRank !== undefined && secondRank !== undefined) return firstRank - secondRank;
    if (firstRank !== undefined) return -1;
    if (secondRank !== undefined) return 1;
    return first.localeCompare(second);
  });
}
