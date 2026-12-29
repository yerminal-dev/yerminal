import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type McpState = "connected" | "not_connected" | "not_installed" | "unknown";
export type McpToolId = "claude" | "codex" | "antigravity" | "opencode" | "kimi";
export type McpServer = { name: string; package: string; summary: string; example: string; published: boolean; connected: Record<McpToolId, McpState> };
export type McpStatus = { checking: boolean; servers: McpServer[]; tools: { id: McpToolId; connect: boolean }[] };
export type McpAction = "connect" | "remove";
export type McpPlan = { command: string | null; change: string | null; file: string; fingerprint: string | null };

export const MCP_TOOLS: readonly { id: McpToolId; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "Antigravity" },
  { id: "opencode", label: "OpenCode" },
  { id: "kimi", label: "Kimi" },
];
export const STATE_WORDS: Record<McpState, string> = { connected: "Connected", not_connected: "Not connected", not_installed: "Not installed", unknown: "Could not check" };

/**
 * The servers and where they are connected, read while `checking` is true. The permission is repeated to the backend
 * before the read, and what was read is dropped as soon as checking is off.
 */
export function useMcpStatus(checking: boolean) {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const run = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++run.current;
    try {
      await invoke("mcps_set_checking", { enabled: true });
      const next = await invoke<McpStatus>("mcps_status");
      if (mine !== run.current) return null;
      setStatus(next);
      setFailed(false);
      return next;
    } catch {
      if (mine === run.current) setFailed(true);
      return null;
    }
  }, []);
  useEffect(() => {
    if (checking) void refresh();
    return () => { run.current += 1; setStatus(null); setFailed(false); };
  }, [checking, refresh]);
  return { status: checking ? status : null, failed: checking && failed, refresh };
}
