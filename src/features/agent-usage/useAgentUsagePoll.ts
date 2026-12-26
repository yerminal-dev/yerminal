import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { usePageVisible } from "../../shell/usePageVisible";
import type { AgentUsageSnapshot } from "./agentUsageFormat";
import {
  clearAllRefreshErrors,
  reconcileRefreshErrors,
  subscribeRefreshedSnapshot,
} from "./refreshAgentLimits";

export const USAGE_REFRESH_MS = 15_000;

export interface UsageState {
  snapshot: AgentUsageSnapshot | null;
  error: string | null;
}

/**
 * Polls agent_usage_snapshot every USAGE_REFRESH_MS while `active` and the page is visible. The backend reads the local logs
 * only while `enabled` is true, so the flag is forwarded and not used to stop the poll.
 */
export function useAgentUsagePoll(enabled: boolean, active: boolean): UsageState {
  const [snapshot, setSnapshot] = useState<AgentUsageSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visible = usePageVisible();

  useEffect(() => {
    if (!enabled) clearAllRefreshErrors();
  }, [enabled]);

  useEffect(() => {
    if (!active || !isTauri() || !visible) return;
    let mounted = true;
    let inFlight = false;
    const unsubscribeRefresh = subscribeRefreshedSnapshot((next) => {
      if (mounted) {
        setSnapshot(next);
        setError(null);
      }
    });
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await invoke<AgentUsageSnapshot>("agent_usage_snapshot", { enabled });
        reconcileRefreshErrors(result);
        if (mounted) {
          setSnapshot(result);
          setError(null);
        }
      } catch (reason) {
        if (mounted) setError(String(reason));
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), USAGE_REFRESH_MS);
    return () => {
      mounted = false;
      unsubscribeRefresh();
      window.clearInterval(interval);
    };
  }, [active, enabled, visible]);

  return { snapshot, error };
}
