import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ClaudeStatusLineReport } from "./claudeStatusLine";

/** Result of the `configure_agy_status_line` command. */
export type AgyStatusLineReport = ClaudeStatusLineReport;

let report: AgyStatusLineReport | null = null;
let queue: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Adds the status line to Antigravity CLI's settings, or removes it. Calls run one after another, so the last one wins. */
export function configureAgyStatusLine(enabled: boolean): Promise<void> {
  queue = queue
    .then(() => invoke<AgyStatusLineReport | undefined>("configure_agy_status_line", { enabled }))
    .catch((error): AgyStatusLineReport => ({ state: "failed", settingsFile: null, error: String(error) }))
    .then((next) => {
      report = next ?? null;
      for (const listener of listeners) listener();
    });
  return queue;
}

export function useAgyStatusLineReport(): AgyStatusLineReport | null {
  return useSyncExternalStore(subscribe, () => report);
}

/** Why the status line is not there although the user allowed it; null when nothing is wrong. */
export function agyStatusLineProblem(current: AgyStatusLineReport | null): string | null {
  if (current?.state === "own") return "Antigravity CLI already has a status line of your own, and yerminal does not replace it.";
  if (current?.state === "removed") return "The yerminal status line was removed from Antigravity CLI's settings. Turn Antigravity limits off and on in Settings > Terminal to add it again.";
  if (current?.state === "failed") return current.error ?? "The status line could not be set up.";
  return null;
}

/** Shown in place of the Antigravity limits while there are none. */
export function agyLimitsNote(current: AgyStatusLineReport | null): string {
  if (current?.state === "off") return "Not available: yerminal does not have your permission to read Antigravity limits. Turn on Antigravity limits in Settings > Terminal.";
  const problem = agyStatusLineProblem(current);
  return problem ? `Not available. ${problem}` : "Not available yet. Limits appear while Antigravity CLI is running.";
}
