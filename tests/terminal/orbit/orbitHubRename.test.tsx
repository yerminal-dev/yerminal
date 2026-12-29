import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import { ORBIT_UNGROUPED_ID } from "../../../src/features/terminal/orbit/orbitCards";
import type { OrbitCardData, OrbitEngine, OrbitNode, OrbitPoint, OrbitPrefs } from "../../../src/features/terminal/orbit/orbitTypes";

function pointerEvt(type: string, init: PointerEventInit): Event {
  if (typeof PointerEvent !== "undefined") return new PointerEvent(type, { bubbles: true, cancelable: true, ...init });
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: init.button ?? 0, buttons: init.buttons ?? 0, clientX: init.clientX ?? 0, clientY: init.clientY ?? 0 });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "pointerType", { value: init.pointerType ?? "mouse" });
  return ev;
}

function makeCard(overrides: Partial<OrbitCardData> & { id: string }): OrbitCardData {
  return {
    name: overrides.id,
    role: "Shell",
    status: "running",
    time: "1m",
    task: "working",
    lineCount: 10,
    choices: [],
    satellite: false,
    childCount: 0,
    minimized: false,
    ...overrides,
  };
}

function makeFakeEngine(opts?: { scale?: number; hubPositions?: Record<string, OrbitPoint>; onSetDrag?: (d: unknown) => void }): OrbitEngine {
  let nodes: readonly OrbitNode[] = [];
  const scale = opts?.scale ?? 1;
  return {
    setNodes(next) { nodes = next; },
    setStage() {},
    setDrag(drag) { opts?.onSetDrag?.(drag); },
    step() {
      const core: OrbitPoint = { x: 480, y: 395 };
      const groupIds = [...new Set(nodes.map((n) => n.groupId).filter((id): id is string => Boolean(id)))];
      const hubs: Record<string, OrbitPoint> = {};
      if (groupIds.length >= 2) {
        groupIds.forEach((groupId, index) => {
          hubs[groupId] = opts?.hubPositions?.[groupId] ?? {
            x: core.x + Math.cos((index / groupIds.length) * Math.PI * 2) * 220,
            y: core.y + Math.sin((index / groupIds.length) * Math.PI * 2) * 140,
          };
        });
      }
      const points: Record<string, OrbitPoint> = {};
      nodes.forEach((node, index) => {
        const anchor = node.groupId && hubs[node.groupId] ? hubs[node.groupId]! : core;
        points[node.id] = { x: anchor.x + 80 + index * 5, y: anchor.y - 40 };
      });
      return { points, hubs, scale, core, rings: [{ rx: 220, ry: 140 }], compact: false, content: { width: 960, height: 790 } };
    },
    settling() { return false; },
  };
}

const DEFAULT_PREFS: OrbitPrefs = { minimizedIds: [], running: true, speed: 1 };

