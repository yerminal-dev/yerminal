import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { AgentUsageSnapshot } from "./agentUsageFormat";

export type RefreshableAgentId = "codex" | "agy";

export interface AgentRefreshState {
  loading: boolean;
  error: string | null;
}

const IDLE: AgentRefreshState = { loading: false, error: null };
const states: Record<RefreshableAgentId, AgentRefreshState> = {
  codex: IDLE,
  agy: IDLE,
};
const stateListeners = new Set<() => void>();
const snapshotListeners = new Set<(snapshot: AgentUsageSnapshot) => void>();

export function isRefreshableAgent(id: string): id is RefreshableAgentId {
  return id === "codex" || id === "agy";
}

function emitState() {
  for (const listener of stateListeners) listener();
}

function subscribeState(listener: () => void) {
  stateListeners.add(listener);
  return () => { stateListeners.delete(listener); };
}

/** Receives fresh snapshots pushed right after an explicit live limit refresh succeeds. */
export function subscribeRefreshedSnapshot(listener: (snapshot: AgentUsageSnapshot) => void) {
  snapshotListeners.add(listener);
  return () => { snapshotListeners.delete(listener); };
}

export function useAgentRefreshState(id: string): AgentRefreshState {
  return useSyncExternalStore(
    subscribeState,
    () => (isRefreshableAgent(id) ? states[id] : IDLE),
  );
}

/**
 * Triggers one on-demand CLI limit refresh for `tool`. Runs only on explicit click, at most one
 * in-flight call per tool. Failures keep the previous limits visible and surface a short error.
 */
export async function refreshAgentLimits(tool: RefreshableAgentId, enabled: boolean): Promise<void> {
  if (!isTauri() || !enabled || states[tool].loading) return;
  states[tool] = { loading: true, error: null };
  emitState();
  try {
    const snapshot = await invoke<AgentUsageSnapshot>("refresh_agent_usage_limits", { tool, enabled });
    states[tool] = IDLE;
    emitState();
    for (const listener of snapshotListeners) listener(snapshot);
  } catch (reason) {
    const message = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : String(reason);
    states[tool] = { loading: false, error: message || "Could not refresh limits." };
    emitState();
  }
}
