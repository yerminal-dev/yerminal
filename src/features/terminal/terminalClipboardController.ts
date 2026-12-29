import type { Terminal } from "@xterm/xterm";
import { readClipboard, writeClipboard } from "./terminalClipboard";
import {
  clipboardShortcutAction,
  clipboardShortcutTargetAllowed,
  eligibleClipboardTerminalCount,
  isTargetInsideAnyTerminal,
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
};

export function createTerminalClipboardController({ terminal, host, isVisible, isActive, acceptsInput, notify, isDisposed }: TerminalClipboardOptions): TerminalClipboardController {
  let inputReady = false;
  let terminalExited = false;
  const pendingPastes: string[] = [];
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

  const flushPendingPastes = () => {
    if (!inputReady || isDisposed()) return;
    while (pendingPastes.length > 0) {
      const text = pendingPastes.shift()!;
      if (!visibleAndAccepts()) {
        notify("Click a terminal first");
        continue;
      }
      if (terminalExited) {
        notify("The terminal has exited");
        continue;
      }
      if (terminalBlockedByModal(host)) continue;
      pasteIntoTerminal(text);
    }
  };

  const enqueuePaste = (text: string) => {
    if (!text || isDisposed()) return;
    if (!inputReady) {
      pendingPastes.push(text);
      return;
    }
    if (!visibleAndAccepts()) {
      notify("Click a terminal first");
      return;
    }
    if (terminalExited) {
      notify("The terminal has exited");
      return;
    }
    if (terminalBlockedByModal(host)) return;
    pasteIntoTerminal(text);
  };

  const pasteFromClipboard = () => {
    pasteChain = pasteChain.then(async () => {
      if (isDisposed()) return;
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
      enqueuePaste(result.text);
    }).catch(() => {});
  };

  const outsideEligible = () => !isDisposed() && isVisible() && isActive() && acceptsInput();

  const invoke = (action: "copy" | "paste") => {
    if (action === "copy") void copySelection();
    else pasteFromClipboard();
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
      if (terminalBlockedByModal(host) || !visibleAndAccepts()) return true;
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
  const unregister = registerClipboardTerminal({ host: () => host, isEligible: outsideEligible });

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
  };
}