function renderStage(overrides?: {
  cards?: OrbitCardData[];
  groupNames?: Record<string, string>;
  engine?: OrbitEngine;
  prefs?: OrbitPrefs;
  openId?: string | null;
  onOpen?: ReturnType<typeof vi.fn>;
  onRenameGroup?: ReturnType<typeof vi.fn>;
  ungroupedGroupId?: string;
  strict?: boolean;
}) {
  const cards = overrides?.cards ?? [
    makeCard({ id: "c1", groupId: "g1" }),
    makeCard({ id: "c2", groupId: "g1" }),
    makeCard({ id: "c3", groupId: "g2" }),
  ];
  const groupNames = overrides?.groupNames ?? { g1: "Terminal 1", g2: "Terminal 2" };
  const engine = overrides?.engine ?? makeFakeEngine();
  const prefs = overrides?.prefs ?? DEFAULT_PREFS;
  const openId = overrides?.openId ?? null;
  const onOpen = overrides?.onOpen ?? vi.fn();
  const onRenameGroup = overrides?.onRenameGroup ?? vi.fn();
  const onChoice = vi.fn();
  const onCardMenu = vi.fn();
  const onMinimize = vi.fn();
  const stageTree = (
    <OrbitStage
      cards={cards}
      groupNames={groupNames}
      ungroupedGroupId={overrides?.ungroupedGroupId}
      engine={engine}
      prefs={prefs}
      openId={openId}
      onOpen={onOpen}
      onChoice={onChoice}
      onCardMenu={onCardMenu}
      onMinimize={onMinimize}
      onRenameGroup={onRenameGroup}
    />
  );
  const view = render(overrides?.strict ? <StrictMode>{stageTree}</StrictMode> : stageTree);
  const stage = view.container.querySelector(".orbit-stage") as HTMLElement;
  Object.defineProperty(stage, "clientWidth", { value: 960, configurable: true });
  Object.defineProperty(stage, "clientHeight", { value: 790, configurable: true });
  return { view, stage, cards, groupNames, engine, prefs, onOpen, onRenameGroup, onChoice, onCardMenu, onMinimize };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("orbit hub label inline rename", () => {
  it("opens selected input without count on click, saves trimmed name on Enter, and returns focus", () => {
    const onRenameGroup = vi.fn();
    const onOpen = vi.fn();
    const onSetDrag = vi.fn();
    const engine = makeFakeEngine({ onSetDrag });
    const { stage } = renderStage({ onRenameGroup, onOpen, engine });

    const btn = screen.getByRole("button", { name: "Rename terminal group Terminal 1" });
    expect(btn.getAttribute("title")).toBe("Click to rename");
    expect(btn.textContent).toContain("Terminal 1 (2)");
    expect(stage.dataset.paused).toBe("false");

    fireEvent.click(btn);
    expect(stage.dataset.paused).toBe("true");
    expect(onOpen).not.toHaveBeenCalled();
    expect(onSetDrag).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox", { name: "New name for terminal group Terminal 1" }) as HTMLInputElement;
    expect(input.value).toBe("Terminal 1");
    expect(input.maxLength).toBe(60);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("Terminal 1".length);

    fireEvent.change(input, { target: { value: "  Backend API  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRenameGroup).toHaveBeenCalledTimes(1);
    expect(onRenameGroup).toHaveBeenCalledWith("g1", "Backend API");
    expect(stage.dataset.paused).toBe("false");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
  });

  it("saves on blur, cancels on Escape with focus return, and skips blank or unchanged names", () => {
    const onRenameGroup = vi.fn();
    renderStage({ onRenameGroup });

    // Escape cancels and returns focus
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    let input = screen.getByRole("textbox", { name: "New name for terminal group Terminal 2" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Changed" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onRenameGroup).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));

    // Blank does not call rename
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    input = screen.getByRole("textbox", { name: "New name for terminal group Terminal 2" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);
    expect(onRenameGroup).not.toHaveBeenCalled();

    // Unchanged does not call rename
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    input = screen.getByRole("textbox", { name: "New name for terminal group Terminal 2" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  Terminal 2  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRenameGroup).not.toHaveBeenCalled();

    // Blur saves new name
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    input = screen.getByRole("textbox", { name: "New name for terminal group Terminal 2" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Docs" } });
    fireEvent.blur(input);
    expect(onRenameGroup).toHaveBeenCalledTimes(1);
    expect(onRenameGroup).toHaveBeenCalledWith("g2", "Docs");
  });

  it("opens on Enter and Space keyboard activation on the label button", () => {
    renderStage();
    const btn = screen.getByRole("button", { name: "Rename terminal group Terminal 1" });
    btn.focus();
    fireEvent.keyDown(btn, { key: "Enter" });
    fireEvent.click(btn, { detail: 0 });
    expect(screen.getByRole("textbox", { name: "New name for terminal group Terminal 1" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });

    fireEvent.keyDown(btn, { key: " " });
    fireEvent.click(btn, { detail: 0 });
    expect(screen.getByRole("textbox", { name: "New name for terminal group Terminal 1" })).toBeInTheDocument();
  });

  it("keeps Ungrouped as plain non-renamable text", () => {
    const cards = [
      makeCard({ id: "c1", groupId: "g1" }),
      makeCard({ id: "c2", groupId: ORBIT_UNGROUPED_ID }),
    ];
    const { view } = renderStage({
      cards,
      groupNames: { g1: "Terminal 1", [ORBIT_UNGROUPED_ID]: "Ungrouped" },
      ungroupedGroupId: ORBIT_UNGROUPED_ID,
    });
    expect(screen.getByRole("button", { name: "Rename terminal group Terminal 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Ungrouped/i })).toBeNull();
    const ungroupedHub = view.container.querySelector(`[data-orbit-hub="${ORBIT_UNGROUPED_ID}"] .orbit-hub-label`);
    expect(ungroupedHub?.tagName).toBe("DIV");
    expect(ungroupedHub?.textContent).toContain("Ungrouped (1)");
  });

  it("renders unscaled field >= 160px wide clamped inside visible stage even at scale 0.6 and stage edge", () => {
    const engine = makeFakeEngine({ scale: 0.6, hubPositions: { g1: { x: 10, y: 780 }, g2: { x: 950, y: 10 } } });
    const { view } = renderStage({ engine });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const overlay = view.container.querySelector(".orbit-hub-rename-overlay") as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(overlay.closest("[data-orbit-hub]")).toBeNull();
    expect(overlay.style.transform).not.toContain("scale(");
    const left = parseFloat(overlay.style.left);
    const top = parseFloat(overlay.style.top);
    const width = parseFloat(overlay.style.width);
    expect(width).toBeGreaterThanOrEqual(160);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(960);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThanOrEqual(790 - 20);
  });

  it("isolates typing from ancestor and window shortcuts", () => {
    const ancestorKey = vi.fn();
    const { view } = renderStage();
    view.container.addEventListener("keydown", ancestorKey);
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "a" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(ancestorKey).not.toHaveBeenCalled();
  });

  it("saves a new name inside React.StrictMode on Enter", () => {
    const onRenameGroup = vi.fn();
    renderStage({ strict: true, onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRenameGroup).toHaveBeenCalledTimes(1);
    expect(onRenameGroup).toHaveBeenCalledWith("g1", "Renamed");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("cancels and returns focus inside React.StrictMode on Escape", () => {
    const onRenameGroup = vi.fn();
    renderStage({ strict: true, onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onRenameGroup).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
  });

  it("saves a new name inside React.StrictMode on blur", () => {
    const onRenameGroup = vi.fn();
    renderStage({ strict: true, onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Blurred" } });
    fireEvent.blur(input);
    expect(onRenameGroup).toHaveBeenCalledTimes(1);
    expect(onRenameGroup).toHaveBeenCalledWith("g1", "Blurred");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("ignores Enter and Escape during IME composition including keyCode 229", () => {
    const onRenameGroup = vi.fn();
    renderStage({ onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Composed" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onRenameGroup).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onRenameGroup).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRenameGroup).toHaveBeenCalledTimes(1);
    expect(onRenameGroup).toHaveBeenCalledWith("g1", "Composed");
  });

  it("a card drag ending above a group label suppresses only that click", () => {
    const onRenameGroup = vi.fn();
    const { view } = renderStage({ prefs: { minimizedIds: [], running: false, speed: 1 }, onRenameGroup });
    const card = view.container.querySelector('[data-orbit-card-id="c1"]') as HTMLElement;
    const label = screen.getByRole("button", { name: "Rename terminal group Terminal 1" });
    const dragAndReleaseOnLabel = () => {
      fireEvent(card, pointerEvt("pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 200, clientY: 200 }));
      fireEvent(window, pointerEvt("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 300, clientY: 260 }));
      expect(card.classList.contains("is-dragging")).toBe(true);
      fireEvent(label, pointerEvt("pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 300, clientY: 260 }));
      expect(card.classList.contains("is-dragging")).toBe(false);
    };
    dragAndReleaseOnLabel();
    fireEvent.click(label, { detail: 1 });
    expect(view.container.querySelector(".orbit-hub-rename-overlay")).toBeNull();
    fireEvent.click(label, { detail: 1 });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    dragAndReleaseOnLabel();
    fireEvent.click(label, { detail: 0 });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("one group has no hubs and nothing to rename", () => {
    const { view } = renderStage({ cards: [makeCard({ id: "c1", groupId: "g1" })], groupNames: { g1: "Solo" } });
    expect(view.container.querySelectorAll("[data-orbit-hub]")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Rename terminal group/ })).toBeNull();
  });

  it("opens the field from a label partly under a card", () => {
    const engine = makeFakeEngine({ hubPositions: { g1: { x: 480, y: 395 }, g2: { x: 700, y: 395 } } });
    const { view } = renderStage({ engine });
    expect(view.container.querySelector('[data-orbit-card-id="c1"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const overlay = view.container.querySelector(".orbit-hub-rename-overlay");
    expect(overlay).not.toBeNull();
    expect(overlay?.closest("[data-orbit-hub]")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });

  it("cancels without saving when the edited group is removed", () => {
    const onRenameGroup = vi.fn();
    const r = renderStage({ onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Unsaved" } });
    r.view.rerender(
      <OrbitStage
        cards={r.cards.filter((c) => c.groupId !== "g2")}
        groupNames={{ g1: "Terminal 1" }}
        engine={r.engine}
        prefs={r.prefs}
        openId={null}
        onOpen={r.onOpen}
        onChoice={r.onChoice}
        onCardMenu={r.onCardMenu}
        onMinimize={r.onMinimize}
        onRenameGroup={onRenameGroup}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRenameGroup).not.toHaveBeenCalled();
  });

  it("cancels without saving when the last card of the edited group is minimised", () => {
    const onRenameGroup = vi.fn();
    const r = renderStage({ onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "MinUnsaved" } });
    r.view.rerender(
      <OrbitStage
        cards={r.cards.map((c) => (c.groupId === "g2" ? { ...c, minimized: true } : c))}
        groupNames={r.groupNames}
        engine={r.engine}
        prefs={{ ...r.prefs, minimizedIds: ["c3"] }}
        openId={null}
        onOpen={r.onOpen}
        onChoice={r.onChoice}
        onCardMenu={r.onCardMenu}
        onMinimize={r.onMinimize}
        onRenameGroup={onRenameGroup}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRenameGroup).not.toHaveBeenCalled();
  });

  it("keeps text and focus when a new terminal is added while editing", () => {
    const r = renderStage();
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "DraftName" } });
    r.view.rerender(
      <OrbitStage
        cards={[...r.cards, makeCard({ id: "c4", groupId: "g2" })]}
        groupNames={r.groupNames}
        engine={r.engine}
        prefs={r.prefs}
        openId={null}
        onOpen={r.onOpen}
        onChoice={r.onChoice}
        onCardMenu={r.onCardMenu}
        onMinimize={r.onMinimize}
        onRenameGroup={r.onRenameGroup}
      />,
    );
    const sameInput = screen.getByRole("textbox") as HTMLInputElement;
    expect(sameInput).toBe(input);
    expect(sameInput.value).toBe("DraftName");
    expect(document.activeElement).toBe(sameInput);
  });

  it("keeps focus when a waiting question arrives while editing", () => {
    const r = renderStage();
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "DraftName" } });
    r.view.rerender(
      <OrbitStage
        cards={r.cards.map((c) => (c.id === "c1" ? { ...c, status: "waiting" as const, choices: [{ label: "Yes", input: "y\r" }, { label: "No", input: "n\r" }] } : c))}
        groupNames={r.groupNames}
        engine={r.engine}
        prefs={r.prefs}
        openId={null}
        onOpen={r.onOpen}
        onChoice={r.onChoice}
        onCardMenu={r.onCardMenu}
        onMinimize={r.onMinimize}
        onRenameGroup={r.onRenameGroup}
      />,
    );
    const sameInput = screen.getByRole("textbox") as HTMLInputElement;
    expect(sameInput).toBe(input);
    expect(sameInput.value).toBe("DraftName");
    expect(document.activeElement).toBe(sameInput);
  });

  it("ends without saving when a terminal dialog opens while editing", () => {
    const onRenameGroup = vi.fn();
    const r = renderStage({ onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "DialogUnsaved" } });
    r.view.rerender(
      <OrbitStage
        cards={r.cards}
        groupNames={r.groupNames}
        engine={r.engine}
        prefs={r.prefs}
        openId="c1"
        onOpen={r.onOpen}
        onChoice={r.onChoice}
        onCardMenu={r.onCardMenu}
        onMinimize={r.onMinimize}
        onRenameGroup={onRenameGroup}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRenameGroup).not.toHaveBeenCalled();
  });

  it("keeps the orbit paused after editing with orbit off and with reduced motion", () => {
    const off = renderStage({ prefs: { minimizedIds: [], running: false, speed: 1 } });
    expect(off.stage.dataset.paused).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(off.stage.dataset.paused).toBe("true");
    off.view.unmount();

    const originalMatchMedia = window.matchMedia;
    const matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    Object.defineProperty(window, "matchMedia", { value: matchMedia, configurable: true });
    try {
      const reduced = renderStage();
      expect(reduced.stage.dataset.paused).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
      expect(reduced.stage.dataset.paused).toBe("true");
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
      expect(reduced.stage.dataset.paused).toBe("true");
    } finally {
      Object.defineProperty(window, "matchMedia", { value: originalMatchMedia, configurable: true });
    }
  });

  it("cancels without saving when the workspace changes while editing", () => {
    const onRenameGroup = vi.fn();
    const r = renderStage({ onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "WsUnsaved" } });
    r.view.rerender(
      <OrbitStage
        cards={r.cards}
        groupNames={r.groupNames}
        engine={makeFakeEngine()}
        prefs={r.prefs}
        openId={null}
        onOpen={r.onOpen}
        onChoice={r.onChoice}
        onCardMenu={r.onCardMenu}
        onMinimize={r.onMinimize}
        onRenameGroup={onRenameGroup}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRenameGroup).not.toHaveBeenCalled();
  });

  it("limits a long name to 60 characters", () => {
    const longName = "A".repeat(70);
    renderStage({ groupNames: { g1: longName, g2: "Terminal 2" } });
    fireEvent.click(screen.getByRole("button", { name: `Rename terminal group ${longName}` }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input.maxLength).toBe(60);
    expect(document.activeElement).toBe(input);
  });

  it("opens one field and keeps focus on double click", () => {
    const { view } = renderStage();
    const button = screen.getByRole("button", { name: "Rename terminal group Terminal 1" });
    fireEvent.click(button);
    fireEvent.doubleClick(button);
    expect(view.container.querySelectorAll(".orbit-hub-rename-overlay")).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });

  it("shortens only the group name and keeps the count visible", () => {
    const longName = "Alpha Paused ".repeat(5).trim();
    const { view } = renderStage({ groupNames: { g1: longName, g2: "Terminal 2" } });
    const hub = view.container.querySelector('[data-orbit-hub="g1"]') as HTMLElement;
    expect(hub.querySelector(".orbit-hub-name-text")?.textContent).toBe(longName);
    expect(hub.querySelector(".orbit-hub-count")?.textContent).toBe(" (2)");
    expect(hub.querySelector(".orbit-hub-name")?.textContent).toBe(`${longName} (2)`);
  });

  it("saves once and closes on a pointerdown outside the field while the click still works", () => {
    const onRenameGroup = vi.fn();
    const { view } = renderStage({ onRenameGroup });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "OutsideName" } });
    const outside = document.createElement("button");
    const outsideClick = vi.fn();
    outside.addEventListener("click", outsideClick);
    view.container.appendChild(outside);
    let callsAfterPointerDown = 0;
    act(() => {
      outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      callsAfterPointerDown = onRenameGroup.mock.calls.length;
      fireEvent.blur(input);
    });
    expect(callsAfterPointerDown).toBe(1);
    expect(onRenameGroup).toHaveBeenCalledTimes(1);
    expect(onRenameGroup).toHaveBeenCalledWith("g1", "OutsideName");
    expect(view.container.querySelector(".orbit-hub-rename-overlay")).toBeNull();
    fireEvent.click(outside);
    expect(outsideClick).toHaveBeenCalledTimes(1);
  });

  it("stays paused under reduced motion and keeps overlay above a card covering the hub", () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    Object.defineProperty(window, "matchMedia", { value: matchMedia, configurable: true });
    const engine = makeFakeEngine({ hubPositions: { g1: { x: 480, y: 395 }, g2: { x: 700, y: 395 } } });
    const { stage, view } = renderStage({ engine });
    expect(stage.dataset.paused).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const overlay = view.container.querySelector(".orbit-hub-rename-overlay") as HTMLElement;
    expect(overlay).not.toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(stage.dataset.paused).toBe("true");
  });
});
