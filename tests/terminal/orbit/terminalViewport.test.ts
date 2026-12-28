import { describe, expect, it, vi } from "vitest";
import { syncTerminalViewport } from "../../../src/features/terminal/space/terminalScreens";

function fakeViewport(scrollHeight: number) {
  const viewport = document.createElement("div");
  viewport.className = "xterm-viewport";
  Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: scrollHeight });
  return viewport;
}

describe("sync terminal viewport", () => {
  it("scrolls to the exact maximum at the bottom without using a rounded row height", () => {
    const root = document.createElement("div");
    const viewport = fakeViewport(72412.5);
    root.appendChild(viewport);
    syncTerminalViewport({ element: root, buffer: { active: { viewportY: 4780, baseY: 4780, length: 4800 } } });
    expect(viewport.scrollTop).toBe(72412.5);
  });

  it("restores a middle position through xterm's own viewport refresh for fractional row heights", () => {
    const refresh = vi.fn();
    const terminal = {
      _core: { viewport: { _refresh: refresh } },
      element: document.createElement("div"),
      buffer: { active: { viewportY: 1000, baseY: 4780, length: 4800 } },
    };
    syncTerminalViewport(terminal);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(true);
    expect(refresh.mock.instances[0]).toBe(terminal._core.viewport);
  });

  it("falls back to the exact scroll height divided by buffer lines when xterm internals are unavailable", () => {
    const root = document.createElement("div");
    const viewport = fakeViewport(72412.5);
    root.appendChild(viewport);
    syncTerminalViewport({ element: root, buffer: { active: { viewportY: 1000, baseY: 4780, length: 4800 } } });
    expect(viewport.scrollTop).toBeCloseTo((72412.5 / 4800) * 1000, 6);
  });
});
