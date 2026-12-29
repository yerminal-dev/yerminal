import { useCallback, useState } from "react";
import { useOpenMcps } from "../mcps/openMcps";
import type { SectionId } from "./SettingsDialog";

/** Whether Settings is open and on which section, also when a far place asks for the MCPs page. */
export function useSettingsDialog() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<SectionId>("appearance");
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  useOpenMcps(() => { setSettingsInitialSection("mcps"); setSettingsOpen(true); });
  return { settingsOpen, setSettingsOpen, settingsInitialSection, setSettingsInitialSection, closeSettings };
}
