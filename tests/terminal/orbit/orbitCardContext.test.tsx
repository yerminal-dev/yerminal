import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import type { OrbitCardData, OrbitEngine, OrbitFrame, OrbitNode } from "../../../src/features/terminal/orbit/orbitTypes";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const card = (context: string): OrbitCardData => ({
  id: "c1", name: "api", role: "Agent", status: "waiting", time: "Waiting", task: "Proceed?",
  context, lineCount: 3, choices: [{ label: "Yes", input: "1" }, { label: "No", input: "2" }],
  satellite: false, childCount: 0, minimized: false,
});

describe("orbit card context", () => {
  it("shows up to three context lines clamped, and the engine receives the taller measured card", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("orbit-card") ? 224 : 0; });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains("orbit-card")) return 0;
      const lines = (this.querySelector(".orbit-card-context")?.textContent ?? "").split("\n").filter(Boolean).length;
      return 110 + Math.max(0, lines - 1) * 15;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 600, width: 900, height: 600, toJSON: () => ({}) } as DOMRect);
    const frame: OrbitFrame = { points: { c1: { x: 450, y: 300 } }, scale: 1, core: { x: 450, y: 300 }, rings: [], compact: false, content: { width: 900, height: 600 } };
    const setNodes = vi.fn();
    const engine: OrbitEngine = {
      setNodes, setStage: vi.fn(), setDrag: vi.fn(), settling: vi.fn(() => false),
      step: vi.fn(() => frame),
    };
    const noop = () => {};
    const props = { engine, prefs: { minimizedIds: [], running: false, speed: 1 as const }, openId: null, onOpen: noop, onChoice: noop, onCardMenu: noop, onMinimize: noop };
    const { container, rerender } = render(<OrbitStage cards={[card("deploy prod")]} {...props} />);
    const lastHeight = () => (setNodes.mock.calls.at(-1)?.[0] as readonly OrbitNode[])[0]?.size.height;
    expect(lastHeight()).toBe(110);
    const fourLines = "deploy prod\nfirst description\nsecond description\nthird description";
    rerender(<OrbitStage cards={[card(fourLines)]} {...props} />);
    const context = container.querySelector<HTMLElement>(".orbit-card-context")!;
    expect(context.textContent).toBe("first description\nsecond description\nthird description");
    expect(context.getAttribute("title")).toBe(fourLines);
    expect(container.querySelector<HTMLElement>(".orbit-card-lines")?.textContent).toBe("3 lines");
    expect(lastHeight()).toBe(140);
  });
});
