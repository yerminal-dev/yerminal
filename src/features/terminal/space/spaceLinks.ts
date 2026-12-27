import type { SpaceLayoutKind, SpaceRect } from "./spaceTypes";

export type SpaceAgentState = "running" | "waiting" | "reported" | "exited";
export type SpaceTerminalRef = {
  id: string;
  parentId?: string;
  agentStatus?: SpaceAgentState;
  exited?: boolean;
};

export const LINK_OPACITY: Readonly<Record<SpaceAgentState, number>> = {
  running: 0.75, waiting: 1, reported: 0.9, exited: 0.45,
};

export type SpaceLink = {
  id: string;
  parentId: string;
  childId: string;
  state: SpaceAgentState;
};

export function agentStateFor(terminal: SpaceTerminalRef): SpaceAgentState | null {
  if (terminal.exited || terminal.agentStatus === "exited") return "exited";
  if (terminal.agentStatus === "waiting") return "waiting";
  if (terminal.agentStatus === "reported") return "reported";
  if (terminal.parentId) return terminal.agentStatus ?? "running";
  return null;
}

export function waitingTerminals<T extends SpaceTerminalRef>(terminals: readonly T[], attentionIds: ReadonlySet<string> = new Set()): T[] {
  return terminals.filter((terminal) => !terminal.exited && (terminal.agentStatus === "waiting" || attentionIds.has(terminal.id)));
}

export function buildSpaceLinks(terminals: readonly SpaceTerminalRef[]): SpaceLink[] {
  const byId = new Map(terminals.map((terminal) => [terminal.id, terminal]));
  const links: SpaceLink[] = [];
  for (const terminal of terminals) {
    if (!terminal.parentId) continue;
    if (!byId.has(terminal.parentId) || terminal.parentId === terminal.id) continue;
    links.push({
      id: `${terminal.parentId}->${terminal.id}`,
      parentId: terminal.parentId,
      childId: terminal.id,
      state: agentStateFor(terminal) ?? "running",
    });
  }
  return links;
}

export function linkStateOf(link: SpaceLink, terminals: readonly SpaceTerminalRef[]): SpaceAgentState {
  const child = terminals.find((terminal) => terminal.id === link.childId);
  return child ? agentStateFor(child) ?? link.state : link.state;
}

export function spaceLinkPath(parent: SpaceRect, child: SpaceRect, layout: SpaceLayoutKind, corridorY?: number): string {
  const parentCenter = { x: parent.x + parent.width / 2, y: parent.y + parent.height / 2 };
  const childCenter = { x: child.x + child.width / 2, y: child.y + child.height / 2 };
  const dx = childCenter.x - parentCenter.x;
  const dy = childCenter.y - parentCenter.y;
  const length = Math.hypot(dx, dy) || 1;
  if (layout === "lanes" && corridorY !== undefined) {
    const start = { x: parentCenter.x, y: parent.y + parent.height / 2 + (corridorY < parentCenter.y ? -parent.height / 2 : parent.height / 2) };
    const end = { x: childCenter.x, y: child.y + child.height / 2 + (corridorY < childCenter.y ? -child.height / 2 : child.height / 2) };
    return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${start.x.toFixed(1)} ${corridorY.toFixed(1)}, ${end.x.toFixed(1)} ${corridorY.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  }
  const normalX = -dy / length;
  const normalY = dx / length;
  const bow = 0.09 * length;
  const x0 = parentCenter.x;
  const y0 = parentCenter.y;
  const x3 = childCenter.x;
  const y3 = childCenter.y;
  const x1 = x0 + dx / 3 + normalX * bow;
  const y1 = y0 + dy / 3 + normalY * bow;
  const x2 = x0 + (dx * 2) / 3 + normalX * bow;
  const y2 = y0 + (dy * 2) / 3 + normalY * bow;
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} C ${x1.toFixed(1)} ${y1.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}, ${x3.toFixed(1)} ${y3.toFixed(1)}`;
}

/** Links fade out as the card grows into the terminal (1 until progress 0, 0 from 0.45). */
export function spaceLinkFade(progress: number): number {
  const t = Math.min(1, Math.max(0, (Number.isFinite(progress) ? progress : 0) / 0.45));
  return 1 - t * t * (3 - 2 * t);
}
