import type { Terminal } from "@xterm/xterm";
import { readClipboard, writeClipboard } from "./terminalClipboard";
import {
  activeOtherTerminalHosts,
  clipboardShortcutAction,
  clipboardShortcutTargetAllowed,
  eligibleClipboardTerminalCount,
  isTargetInsideAnyTerminal,
  isTargetInsideOtherTerminal,
  registerClipboardTerminal,
  terminalBlockedByModal,
} from "./terminalClipboardShortcut";

type TerminalClipboardOptions = {
  terminal: Terminal;
  host: HTMLElement;
  isVisible: () => boolean;
  isActive: () => boolean;
  acceptsInput: () => boolean;
  notify: (message: string) => void;
  isDisposed: () => boolean;
};

export type TerminalClipboardController = {
  dispose: () => void;
  setInputReady: () => void;
  markExited: () => void;
  markFailedToStart: () => void;
};

const CANCEL_SWITCH = "Paste cancelled: you switched to another terminal";
const CLOSE_DIALOG = "Close the open dialog first";
const DID_NOT_START = "The terminal did not start";

type PasteOrigin = {
  focusAtPress: Element | null;
  activeOtherHosts: Element[];
};

type PendingPaste = {
  text: string;
  origin: PasteOrigin;
};

function isTextField(element: Element): boolean {
  return element instanceof HTMLInputElement
    || element instanceof HTMLTextAreaElement
    || element instanceof HTMLSelectElement
    || (element instanceof HTMLElement && element.isContentEditable)
    || Boolean(element.closest('input, textarea, select, [contenteditable="true"]'));
}

export function createTerminalClipboardController({ terminal, host, isVisible, isActive, acceptsInput, notify, isDisposed }: TerminalClipboardOptions): TerminalClipboardController {
  let inputReady = false;
  let terminalExited = false;
  let terminalFailed = false;
  const pendingPastes: PendingPaste[] = [];
  let pasteChain: Promise<void> = Promise.resolve();
  const handledEvents = new WeakSet<KeyboardEvent>();

  const mouseReportingActive = () => {
    const mode = (terminal as unknown as { modes?: { mouseTrackingMode?: string } }).modes?.mouseTrackingMode;
    return Boolean(mode && mode !== "none");
  };

  const copySelection = async () => {
    if (isDisposed()) return;
    if (!terminal.hasSelection()) {
      notify(mouseReportingActive() ? "Nothing selected to copy. Hold Shift while selecting to copy from this program." : "Nothing selected to copy");
      return;
    }
    const selection = terminal.getSelection();
    if (!selection) {
      notify("Nothing selected to copy");
      return;
    }
    if (!(await writeClipboard(selection)) && !isDisposed()) notify("Could not copy to the clipboard");
  };

  const visibleAndAccepts = () => isVisible() && acceptsInput();

  const pasteIntoTerminal = (text: string) => {
    terminal.paste(text);
    terminal.focus();
  };

  const capturePasteOrigin = (): PasteOrigin => ({
    focusAtPress: document.activeElement instanceof Element ? document.activeElement : null,
    activeOtherHosts: activeOtherTerminalHosts(host),
  });

  const pasteDropMessage = (origin: PasteOrigin): string | null => {
    if (terminalFailed) return DID_NOT_START;
    if (!visibleAndAccepts()) return CANCEL_SWITCH;
    if (terminalBlockedByModal(host)) return CLOSE_DIALOG;
    const active = document.activeElement;
    if (active instanceof Element && active !== origin.focusAtPress && !host.contains(active)
      && (isTargetInsideOtherTerminal(active, host) || isTextField(active))) {
      return CANCEL_SWITCH;
    }
    if (activeOtherTerminalHosts(host).some((other) => !origin.activeOtherHosts.includes(other))) return CANCEL_SWITCH;
    if (terminalExited) return "The terminal has exited";
    return null;
  };

  const flushPendingPastes = () => {
    if (!inputReady || isDisposed()) return;
    while (pendingPastes.length > 0) {
      const pending = pendingPastes.shift()!;
      if (isDisposed()) return;
      const drop = pasteDropMessage(pending.origin);
      if (drop) {
        notify(drop);
        continue;
      }
      pasteIntoTerminal(pending.text);
    }
  };

  const enqueuePaste = (text: string, origin: PasteOrigin) => {
    if (!text || isDisposed()) return;
    if (terminalFailed) {
      notify(DID_NOT_START);
      return;
    }
    if (!inputReady) {
      pendingPastes.push({ text, origin });
      return;
    }
    const drop = pasteDropMessage(origin);
    if (drop) {
      notify(drop);
      return;
    }
    pasteIntoTerminal(text);
  };

  const pasteFromClipboard = (origin: PasteOrigin) => {
    pasteChain = pasteChain.then(async () => {
      if (isDisposed()) return;
      if (terminalFailed) {
        notify(DID_NOT_START);
        return;
      }
      if (terminalExited) {
        notify("The terminal has exited");
        return;
      }
      const result = await readClipboard();
      if (isDisposed()) return;
      if (!result.ok) {
        notify(result.reason === "error" ? "Could not read the clipboard" : "The clipboard has no text");
        return;
      }
      enqueuePaste(result.text, origin);
    }).catch(() => {});
  };

  const outsideEligible = () => !isDisposed() && isVisible() && isActive() && acceptsInput();

  const invoke = (action: "copy" | "paste") => {
    if (action === "copy") void copySelection();
    else pasteFromClipboard(capturePasteOrigin());
  };

  const handleShortcut = (event: KeyboardEvent, fromXterm: boolean) => {
    const action = clipboardShortcutAction(event);
    if (!action) return false;
    const target = event.target;
    const insideOwnHost = fromXterm || (target instanceof Node && host.contains(target));
    if (insideOwnHost) {
      // A terminal always owns its own Ctrl+Shift+C/V: never let it fall through as ^C/^V.
      event.preventDefault();
      if (handledEvents.has(event)) return true;
      handledEvents.add(event);
      if (event.repeat || isDisposed()) return true;
      if (terminalBlockedByModal(host)) {
        notify(CLOSE_DIALOG);
        return true;
      }
      if (!visibleAndAccepts()) return true;
      invoke(action);
      return true;
    }
    if (isTargetInsideAnyTerminal(target)) return false;
    if (!outsideEligible() || !clipboardShortcutTargetAllowed(target, host)) return false;
    if (eligibleClipboardTerminalCount() !== 1) return false;
    event.preventDefault();
    if (handledEvents.has(event)) return true;
    handledEvents.add(event);
    if (event.repeat || isDisposed()) return true;
    invoke(action);
    return true;
  };

  const handleWindowKeyDown = (event: KeyboardEvent) => {
    if (handleShortcut(event, false)) event.stopPropagation();
  };

  terminal.attachCustomKeyEventHandler((event) => (handleShortcut(event, true) ? false : true));
  window.addEventListener("keydown", handleWindowKeyDown, true);
  const unregister = registerClipboardTerminal({ host: () => host, isEligible: outsideEligible, isActive });

  return {
    dispose() {
      unregister();
      window.removeEventListener("keydown", handleWindowKeyDown, true);
    },
    setInputReady() {
      inputReady = true;
      flushPendingPastes();
    },
    markExited() {
      terminalExited = true;
    },
    markFailedToStart() {
      const hadPending = pendingPastes.length > 0;
      terminalFailed = true;
      pendingPastes.length = 0;
      if (hadPending) notify(DID_NOT_START);
    },
  };
}
