import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { AppSettings } from "../settings/SettingsDialog";
import { ConfirmDialog } from "../terminal/TerminalConfirmDialog";
import { useTerminalConfirmRequest } from "../terminal/terminalConfirm";
import { configureAgyStatusLine, useAgyStatusLineReport } from "./agyStatusLine";

type Props = {
  settings: AppSettings;
  onSettingsChange: Dispatch<SetStateAction<AppSettings>>;
  /** Another dialog is open; the question waits for it. */
  blocked: boolean;
};

/**
 * Keeps the Antigravity CLI status line in step with the settings, and asks once before Antigravity CLI's settings file
 * is changed. Escape counts as "Not now". The answer can be changed in Settings > Terminal.
 */
export function AgyStatusLineConsent({ settings, onSettingsChange, blocked }: Props) {
  const report = useAgyStatusLineReport();
  const closeWarningOpen = useTerminalConfirmRequest() !== null;
  const [ready, setReady] = useState(false);
  const enabled = settings.agentUsageEnabled && settings.agyStatusLine === "allowed";

  useEffect(() => {
    if (!isTauri()) return;
    let current = true;
    void configureAgyStatusLine(enabled).then(() => { if (current) setReady(true); });
    return () => { current = false; };
  }, [enabled]);

  const file = report?.settingsFile ?? "~/.gemini/antigravity-cli/settings.json";
  const request = useMemo(() => ({
    title: "Show Antigravity limits?",
    message: `To show your 5-hour and weekly Antigravity limits, yerminal needs to add a status line command to Antigravity CLI's settings file:\n${file}\n\n`
      + "Antigravity CLI then runs this command during sessions and hands it the quota percentages. They stay on this computer. No sign-in or network request is needed. Your built-in status line stays visible.\n\n"
      + "Turning off Agent usage or Antigravity limits in Settings removes the command again.",
    confirmLabel: "Allow",
    cancelLabel: "Not now",
  }), [file]);
  const answer = useCallback((allowed: boolean) => {
    onSettingsChange((current) => ({ ...current, agyStatusLine: allowed ? "allowed" : "denied" }));
  }, [onSettingsChange]);

  if (!ready || !report || !settings.agentUsageEnabled || settings.agyStatusLine || blocked || closeWarningOpen) return null;
  return <ConfirmDialog request={request} onAnswer={answer} />;
}
