export type ClipboardShortcutAction = "copy" | "paste";

export function clipboardShortcutAction(event: KeyboardEvent): ClipboardShortcutAction | null {
  if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === "c" || event.code === "KeyC") return "copy";
  if (key === "v" || event.code === "KeyV") return "paste";
  return null;
}

export function clipboardShortcutTargetAllowed(target: EventTarget | null, terminalHost?: Element | null): boolean {
  if (document.querySelector('[aria-modal="true"]')) return false;
  if (!(target instanceof Element)) return true;
  if (terminalHost?.contains(target)) return true;
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], .monaco-code-editor')) return false;
  if (target.closest(".xterm-helper-textarea")) return true;
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return false;
  return true;
}

const eligibleTerminals = new Set<() => boolean>();

export function registerClipboardTerminal(isEligible: () => boolean): () => void {
  eligibleTerminals.add(isEligible);
  return () => { eligibleTerminals.delete(isEligible); };
}

export function eligibleClipboardTerminalCount(): number {
  let count = 0;
  for (const isEligible of eligibleTerminals) {
    if (isEligible()) count += 1;
  }
  return count;
}
