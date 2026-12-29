export type ClipboardShortcutAction = "copy" | "paste";

function isLatinLetter(key: string): boolean {
  return /^\p{Script=Latin}$/u.test(key);
}

export function clipboardShortcutAction(event: KeyboardEvent): ClipboardShortcutAction | null {
  if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return null;
  const key = event.key.toLowerCase();
  const fallbackCode = !isLatinLetter(event.key);
  if (key === "c" || (fallbackCode && event.code === "KeyC")) return "copy";
  if (key === "v" || (fallbackCode && event.code === "KeyV")) return "paste";
  return null;
}

function openModals(): Element[] {
  return Array.from(document.querySelectorAll('[aria-modal="true"]'));
}

export function terminalBlockedByModal(terminalHost: Element | null): boolean {
  const modals = openModals();
  if (modals.length === 0) return false;
  return !terminalHost || modals.some((modal) => !modal.contains(terminalHost));
}

function containingDialog(element: Element | null): Element | null {
  return element?.closest('[role="dialog"], [role="alertdialog"]') ?? null;
}

export function clipboardShortcutTargetAllowed(target: EventTarget | null, terminalHost?: Element | null): boolean {
  if (!(target instanceof Element)) {
    if (terminalHost) return !terminalBlockedByModal(terminalHost);
    return openModals().length === 0;
  }
  if (terminalHost?.contains(target)) return true;
  if (terminalHost) {
    if (terminalBlockedByModal(terminalHost)) return false;
  } else if (openModals().length > 0) {
    return false;
  }
  if (target.closest('[role="menu"], .monaco-code-editor')) return false;
  const targetDialog = containingDialog(target);
  if (targetDialog) {
    const terminalDialog = terminalHost ? containingDialog(terminalHost) : null;
    if (!terminalDialog || !terminalDialog.contains(target)) return false;
  }
  if (target.closest(".xterm-helper-textarea")) return true;
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return false;
  return true;
}

type ClipboardTerminal = {
  host: () => Element | null;
  isEligible: () => boolean;
  isActive: () => boolean;
};

const clipboardTerminals = new Set<ClipboardTerminal>();

export function registerClipboardTerminal(terminal: ClipboardTerminal): () => void {
  clipboardTerminals.add(terminal);
  return () => { clipboardTerminals.delete(terminal); };
}

export function eligibleClipboardTerminalCount(): number {
  let count = 0;
  for (const terminal of clipboardTerminals) {
    if (terminal.isEligible()) count += 1;
  }
  return count;
}

export function isTargetInsideAnyTerminal(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  for (const terminal of clipboardTerminals) {
    if (terminal.host()?.contains(target)) return true;
  }
  return false;
}

export function isTargetInsideOtherTerminal(target: EventTarget | null, ownHost: Element): boolean {
  if (!(target instanceof Node)) return false;
  for (const terminal of clipboardTerminals) {
    const terminalHost = terminal.host();
    if (terminalHost && terminalHost !== ownHost && terminalHost.contains(target)) return true;
  }
  return false;
}

export function activeOtherTerminalHosts(ownHost: Element): Element[] {
  const hosts: Element[] = [];
  for (const terminal of clipboardTerminals) {
    const terminalHost = terminal.host();
    if (terminalHost && terminalHost !== ownHost && terminal.isActive()) hosts.push(terminalHost);
  }
  return hosts;
}
