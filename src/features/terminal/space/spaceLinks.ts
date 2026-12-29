export type SpaceAgentState = "running" | "waiting" | "reported" | "exited";
export type SpaceTerminalRef = {
  id: string;
  parentId?: string;
  agentStatus?: SpaceAgentState;
  exited?: boolean;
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
