import { useEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { rendererQueue } from "./rendererQueue";
import { readClipboard, writeClipboard } from "./terminalClipboard";
import { clipboardShortcutAction, clipboardShortcutTargetAllowed, eligibleClipboardTerminalCount, registerClipboardTerminal } from "./terminalClipboardShortcut";
import { createTerminalInputQueue } from "./terminalInput";
import { registerUrlLinks } from "./terminalLinks";
import { openTerminalOutput, type TerminalOutputAttachment } from "./terminalOutput";
import { DEFAULT_TERMINAL_SCROLLBACK, normalizeTerminalScrollback } from "./terminalScrollback";
import { webglRenderers, type TerminalRendererHandle } from "./terminalRenderer";
import { registerTerminalScreen } from "./space/terminalScreens";
import { clearTerminalPreview, PREVIEW_OFFSCREEN_INTERVAL_MS, previewPublishInterval, publishTerminalLines, terminalTailLines, type PreviewBuffer } from "./space/spacePreviewStore";
import "@xterm/xterm/css/xterm.css";

type ShellKind = "powershell" | "bash" | "zsh";
type TerminalPaneProps = {
  sessionId: string;
  shell: ShellKind;
  profileId?: string;
  workingDirectory: string | null;
  active: boolean;
  visible: boolean;
  detail?: "near" | "mid" | "far";
  interactive?: boolean;
  onLinkHint?: (message: string) => void;
  onNotice?: (message: string) => void;
  onFocus: (sessionId: string) => void;
  onExit: (sessionId: string, options?: TerminalExitOptions) => void;
  startCommand?: string;
  focusOnStart?: boolean;
};
// Run commands already written in this app run. A pane that mounts again for the same session must not run them twice.
const startCommandSent = new Set<string>();
/** startFailed: the shell could not start at all (not a process that ran and ended). */
/** Size of the last pane that was fitted on screen: the best guess for a terminal that starts in a hidden pane. */
let lastVisibleSize: { cols: number; rows: number } | null = null;

export type TerminalExitOptions = { startFailed?: boolean };

export function TerminalPane({ sessionId, shell, profileId, workingDirectory, active, visible, detail, interactive = true, onLinkHint, onNotice, onFocus, onExit, startCommand, focusOnStart }: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const resizeSyncRef = useRef<(immediate?: boolean) => void>(() => {});
  const activeRef = useRef(active);
  // "Focus after opening" off: the first focus this pane would take on open is skipped; later activations focus as usual.
  const suppressFocusRef = useRef(focusOnStart === false);
  const visibleRef = useRef(visible);
  const detailRef = useRef(detail);
  const interactiveRef = useRef(interactive);
  const previousEffectRef = useRef<{ visible: boolean; active: boolean; detail: typeof detail; interactive: boolean } | null>(null);
  const rendererSyncRef = useRef<() => void>(() => {});
  const previewFlushRef = useRef<() => void>(() => {});
  const onLinkHintRef = useRef(onLinkHint);
  const onNoticeRef = useRef(onNotice);
  const onFocusRef = useRef(onFocus);
  const onExitRef = useRef(onExit);
  const linkHintShownRef = useRef(false);
  activeRef.current = active;
  visibleRef.current = visible;
  detailRef.current = detail;
  interactiveRef.current = interactive;
  onLinkHintRef.current = onLinkHint;
  onNoticeRef.current = onNotice;
  onFocusRef.current = onFocus;
  onExitRef.current = onExit;

  useEffect(() => {
    if (!hostRef.current) return;

    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Code", Consolas, monospace',
      fontSize: 13,
      scrollback: DEFAULT_TERMINAL_SCROLLBACK,
      // ConPTY re-emits lines itself on resize; tell xterm so it does not also reflow them (garbled or erased lines).
      ...(/Windows/i.test(navigator.userAgent) ? { windowsPty: { backend: "conpty" as const, buildNumber: 22621 } } : {}),
      allowProposedApi: false,
      theme: {
        background: "#101114",
        foreground: "#d7d7dc",
        cursor: "#b2a4ff",
        selectionBackground: "#51487a88",
        black: "#17181c",
        red: "#e07883",
        green: "#83c99b",
        yellow: "#d6b879",
        blue: "#83a9de",
        magenta: "#b89add",
        cyan: "#7fc5c4",
        white: "#d7d7dc",
        brightBlack: "#747780",
        brightRed: "#ef8994",
        brightGreen: "#91d5a8",
        brightYellow: "#e5c98a",
        brightBlue: "#91b7eb",
        brightMagenta: "#c5a9e9",
        brightCyan: "#8ed5d4",
        brightWhite: "#f1f1f4",
      },
    });
    let gpuRenderingWanted = true;
    const applyAppearance = () => {
      const host = hostRef.current;
      if (!host) return;
      const style = getComputedStyle(host);
      const value = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
      const fontSize = Number.parseFloat(value("--terminal-font-size", "13"));
      terminal.options.fontFamily = value("--terminal-font-family", '"Cascadia Code", Consolas, monospace');
      terminal.options.fontSize = Number.isFinite(fontSize) ? Math.min(32, Math.max(8, fontSize)) : 13;
      terminal.options.scrollback = normalizeTerminalScrollback(Number(value("--terminal-scrollback", "")));
      gpuRenderingWanted = value("--terminal-gpu-rendering", "on") !== "off";
      terminal.options.theme = {
        ...terminal.options.theme,
        background: value("--theme-terminal", "#101114"),
        foreground: value("--theme-text", "#d7d7dc"),
        cursor: value("--theme-accent", "#b2a4ff"),
      };
    };
    applyAppearance();
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(hostRef.current);
    terminalRef.current = terminal;
    fitRef.current = fit;
    const unregisterScreen = registerTerminalScreen(sessionId, terminal);
    const linkProvider = registerUrlLinks(terminal, {
      open: (url) => {
        if (isTauri()) {
          void openUrl(url).catch((error: unknown) => {
            onLinkHintRef.current?.(`Could not open link: ${String(error)}`);
          });
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      },
      hint: (message) => {
        if (linkHintShownRef.current) return;
        linkHintShownRef.current = true;
        onLinkHintRef.current?.(message);
      },
    });
    let disposed = false;
    let inputReady = false;
    let terminalExited = false;
    const pendingPastes: string[] = [];
    let pasteChain: Promise<void> = Promise.resolve();
    const handledShortcutEvents = new WeakSet<KeyboardEvent>();
    const notifyClipboard = (message: string) => {
      (onNoticeRef.current ?? onLinkHintRef.current)?.(message);
    };
    const mouseReportingActive = () => {
      const mode = (terminal as unknown as { modes?: { mouseTrackingMode?: string } }).modes?.mouseTrackingMode;
      return Boolean(mode && mode !== "none");
    };
    const copySelection = async () => {
      if (disposed) return;
      if (!terminal.hasSelection()) {
        notifyClipboard(mouseReportingActive() ? "Nothing selected to copy. Hold Shift while selecting to copy from this program." : "Nothing selected to copy");
        return;
      }
      const selection = terminal.getSelection();
      if (!selection) {
        notifyClipboard("Nothing selected to copy");
        return;
      }
      if (!(await writeClipboard(selection)) && !disposed) notifyClipboard("Could not copy to the clipboard");
    };
    const pasteIntoTerminal = (text: string) => {
      terminal.paste(text);
      terminal.focus();
    };
    const flushPendingPastes = () => {
      if (!inputReady || disposed) return;
      while (pendingPastes.length > 0) {
        const text = pendingPastes.shift()!;
        if (!shortcutAllowed()) {
          notifyClipboard("Click a terminal first");
          continue;
        }
        if (terminalExited) {
          notifyClipboard("The terminal has exited");
          continue;
        }
        pasteIntoTerminal(text);
      }
    };
    const enqueuePaste = (text: string) => {
      if (!text || disposed) return;
      if (!inputReady) {
        pendingPastes.push(text);
        return;
      }
      if (!shortcutAllowed()) {
        notifyClipboard("Click a terminal first");
        return;
      }
      if (terminalExited) {
        notifyClipboard("The terminal has exited");
        return;
      }
      pasteIntoTerminal(text);
    };
    const pasteFromClipboard = () => {
      pasteChain = pasteChain.then(async () => {
        if (disposed) return;
        if (terminalExited) {
          notifyClipboard("The terminal has exited");
          return;
        }
        const result = await readClipboard();
        if (disposed) return;
        if (!result.ok) {
          notifyClipboard("The clipboard has no text");
          return;
        }
        enqueuePaste(result.text);
      }).catch(() => {});
    };
    const shortcutAllowed = () => !disposed && visibleRef.current && activeRef.current && interactiveRef.current
      && (detailRef.current === undefined || detailRef.current === "near");
    const handleClipboardShortcut = (event: KeyboardEvent) => {
      const action = clipboardShortcutAction(event);
      if (!action) return false;
      if (!shortcutAllowed() || !clipboardShortcutTargetAllowed(event.target, hostRef.current)) return false;
      if (eligibleClipboardTerminalCount() !== 1) return false;
      event.preventDefault();
      if (event.repeat) return true;
      if (handledShortcutEvents.has(event)) return true;
      handledShortcutEvents.add(event);
      if (action === "copy") void copySelection();
      else pasteFromClipboard();
      return true;
    };
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (handleClipboardShortcut(event)) event.stopPropagation();
    };
    // Ctrl+Shift+C / Ctrl+Shift+V: copy / paste. Without this xterm turns Ctrl+Shift+C into ^C and interrupts the running process.
    terminal.attachCustomKeyEventHandler((event) => (handleClipboardShortcut(event) ? false : true));
    window.addEventListener("keydown", handleWindowKeyDown, true);
    const unregisterClipboardTerminal = registerClipboardTerminal(shortcutAllowed);
    const handleFocus = () => onFocusRef.current(sessionId);
    hostRef.current.addEventListener("focusin", handleFocus);
    // Right-click does nothing: copy is Ctrl+Shift+C, paste is Ctrl+Shift+V (agent TUIs also paste on right-click themselves).
    // The event is still prevented and stopped so the webview menu and the pane menu stay out of the terminal body.
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    hostRef.current.addEventListener("contextmenu", handleContextMenu);

    let outputAttachment: TerminalOutputAttachment | undefined;
    let previewTimer: number | null = null;
    let writeParsedListener: { dispose(): void } | null = null;
    const publishPreviewNow = () => {
      const buffer = (terminal as unknown as { buffer?: { active?: PreviewBuffer } }).buffer?.active;
      publishTerminalLines(sessionId, terminalTailLines(buffer));
    };
    const schedulePreview = (immediate = false) => {
      if (disposed) return;
      if (immediate) {
        if (previewTimer !== null) {
          window.clearTimeout(previewTimer);
          previewTimer = null;
        }
        publishPreviewNow();
        return;
      }
      if (previewTimer !== null) return;
      // In Space the terminal box is parked outside its card, so the card tells whether it can be seen.
      const host = hostRef.current?.closest(".space-card") ?? hostRef.current;
      let interval = PREVIEW_OFFSCREEN_INTERVAL_MS;
      if (host) {
        const rect = host.getBoundingClientRect();
        const onScreen = rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < window.innerWidth && rect.bottom > 0 && rect.top < window.innerHeight;
        interval = previewPublishInterval(onScreen);
      }
      previewTimer = window.setTimeout(() => {
        previewTimer = null;
        publishPreviewNow();
      }, interval);
    };
    previewFlushRef.current = () => schedulePreview(true);
    const writeParsedEvent = (terminal as unknown as { onWriteParsed?: (listener: () => void) => { dispose(): void } }).onWriteParsed;
    if (typeof writeParsedEvent === "function") {
      writeParsedListener = writeParsedEvent.call(terminal, () => schedulePreview());
    }
    let ptyReady = false;
    let resizeInFlight = false;
    let inFlightPtySizeKey: string | null = null;
    let resizeTimer: number | null = null;
    let lastPtySize: string | null = null;
    let pendingPtySize: { cols: number; rows: number; key: string } | null = null;

    const readTerminalSize = () => {
      const cols = Math.max(2, terminal.cols);
      const rows = Math.max(2, terminal.rows);
      return { cols, rows, key: `${cols}x${rows}` };
    };

    const flushPtyResize = async () => {
      if (disposed || !ptyReady || resizeInFlight || !pendingPtySize) return;
      if (!visibleRef.current) {
        pendingPtySize = null;
        return;
      }
      const size = pendingPtySize;
      pendingPtySize = null;
      if (size.key === lastPtySize) return;
      resizeInFlight = true;
      inFlightPtySizeKey = size.key;
      try {
        await invoke("resize_terminal", { sessionId, cols: size.cols, rows: size.rows });
      } catch (error) {
        console.warn(`Could not resize terminal ${sessionId}:`, error);
      } finally {
        lastPtySize = size.key;
        resizeInFlight = false;
        inFlightPtySizeKey = null;
        if (!disposed && pendingPtySize && resizeTimer === null) {
          resizeTimer = window.setTimeout(() => {
            resizeTimer = null;
            void flushPtyResize();
          }, 90);
        }
      }
    };

    const hostHasSize = () => {
      const host = hostRef.current;
      return Boolean(host && host.clientWidth > 0 && host.clientHeight > 0);
    };

    const fitToHost = () => {
      fit.fit();
      if (visibleRef.current) lastVisibleSize = { cols: terminal.cols, rows: terminal.rows };
    };

    // Resizes are debounced while a pane is dragged; a pane that was just shown syncs at once (`immediate`).
    const fitAndSchedulePtyResize = (immediate = false) => {
      if (disposed || !hostHasSize()) return;
      fitToHost();
      if (!visibleRef.current || !ptyReady || !isTauri()) return;
      const size = readTerminalSize();
      if (size.key === (resizeInFlight ? inFlightPtySizeKey : lastPtySize)) {
        pendingPtySize = null;
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        resizeTimer = null;
        return;
      }
      if (pendingPtySize?.key === size.key && !immediate) return;
      pendingPtySize = size;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      if (immediate) {
        resizeTimer = null;
        void flushPtyResize();
        return;
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        void flushPtyResize();
      }, 90);
    };
    resizeSyncRef.current = fitAndSchedulePtyResize;

    const initialize = async () => {
      if (!isTauri()) {
        terminal.writeln("Desktop runtime required. Launch this workspace with npm run tauri dev.");
        terminal.writeln("Rust and Cargo must be installed to start the Tauri application.");
        inputReady = true;
        flushPendingPastes();
        return;
      }
      // A hidden host has no size and the fit would read its "100%" width as 100 px, starting the shell about 11 columns wide.
      if (hostHasSize()) fitToHost();
      else if (lastVisibleSize) terminal.resize(lastVisibleSize.cols, lastVisibleSize.rows);
      const initialSize = readTerminalSize();
      try {
        if (profileId) {
          await invoke("create_agent_terminal", { sessionId, profileId, workingDirectory, cols: initialSize.cols, rows: initialSize.rows });
        } else {
          await invoke("create_terminal", { sessionId, shell, workingDirectory, cols: initialSize.cols, rows: initialSize.rows });
        }
      } catch (error) {
        terminal.writeln(`\r\n[terminal start error: ${String(error)}]`);
        onExitRef.current(sessionId);
        return;
      }
      if (disposed) return;
      ptyReady = true;
      lastPtySize = initialSize.key;
      fitAndSchedulePtyResize();
      // Opened before the attach resolves, so a pane disposed meanwhile still detaches its sink in order.
      const output = openTerminalOutput({
        sessionId,
        terminal,
        onExit: () => {
          terminalExited = true;
          terminal.writeln("\r\n[process exited]");
          onExitRef.current(sessionId);
        },
      });
      outputAttachment = output;
      try {
        await output.ready;
      } catch (error) {
        console.warn(`Could not attach terminal output for ${sessionId}:`, error);
      }
      if (disposed) return;
      schedulePreview(true);
      if (startCommand && !startCommandSent.has(sessionId)) {
        startCommandSent.add(sessionId);
        try {
          await invoke<void>("write_terminal", { sessionId, data: startCommand + "\r" });
        } catch (error) {
          terminal.writeln(`\r\n[run command error: ${String(error)}]`);
        }
      }
      const queueInput = createTerminalInputQueue(
        (chunk) => invoke<void>("write_terminal", { sessionId, data: chunk }),
        (error) => terminal.writeln(`\r\n[terminal input error: ${String(error)}]`),
      );
      terminal.onData((data) => {
        void queueInput(data);
      });
      inputReady = true;
      flushPendingPastes();
      fitAndSchedulePtyResize();
    };
    void initialize().catch((error: unknown) => {
      terminal.writeln(`\r\n[terminal initialization error: ${String(error)}]`);
    });

    // Tiled panes use the legacy direct attach (first eight); Space panes use managed slots so only near windows hold WebGL.
    let webglRequested = false;
    let legacyRenderer: TerminalRendererHandle | null = null;
    let managedSlot = false;
    let leaveQueue: (() => void) | null = null;
    const releaseLegacy = () => {
      legacyRenderer?.dispose();
      legacyRenderer = null;
      webglRequested = false;
    };
    const releaseManaged = () => {
      if (!managedSlot) return;
      managedSlot = false;
      webglRenderers.release(sessionId);
    };
    const syncRenderer = () => {
      if (disposed) return;
      leaveQueue?.();
      leaveQueue = null;
      if (!gpuRenderingWanted) {
        releaseLegacy();
        releaseManaged();
        return;
      }
      if (detailRef.current === undefined) {
        releaseManaged();
        if (webglRequested) return;
        webglRequested = true;
        legacyRenderer = webglRenderers.attach(terminal);
        return;
      }
      releaseLegacy();
      if (detailRef.current !== "near") {
        // The slot stays until another terminal needs it: flying out and back in then costs nothing.
        if (managedSlot) webglRenderers.request(sessionId, terminal, 1);
        return;
      }
      if (managedSlot) {
        webglRenderers.request(sessionId, terminal, 0);
        return;
      }
      leaveQueue = rendererQueue.add(() => {
        managedSlot = true;
        webglRenderers.request(sessionId, terminal, 0);
      });
    };
    rendererSyncRef.current = syncRenderer;
    syncRenderer();

    const resizeObserver = new ResizeObserver(() => {
      if (!visibleRef.current || disposed || !hostHasSize()) return;
      fitAndSchedulePtyResize();
    });
    resizeObserver.observe(hostRef.current);
    const appearanceRoot = hostRef.current.closest(".app-shell");
    const appearanceObserver = new MutationObserver(() => {
      if (disposed) return;
      applyAppearance();
      syncRenderer();
      if (visibleRef.current) fitAndSchedulePtyResize();
    });
    if (appearanceRoot) appearanceObserver.observe(appearanceRoot, { attributes: true, attributeFilter: ["style", "data-theme"] });

    return () => {
      disposed = true;
      resizeObserver.disconnect();
      appearanceObserver.disconnect();
      linkProvider.dispose();
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      if (previewTimer !== null) window.clearTimeout(previewTimer);
      writeParsedListener?.dispose();
      writeParsedListener = null;
      leaveQueue?.();
      unregisterScreen();
      previewFlushRef.current = () => {};
      rendererSyncRef.current = () => {};
      clearTerminalPreview(sessionId);
      if (resizeSyncRef.current === fitAndSchedulePtyResize) resizeSyncRef.current = () => {};
      outputAttachment?.dispose();
      unregisterClipboardTerminal();
      window.removeEventListener("keydown", handleWindowKeyDown, true);
      hostRef.current?.removeEventListener("focusin", handleFocus);
      hostRef.current?.removeEventListener("contextmenu", handleContextMenu);
      releaseLegacy();
      releaseManaged();
      // xterm's Viewport schedules a syncScrollArea macrotask in its constructor. Disposing before
      // that timeout runs leaves it reading a disposed RenderService; let the scheduled task finish first.
      window.setTimeout(() => {
        try { terminal.dispose(); } catch { /* already detached */ }
      }, 0);
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId, shell, profileId, workingDirectory]);

  useEffect(() => {
    const previous = previousEffectRef.current;
    previousEffectRef.current = { visible, active, detail, interactive };
    const blurTerminal = () => {
      const terminal = terminalRef.current as unknown as { blur?: () => void } | null;
      if (terminal && typeof terminal.blur === "function") terminal.blur();
    };
    if (!interactive || (detail !== undefined && (detail !== "near" || !active))) blurTerminal();
    if (!visible || !terminalRef.current || !fitRef.current) return;
    if (detail !== undefined && detail !== "near") return;
    // In Space only a real size change may refit. The GPU renderer's cells are a fraction narrower than the DOM
    // renderer's, so refitting on every selection would send the shell a new column count for the same box.
    const inSpace = detail !== undefined && previous?.detail !== undefined;
    const frameId = requestAnimationFrame(() => {
      if (!inSpace) resizeSyncRef.current(true);
      const terminal = terminalRef.current;
      if (terminal && isTauri() && activeRef.current && interactiveRef.current && (detailRef.current === undefined || detailRef.current === "near")) {
        if (suppressFocusRef.current) suppressFocusRef.current = false;
        else terminal.focus();
      }
    });
    return () => cancelAnimationFrame(frameId);
  }, [active, visible, sessionId, detail, interactive]);

  useEffect(() => {
    rendererSyncRef.current();
    previewFlushRef.current();
  }, [detail]);

  return (
    <div className="terminal-instance" aria-label={`Terminal ${sessionId}`} hidden={!visible}>
      <div className="terminal-fit" ref={hostRef} />
    </div>
  );
}

export default TerminalPane;




