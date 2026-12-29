import { cleanCardOutputPreview } from "../space/spaceCardText";
import type { TerminalSession } from "../terminalTypes";
import { parseOrbitPrompt } from "./orbitChoices";
import type { OrbitCardData, OrbitChoice, OrbitStatus } from "./orbitTypes";

export { minimizeIdle } from "./orbitPrefs";

export const ORBIT_UNGROUPED_ID = "__ungrouped__";

export type OrbitGroupRef = { id: string; name?: string; terminalIds: readonly string[] };

export type BuildOrbitCardsInput = {
  terminals: readonly TerminalSession[];
  attentionIds: ReadonlySet<string>;
  minimizedIds: readonly string[];
  linesOf: (id: string) => readonly string[];
  now: number;
  lineCountOf?: (id: string) => number;
  isActive?: (id: string) => boolean;
  groups?: readonly OrbitGroupRef[];
};

export function resolveOrbitUngroupedId(groups: readonly OrbitGroupRef[]): string {
  const used = new Set(groups.map((group) => group.id));
  let id = ORBIT_UNGROUPED_ID;
  let suffix = 1;
  while (used.has(id)) {
    id = `${ORBIT_UNGROUPED_ID}-${suffix}`;
    suffix += 1;
  }
  return id;
}

export function resolveOrbitGroupMap(
  terminals: readonly TerminalSession[],
  groups?: readonly OrbitGroupRef[],
): { byTerminalId: Map<string, string>; ungroupedId: string; activeGroupCount: number } {
  const byTerminalId = new Map<string, string>();
  if (!groups) return { byTerminalId, ungroupedId: ORBIT_UNGROUPED_ID, activeGroupCount: 0 };
  const ungroupedId = resolveOrbitUngroupedId(groups);
  const membership = new Map<string, string>();
  for (const group of groups) {
    for (const terminalId of group.terminalIds) {
      if (!membership.has(terminalId)) membership.set(terminalId, group.id);
    }
  }
  const activeGroups = new Set<string>();
  for (const terminal of terminals) {
    const groupId = membership.get(terminal.id) ?? ungroupedId;
    byTerminalId.set(terminal.id, groupId);
    activeGroups.add(groupId);
  }
  return { byTerminalId, ungroupedId, activeGroupCount: activeGroups.size };
}

function resolveStatus(terminal: TerminalSession, attention: boolean, hasLiveDescendant: boolean, outputActive: () => boolean): OrbitStatus {
  if (attention || terminal.agentStatus === "waiting") return "waiting";
  if (terminal.exited || terminal.agentStatus === "exited" || terminal.agentStatus === "reported") return "done";
  if (!terminal.profileId) return hasLiveDescendant || outputActive() ? "running" : "idle";
  return "running";
}

