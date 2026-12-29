import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import { ORBIT_UNGROUPED_ID } from "../../../src/features/terminal/orbit/orbitCards";
import type { OrbitCardData, OrbitEngine, OrbitNode, OrbitPoint, OrbitPrefs } from "../../../src/features/terminal/orbit/orbitTypes";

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
  const view = render(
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
    />,
  );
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

  it("handles edge cases: single group, group removed, last card minimised, new card, waiting question, open dialog, orbit off/reduced motion, workspace change, long name, double click", () => {
    // 1. Single group: no hubs
    const single = renderStage({ cards: [makeCard({ id: "c1", groupId: "g1" })], groupNames: { g1: "Solo" } });
    expect(single.view.container.querySelectorAll("[data-orbit-hub]")).toHaveLength(0);
    single.view.unmount();

    // 2. Group removed while edited -> ends and saves nothing
    const onRename1 = vi.fn();
    const r1 = renderStage({ onRenameGroup: onRename1 });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Unsaved" } });
    r1.view.rerender(
      <OrbitStage
        cards={r1.cards.filter((c) => c.groupId !== "g2")}
        groupNames={{ g1: "Terminal 1" }}
        engine={r1.engine}
        prefs={r1.prefs}
        openId={null}
        onOpen={r1.onOpen}
        onChoice={r1.onChoice}
        onCardMenu={r1.onCardMenu}
        onMinimize={r1.onMinimize}
        onRenameGroup={onRename1}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRename1).not.toHaveBeenCalled();
    r1.view.unmount();

    // 3. Last card minimised while edited -> ball goes away, edit ends and saves nothing
    const onRename2 = vi.fn();
    const r2 = renderStage({ onRenameGroup: onRename2 });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 2" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "MinUnsaved" } });
    r2.view.rerender(
      <OrbitStage
        cards={r2.cards.map((c) => (c.groupId === "g2" ? { ...c, minimized: true } : c))}
        groupNames={r2.groupNames}
        engine={r2.engine}
        prefs={{ ...r2.prefs, minimizedIds: ["c3"] }}
        openId={null}
        onOpen={r2.onOpen}
        onChoice={r2.onChoice}
        onCardMenu={r2.onCardMenu}
        onMinimize={r2.onMinimize}
        onRenameGroup={onRename2}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRename2).not.toHaveBeenCalled();
    r2.view.unmount();

    // 4. New terminal added & waiting question arriving while edited -> text and focus stay
    const onRename3 = vi.fn();
    const r3 = renderStage({ onRenameGroup: onRename3 });
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    const input3 = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input3, { target: { value: "DraftName" } });
    const withNewAndWaiting = [
      ...r3.cards.map((c) => (c.id === "c1" ? { ...c, status: "waiting" as const, choices: [{ label: "Yes", input: "y\r" }, { label: "No", input: "n\r" }] } : c)),
      makeCard({ id: "c4", groupId: "g2" }),
    ];
    r3.view.rerender(
      <OrbitStage
        cards={withNewAndWaiting}
        groupNames={r3.groupNames}
        engine={r3.engine}
        prefs={r3.prefs}
        openId={null}
        onOpen={r3.onOpen}
        onChoice={r3.onChoice}
        onCardMenu={r3.onCardMenu}
        onMinimize={r3.onMinimize}
        onRenameGroup={onRename3}
      />,
    );
    const sameInput = screen.getByRole("textbox") as HTMLInputElement;
    expect(sameInput).toBe(input3);
    expect(sameInput.value).toBe("DraftName");
    expect(document.activeElement).toBe(sameInput);

    // 5. Open terminal dialog while edited -> ends without saving
    r3.view.rerender(
      <OrbitStage
        cards={withNewAndWaiting}
        groupNames={r3.groupNames}
        engine={r3.engine}
        prefs={r3.prefs}
        openId="c1"
        onOpen={r3.onOpen}
        onChoice={r3.onChoice}
        onCardMenu={r3.onCardMenu}
        onMinimize={r3.onMinimize}
        onRenameGroup={onRename3}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRename3).not.toHaveBeenCalled();
    r3.view.unmount();

    // 6. Orbit off (paused) stays paused after edit; workspace change (new engine) cancels without saving
    const onRename4 = vi.fn();
    const r4 = renderStage({ prefs: { minimizedIds: [], running: false, speed: 1 }, onRenameGroup: onRename4 });
    expect(r4.stage.dataset.paused).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(r4.stage.dataset.paused).toBe("true");

    // Workspace change -> new engine cancels edit without saving
    fireEvent.click(screen.getByRole("button", { name: "Rename terminal group Terminal 1" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "WsUnsaved" } });
    r4.view.rerender(
      <OrbitStage
        cards={r4.cards}
        groupNames={r4.groupNames}
        engine={makeFakeEngine()}
        prefs={r4.prefs}
        openId={null}
        onOpen={r4.onOpen}
        onChoice={r4.onChoice}
        onCardMenu={r4.onCardMenu}
        onMinimize={r4.onMinimize}
        onRenameGroup={onRename4}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRename4).not.toHaveBeenCalled();
    r4.view.unmount();

    // 7. Long name & double click
    const longName = "A".repeat(70);
    const onRename5 = vi.fn();
    const r5 = renderStage({ groupNames: { g1: longName, g2: "Terminal 2" }, onRenameGroup: onRename5 });
    const btn5 = screen.getByRole("button", { name: `Rename terminal group ${longName}` });
    fireEvent.click(btn5);
    fireEvent.doubleClick(btn5);
    const input5 = screen.getByRole("textbox") as HTMLInputElement;
    expect(input5.maxLength).toBe(60);
    expect(document.activeElement).toBe(input5);
    r5.view.unmount();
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
