import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrbitStage } from "../../../src/features/terminal/orbit/OrbitStage";
import { OrbitTerminalDialog } from "../../../src/features/terminal/orbit/OrbitTerminalDialog";
import type { OrbitCardData, OrbitEngine, OrbitNode, OrbitPoint } from "../../../src/features/terminal/orbit/orbitTypes";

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

function makeFakeEngine(onSetNodes?: (nodes: readonly OrbitNode[]) => void): OrbitEngine {
  let nodes: readonly OrbitNode[] = [];
  return {
    setNodes(next) {
      nodes = next;
      onSetNodes?.(next);
    },
    setStage() {},
    setDrag() {},
    step() {
      const core: OrbitPoint = { x: 600, y: 400 };
      const groupIds = [...new Set(nodes.map((node) => node.groupId).filter((id): id is string => Boolean(id)))];
      const hubs: Record<string, OrbitPoint> = {};
      if (groupIds.length >= 2) {
        groupIds.forEach((groupId, index) => {
          const angle = (index / groupIds.length) * Math.PI * 2;
          hubs[groupId] = { x: core.x + Math.cos(angle) * 220, y: core.y + Math.sin(angle) * 140 };
        });
      }
      const points: Record<string, OrbitPoint> = {};
      nodes.forEach((node, index) => {
        const anchor = node.groupId && hubs[node.groupId] ? hubs[node.groupId] : core;
        points[node.id] = { x: anchor.x + 80 + index * 10, y: anchor.y - 60 + index * 10 };
      });
      return {
        points,
        hubs,
        scale: 1,
        core,
        rings: [{ rx: 220, ry: 140 }],
        compact: false,
        content: { width: 1200, height: 800 },
      };
    },
    settling() {
      return false;
    },
  };
}

afterEach(() => {
  cleanup();
});

