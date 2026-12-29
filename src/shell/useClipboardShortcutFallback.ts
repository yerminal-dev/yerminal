import { useEffect, useRef } from "react";
import { clipboardShortcutAction, clipboardShortcutTargetAllowed } from "../features/terminal/terminalClipboardShortcut";

/** Ctrl+Shift+C/V when no visible, active terminal can take it: never paste into a hidden terminal. */
export function useClipboardShortcutFallback(showToast: (message: string) => void) {
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (!clipboardShortcutAction(event) || event.defaultPrevented) return;
      if (!clipboardShortcutTargetAllowed(event.target)) return;
      event.preventDefault();
      if (event.repeat) return;
      showToastRef.current("Click a terminal first");
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
}
