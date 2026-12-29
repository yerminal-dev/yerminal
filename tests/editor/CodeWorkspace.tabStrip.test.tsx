import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeWorkspace, type EditorFileTab } from "../../src/features/editor/CodeWorkspace";

afterEach(cleanup);

function tab(id: string): EditorFileTab {
  return {
    id, root: "/repo", path: `/repo/${id}.ts`, name: `${id}.ts`, status: "ready",
    content: "x", savedContent: "x", error: null, sourceLabel: null, sourceCommitId: null,
    snapshot: null, isSaving: false, saveError: null,
  };
}

function renderStrip(ids: string[], activeTabId = ids[0] ?? null) {
  const group = { id: "group-1", name: "Editor 1", tabIds: ids, activeTabId };
  const props = {
    workspaceId: "workspace-1", tabs: ids.map(tab), groups: [group], activeGroupId: "group-1",
    onSelect: vi.fn(), onActivateGroup: vi.fn(), onClose: vi.fn(), onChange: vi.fn(), onSave: vi.fn(),
    onMoveTab: vi.fn(), onCloseGroup: vi.fn(), onModeState: vi.fn(),
  };
  const view = render(<CodeWorkspace {...props} />);
  return { ...view, props, group };
}

function makeScrollable(strip: HTMLElement, { clientWidth = 300, scrollWidth = 1500 } = {}) {
  let scrollLeft = 0;
  Object.defineProperty(strip, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(strip, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(strip, "scrollLeft", { configurable: true, get: () => scrollLeft, set: (value: number) => { scrollLeft = value; } });
  return { get: () => scrollLeft };
}

describe("editor tab strip sideways scrolling", () => {
  it("turns a vertical wheel over the strip into horizontal scroll", () => {
    const ids = Array.from({ length: 15 }, (_, index) => `file-${index}`);
    const { container } = renderStrip(ids);
    const strip = container.querySelector(".editor-file-tabs") as HTMLElement;
    const scroll = makeScrollable(strip);
    fireEvent.wheel(strip, { deltaY: 120, bubbles: true, cancelable: true });
    expect(scroll.get()).toBe(120);
    fireEvent.wheel(strip, { deltaX: 60, bubbles: true, cancelable: true });
    expect(scroll.get()).toBe(180);
  });

  it("scrolls the newly selected tab fully into view", () => {
    const ids = Array.from({ length: 15 }, (_, index) => `file-${index}`);
    const { container, rerender, props } = renderStrip(ids, ids[0]);
    const strip = container.querySelector(".editor-file-tabs") as HTMLElement;
    const scroll = makeScrollable(strip, { clientWidth: 300, scrollWidth: 3000 });
    const tabs = Array.from(container.querySelectorAll<HTMLElement>(".editor-file-tab"));
    tabs.forEach((element, index) => {
      Object.defineProperty(element, "offsetLeft", { configurable: true, value: index * 170 });
      Object.defineProperty(element, "offsetWidth", { configurable: true, value: 168 });
    });
    rerender(<CodeWorkspace {...props} groups={[{ ...props.groups[0], activeTabId: ids[14] }]} />);
    expect(scroll.get()).toBe(14 * 170 + 168 - 300);
  });
});