function formatElapsed(openedAt: number | undefined, now: number): string {
  if (typeof openedAt !== "number" || !Number.isFinite(openedAt) || !Number.isFinite(now)) return "";
  const seconds = Math.max(0, Math.floor((now - openedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function meaningfulLine(line: string): string {
  const cleaned = cleanCardOutputPreview(line);
  if (!cleaned) return "";
  if (/^[$%#❯›»>]+$/.test(cleaned)) return "";
  if (/^[│┃║|╭╮╰╯┌┐└┘├┤┬┴┼─━═\-_=+~]+$/.test(cleaned)) return "";
  return cleaned;
}

function isOptionLine(line: string): boolean {
  const stripped = line.trim().replace(/^[│┃║|]/, "").replace(/[│┃║|]$/, "").trim();
  return /^[❯›>]?[ \t]*[1-9][.)][ \t]+\S/.test(stripped);
}

function taskOf(terminal: TerminalSession, lines: readonly string[], skipOptionLines: boolean): string {
  if (terminal.agentStatus === "reported") {
    const report = terminal.agentReport?.trim();
    if (report) return report;
  }
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (skipOptionLines && isOptionLine(lines[index] ?? "")) continue;
    const line = meaningfulLine(lines[index] ?? "");
    if (line) return line;
  }
  return "";
}

function parentIdOf(terminal: TerminalSession): string | undefined {
  const parentId = terminal.parentId?.trim();
  if (!parentId || parentId === terminal.id) return undefined;
  return parentId;
}

function depthOf(terminal: TerminalSession, byId: ReadonlyMap<string, TerminalSession>): number {
  let depth = 0;
  let current = terminal;
  const seen = new Set<string>();
  while (true) {
    const parentId = parentIdOf(current);
    if (!parentId) return depth;
    if (seen.has(current.id)) return 0;
    seen.add(current.id);
    depth += 1;
    const parent = byId.get(parentId);
    if (!parent) return depth;
    current = parent;
  }
}

function countOf(id: string, lines: readonly string[], lineCountOf?: (id: string) => number): number {
  if (!lineCountOf) return lines.length;
  const value = lineCountOf(id);
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function isLiveDescendantCandidate(terminal: TerminalSession): boolean {
  return !terminal.exited && (terminal.agentStatus === undefined || terminal.agentStatus === "running" || terminal.agentStatus === "waiting");
}

export function buildOrbitCards(input: BuildOrbitCardsInput): OrbitCardData[] {
  const { terminals, attentionIds, linesOf, now, lineCountOf, isActive, groups } = input;
  const minimizedSet = new Set(input.minimizedIds);
  const groupInfo = resolveOrbitGroupMap(terminals, groups);
  const assignGroups = groupInfo.activeGroupCount >= 2;
  const byId = new Map<string, TerminalSession>();
  const children = new Map<string, string[]>();
  for (const terminal of terminals) {
    byId.set(terminal.id, terminal);
    const parentId = parentIdOf(terminal);
    if (!parentId) continue;
    const list = children.get(parentId);
    if (list) list.push(terminal.id);
    else children.set(parentId, [terminal.id]);
  }
  const hasLiveDescendant = (id: string): boolean => {
    const stack = [...(children.get(id) ?? [])];
    const seen = new Set<string>([id]);
    while (stack.length > 0) {
      const childId = stack.pop()!;
      if (seen.has(childId)) continue;
      seen.add(childId);
      const child = byId.get(childId);
      if (!child) continue;
      if (isLiveDescendantCandidate(child)) return true;
      const next = children.get(childId);
      if (next) stack.push(...next);
    }
    return false;
  };

  const satelliteById = new Map<string, boolean>();
  const linesById = new Map<string, readonly string[]>();
  const childCounts = new Map<string, number>();

  for (const terminal of terminals) {
    const lines = linesOf(terminal.id) ?? [];
    linesById.set(terminal.id, lines);
    const parentId = parentIdOf(terminal);
    const parent = parentId ? byId.get(parentId) : undefined;
    const satellite = Boolean(parent && !minimizedSet.has(parent.id) && depthOf(terminal, byId) >= 2);
    satelliteById.set(terminal.id, satellite);
    if (satellite && !minimizedSet.has(terminal.id) && parentId) {
      childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
    }
  }

  return terminals.map((terminal) => {
    const status = resolveStatus(terminal, attentionIds.has(terminal.id), hasLiveDescendant(terminal.id), () => isActive?.(terminal.id) === true);
    const lines = linesById.get(terminal.id) ?? [];
    const prompt = status === "waiting" ? parseOrbitPrompt(lines) : null;
    const choices: readonly OrbitChoice[] = prompt?.choices ?? [];
    const parentId = parentIdOf(terminal);
    const parent = parentId ? byId.get(parentId) : undefined;
    const parentName = parentId ? (parent?.name || terminal.parentName?.trim() || "") : "";
    const role = terminal.profileId?.trim() || terminal.shellLabel?.trim() || "";
    const time = status === "waiting" ? "Waiting"
      : status === "done" ? "Done"
        : status === "idle" ? "Idle"
          : formatElapsed(terminal.openedAt, now);
    const task = prompt ? prompt.question : taskOf(terminal, lines, status === "waiting");
    return {
      id: terminal.id,
      name: terminal.name,
      role,
      status,
      time,
      task,
      ...(prompt?.context ? { context: prompt.context } : {}),
      lineCount: countOf(terminal.id, lines, lineCountOf),
      choices,
      ...(parentId ? { parentId } : {}),
      ...(parentName ? { parentName } : {}),
      satellite: satelliteById.get(terminal.id) ?? false,
      childCount: childCounts.get(terminal.id) ?? 0,
      minimized: minimizedSet.has(terminal.id),
      ...(assignGroups ? { groupId: groupInfo.byTerminalId.get(terminal.id) } : {}),
    };
  });
}