describe("orbit hubs and hub tethers", () => {
  it("renders no hubs or hub tethers with a single group and connects cards to the core", () => {
    const received: OrbitNode[][] = [];
    const engine = makeFakeEngine((nodes) => received.push([...nodes]));
    const cards = [makeCard({ id: "a" }), makeCard({ id: "b" })];
    const { container } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "Terminal 1" }}
        engine={engine}
        prefs={{ minimizedIds: [], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    expect(container.querySelectorAll("[data-orbit-hub]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-orbit-hub-tether]")).toHaveLength(0);
    expect(received.at(-1)?.every((node) => node.groupId === undefined)).toBe(true);
    const tetherA = container.querySelector<SVGLineElement>('[data-orbit-tether="a"]')!;
    expect(tetherA.getAttribute("x1")).toBe("600.00");
    expect(tetherA.getAttribute("y1")).toBe("400.00");
  });

  it("renders hubs with counts, ellipses/titles, calm neighbouring tones, and card->hub->core tethers", () => {
    const received: OrbitNode[][] = [];
    const engine = makeFakeEngine((nodes) => received.push([...nodes]));
    const longName = "Very long group name that should truncate nicely";
    const cards = [
      makeCard({ id: "a", groupId: "g1" }),
      makeCard({ id: "b", groupId: "g1" }),
      makeCard({ id: "c", groupId: "g2" }),
      makeCard({ id: "d", groupId: "g3" }),
      makeCard({ id: "e", groupId: "g1", minimized: true }),
    ];
    const { container, rerender } = render(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: longName, g2: "   ", g3: "Terminal 3" }}
        engine={engine}
        prefs={{ minimizedIds: ["e"], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    const hubs = [...container.querySelectorAll<HTMLElement>("[data-orbit-hub]")];
    expect(hubs).toHaveLength(3);
    expect(hubs[0].querySelector(".orbit-hub-name")?.textContent).toBe(`${longName} (2)`);
    expect(hubs[0].querySelector(".orbit-hub-label")?.getAttribute("title")).toBe(`${longName} (2)`);
    expect(hubs[1].querySelector(".orbit-hub-name")?.textContent).toBe("Unnamed (1)");
    expect(hubs[2].querySelector(".orbit-hub-name")?.textContent).toBe("Terminal 3 (1)");
    expect(hubs[0].dataset.hubTone).not.toBe(hubs[1].dataset.hubTone);
    expect(hubs[1].dataset.hubTone).not.toBe(hubs[2].dataset.hubTone);
    expect(hubs.every((hub) => !hub.style.transform.includes("translate3d(0"))).toBe(true);
    expect(hubs.every((hub) => hub.style.visibility === "")).toBe(true);

    // Card tether connects to its hub, not the core; hub tether connects hub to core.
    const hub1Tether = container.querySelector<SVGLineElement>('[data-orbit-hub-tether="g1"]')!;
    const cardATether = container.querySelector<SVGLineElement>('[data-orbit-tether="a"]')!;
    expect(hub1Tether.getAttribute("x1")).toBe("600.00");
    expect(hub1Tether.getAttribute("y1")).toBe("400.00");
    expect(cardATether.getAttribute("x1")).toBe(hub1Tether.getAttribute("x2"));
    expect(cardATether.getAttribute("y1")).toBe(hub1Tether.getAttribute("y2"));

    // Hovering a card highlights its tether and dims unrelated hubs.
    fireEvent.pointerEnter(container.querySelector('[data-orbit-card-id="a"]')!);
    expect(container.querySelector('[data-orbit-tether="a"]')).toHaveClass("is-active");
    expect(container.querySelector('[data-orbit-hub="g1"]')).not.toHaveClass("is-dimmed");
    expect(container.querySelector('[data-orbit-hub="g2"]')).toHaveClass("is-dimmed");
    fireEvent.pointerLeave(container.querySelector('[data-orbit-card-id="a"]')!);

    // Renaming a group updates the hub label at once.
    rerender(
      <OrbitStage
        cards={cards}
        groupNames={{ g1: "API", g2: "Docs", g3: "Terminal 3" }}
        engine={engine}
        prefs={{ minimizedIds: ["e"], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-orbit-hub="g1"] .orbit-hub-name')?.textContent).toBe("API (2)");

    // Minimising every card of g2 removes its hub; restoring brings it back.
    rerender(
      <OrbitStage
        cards={cards.map((card) => (card.id === "c" ? { ...card, minimized: true } : card))}
        groupNames={{ g1: "API", g2: "Docs", g3: "Terminal 3" }}
        engine={engine}
        prefs={{ minimizedIds: ["c", "e"], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-orbit-hub="g2"]')).toBeNull();
    expect(container.querySelectorAll("[data-orbit-hub]")).toHaveLength(2);

    // Moving card d into g1 leaves only one visible group -> hubs disappear.
    rerender(
      <OrbitStage
        cards={cards.map((card) => (card.id === "c" ? { ...card, minimized: true } : card.id === "d" ? { ...card, groupId: "g1" } : card))}
        groupNames={{ g1: "API", g2: "Docs", g3: "Terminal 3" }}
        engine={engine}
        prefs={{ minimizedIds: ["c", "e"], running: true, speed: 1 }}
        openId={null}
        onOpen={vi.fn()}
        onChoice={vi.fn()}
        onCardMenu={vi.fn()}
        onMinimize={vi.fn()}
      />,
    );
    expect(container.querySelectorAll("[data-orbit-hub]")).toHaveLength(0);
    expect(received.at(-1)?.every((node) => node.groupId === undefined)).toBe(true);
    const singleTether = container.querySelector<SVGLineElement>('[data-orbit-tether="a"]')!;
    expect(singleTether.getAttribute("x1")).toBe("600.00");
    expect(singleTether.getAttribute("y1")).toBe("400.00");
  });
});

describe("orbit dialog header rename button", () => {
  function Harness({ initialName, parentId }: { initialName: string; parentId?: string }) {
    const [name, setName] = useState(initialName);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(initialName);
    const inputRef = createRef<HTMLInputElement>();
    const card = makeCard({ id: "t1", name, parentId, parentName: parentId ? "lead" : undefined });
    return (
      <OrbitTerminalDialog
        card={card}
        cards={parentId ? [makeCard({ id: parentId, name: "lead" }), card] : [card]}
        stageHeight={700}
        terminalSlot={<textarea aria-label="terminal input" />}
        onBeginRename={() => {
          setDraft(name);
          setEditing(true);
        }}
        rename={editing
          ? {
            id: "t1",
            draft,
            inputRef,
            onChange: setDraft,
            onSave: () => {
              if (draft.trim()) setName(draft.trim());
              setEditing(false);
            },
            onCancel: () => setEditing(false),
          }
          : undefined}
        onJump={vi.fn()}
        onMinimize={vi.fn()}
        onClose={vi.fn()}
        onChoice={vi.fn()}
      />
    );
  }

  it("turns the title button into a selected PaneRenameInput, saves on Enter, cancels on Escape and focuses terminal", async () => {
    const user = userEvent.setup();
    render(<Harness initialName="api shell" />);
    const dialog = await screen.findByRole("dialog", { name: "api shell" });
    const renameButton = within(dialog).getByRole("button", { name: "Rename api shell" });
    await user.click(renameButton);
    const input = within(dialog).getByRole("textbox", { name: "New name for api shell" }) as HTMLInputElement;
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("api shell".length);
    await user.keyboard("renamed{Enter}");
    expect(screen.getByRole("dialog", { name: "renamed" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("terminal input")).toHaveFocus();

    // Cancel on Escape restores old name and focuses terminal.
    await user.click(within(dialog).getByRole("button", { name: "Rename renamed" }));
    const input2 = within(dialog).getByRole("textbox", { name: "New name for renamed" });
    await user.type(input2, "discard{Escape}");
    expect(screen.getByRole("dialog", { name: "renamed" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("terminal input")).toHaveFocus();
  });

  it("handles double click, Tab save, very long names, and sub-agent terminals", async () => {
    const user = userEvent.setup();
    const longName = "sub-agent-with-a-very-long-descriptive-terminal-name-123456";
    render(<Harness initialName={longName} parentId="lead" />);
    const dialog = await screen.findByRole("dialog", { name: longName });
    const btn = within(dialog).getByRole("button", { name: `Rename ${longName}` });
    await user.dblClick(btn);
    const input = within(dialog).getByRole("textbox", { name: `New name for ${longName}` }) as HTMLInputElement;
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, "sub-short");
    await user.tab();
    expect(screen.getByRole("dialog", { name: "sub-short" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("terminal input")).toHaveFocus();
  });
});
