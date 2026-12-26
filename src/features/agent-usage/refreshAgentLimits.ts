import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { AgentUsageSnapshot } from "./agentUsageFormat";

export type RefreshableAgentId = "codex" | "agy";

export interface AgentRefreshState {
  loading: boolean;
  error: string | null;
}

interface InternalRefreshState extends AgentRefreshState {
  errorAtMs: number | null;
}

const IDLE: AgentRefreshState = { loading: false, error: null };
const states: Record<RefreshableAgentId, InternalRefreshState> = {
  codex: { loading: false, error: null, errorAtMs: null },
  agy: { loading: false, error: null, errorAtMs: null },
};
const snapshots: Record<RefreshableAgentId, AgentRefreshState> = {
  codex: IDLE,
  agy: IDLE,
};
const stateListeners = new Set<() => void>();
const snapshotListeners = new Set<(snapshot: AgentUsageSnapshot) => void>();
let clearGeneration = 0;

export function isRefreshableAgent(id: string): id is RefreshableAgentId {
  return id === "codex" || id === "agy";
}

function setToolState(tool: RefreshableAgentId, next: InternalRefreshState) {
  states[tool] = next;
  snapshots[tool] = !next.loading && next.error === null
    ? IDLE
    : { loading: next.loading, error: next.error };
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
    () => (isRefreshableAgent(id) ? snapshots[id] : IDLE),
  );
}

/** Clears stale refresh errors (e.g. when Agent usage is turned off). */
export function clearAllRefreshErrors(): void {
  clearGeneration += 1;
  for (const tool of ["codex", "agy"] as const) {
    if (states[tool].error !== null) {
      setToolState(tool, { loading: states[tool].loading, error: null, errorAtMs: null });
    }
  }
}

/** Drops stale refresh errors once a disabled snapshot or newer limits for that tool arrive. */
export function reconcileRefreshErrors(snapshot: AgentUsageSnapshot): void {
  if (snapshot.status === "disabled") {
    clearAllRefreshErrors();
    return;
  }
  for (const agent of snapshot.agents) {
    if (!isRefreshableAgent(agent.id)) continue;
    const current = states[agent.id];
    if (current.error !== null && current.errorAtMs !== null && agent.limits && agent.limits.observedAtMs > current.errorAtMs) {
      setToolState(agent.id, { loading: current.loading, error: null, errorAtMs: null });
    }
  }
}

/**
 * Triggers one on-demand CLI limit refresh for `tool`. Runs only on explicit click, at most one
 * in-flight call per tool. Failures keep the previous limits visible and surface a short error.
 */
export async function refreshAgentLimits(tool: RefreshableAgentId, enabled: boolean): Promise<void> {
  if (!isTauri() || !enabled || states[tool].loading) return;
  const gen = clearGeneration;
  setToolState(tool, { loading: true, error: null, errorAtMs: null });
  try {
    const snapshot = await invoke<AgentUsageSnapshot>("refresh_agent_usage_limits", { tool, enabled });
    setToolState(tool, { loading: false, error: null, errorAtMs: null });
    if (gen === clearGeneration) {
      for (const listener of snapshotListeners) listener(snapshot);
    }
  } catch (reason) {
    const message = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : String(reason);
    if (gen !== clearGeneration) {
      setToolState(tool, { loading: false, error: null, errorAtMs: null });
      return;
    }
    setToolState(tool, {
      loading: false,
      error: message || "Could not refresh limits.",
      errorAtMs: Date.now(),
    });
  }
}
