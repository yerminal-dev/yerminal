import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

/** Chromium and WebView2 keep about 16 live WebGL contexts and silently drop the oldest; stay well under that. */
export const MAX_WEBGL_RENDERERS = 8;

export type TerminalRendererHandle = {
  readonly disposed: boolean;
  /** Disposes the WebGL addon and frees its slot. The terminal falls back to the DOM renderer. Safe to call twice. */
  dispose(): void;
};

export type WebglRendererPoolOptions = { limit?: number; supported?: () => boolean };

export type WebglRendererPool = {
  /** Loads a WebGL addon into an opened terminal. Returns null (DOM renderer stays) when over the cap, unsupported or failing. */
  attach(terminal: Pick<Terminal, "loadAddon">): TerminalRendererHandle | null;
  /** Managed slot for Space windows: only keys that request a slot compete for the cap, best (lowest) priority first. */
  request(key: string, terminal: Pick<Terminal, "loadAddon">, priority?: number): void;
  /** Gives up a managed slot and promotes the next waiting managed key if any. */
  release(key: string): void;
  readonly activeCount: number;
  readonly managedKeys: readonly string[];
};

export function isWebglSupported(): boolean {
  return typeof WebGL2RenderingContext !== "undefined";
}

type ManagedEntry = {
  key: string;
  terminal: Pick<Terminal, "loadAddon">;
  priority: number;
  sequence: number;
  handle: TerminalRendererHandle | null;
  failed: boolean;
};

export function createWebglRendererPool(options: WebglRendererPoolOptions = {}): WebglRendererPool {
  const limit = options.limit ?? MAX_WEBGL_RENDERERS;
  const supported = options.supported ?? isWebglSupported;
  let active = 0;
  let warned = false;
  let sequence = 0;
  let rebalancing = false;
  let requestRebalance: () => void = () => {};
  const managed = new Map<string, ManagedEntry>();

  const loadAddon = (terminal: Pick<Terminal, "loadAddon">, onContextLost?: () => void): TerminalRendererHandle | null => {
    if (active >= limit || !supported()) return null;
    let addon: WebglAddon | undefined;
    try {
      addon = new WebglAddon();
      terminal.loadAddon(addon);
    } catch (error) {
      try {
        addon?.dispose();
      } catch {
        // The addon never became usable; nothing else to release.
      }
      if (!warned) {
        warned = true;
        console.warn("WebGL terminal rendering unavailable, using the DOM renderer:", error);
      }
      return null;
    }
    const loaded = addon;
    active += 1;
    let disposed = false;
    const release = () => {
      if (disposed) return;
      disposed = true;
      active -= 1;
      try {
        loaded.dispose();
      } catch {
        // Already torn down by the browser; the slot is freed either way.
      }
      requestRebalance();
    };
    loaded.onContextLoss(() => {
      // The browser lost the GL context. Drop WebGL for this pane for good; reloading would loop.
      release();
      onContextLost?.();
    });
    return {
      get disposed() {
        return disposed;
      },
      dispose: release,
    };
  };

  const rebalance = () => {
    if (rebalancing || !supported()) return;
    rebalancing = true;
    try {
      const waiting = [...managed.values()]
        .filter((entry) => !entry.handle && !entry.failed)
        .sort((first, second) => first.priority - second.priority || first.sequence - second.sequence);
      for (const entry of waiting) {
        if (active >= limit) break;
        const handle = loadAddon(entry.terminal, () => {
          entry.failed = true;
          entry.handle = null;
        });
        if (!handle) {
          entry.failed = true;
          continue;
        }
        entry.handle = handle;
      }
      if (active >= limit) {
        const waitingBest = waiting.find((entry) => !entry.handle && !entry.failed);
        if (waitingBest) {
          const evictable = [...managed.values()]
            .filter((entry) => Boolean(entry.handle) && entry.key !== waitingBest.key)
            .sort((first, second) => second.priority - first.priority || second.sequence - first.sequence)[0];
          if (evictable?.handle && waitingBest.priority < evictable.priority) {
            evictable.handle.dispose();
            evictable.handle = null;
            const handle = loadAddon(waitingBest.terminal, () => {
              waitingBest.failed = true;
              waitingBest.handle = null;
            });
            if (handle) waitingBest.handle = handle;
            else waitingBest.failed = true;
          }
        }
      }
    } finally {
      rebalancing = false;
    }
  };
  requestRebalance = rebalance;

  return {
    get activeCount() {
      return active;
    },
    get managedKeys() {
      return [...managed.keys()];
    },
    attach(terminal) {
      return loadAddon(terminal);
    },
    request(key, terminal, priority = 0) {
      const existing = managed.get(key);
      if (existing) {
        existing.priority = priority;
        existing.terminal = terminal;
      } else {
        managed.set(key, { key, terminal, priority, sequence: sequence++, handle: null, failed: false });
      }
      rebalance();
    },
    release(key) {
      const entry = managed.get(key);
      if (!entry) return;
      managed.delete(key);
      entry.handle?.dispose();
      entry.handle = null;
      rebalance();
    },
  };
}

/** The renderer pool shared by every terminal pane. */
export const webglRenderers = createWebglRendererPool();
