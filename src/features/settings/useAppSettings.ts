import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { normalizeSubAgentDefaults } from "./subAgentDefaults";
import { applyInterfaceSize } from "./interfaceSize";
import { readAppSettings, SETTINGS_KEY } from "./appSettings";
import type { AppSettings } from "./SettingsDialog";

export function useAppSettings() {
  const [settings, setSettings] = useState<AppSettings>(readAppSettings);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.style.setProperty("--editor-font-family", settings.editorFontFamily);
    root.style.setProperty("--editor-font-size", settings.editorFontSize + "px");
    root.style.setProperty("--terminal-font-family", settings.terminalFontFamily);
    root.style.setProperty("--terminal-font-size", settings.terminalFontSize + "px");
    applyInterfaceSize(root, settings.interfaceSize ?? "default");
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* Retain settings in memory. */ }
  }, [settings]);
  // The backend starts with MCP checking off; the stored permission is repeated to it.
  useEffect(() => {
    if (isTauri()) void Promise.resolve(invoke("mcps_set_checking", { enabled: settings.mcpCheck === true })).catch(() => undefined);
  }, [settings.mcpCheck]);
  // The backend starts the sub-agents, so it needs their defaults.
  useEffect(() => {
    void Promise.resolve(invoke("configure_sub_agent_defaults", { defaults: normalizeSubAgentDefaults(settings.subAgents) })).catch(() => undefined);
  }, [settings.subAgents]);
  return [settings, setSettings] as const;
}
