import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EditorTabStrip } from "../../src/features/editor/EditorTabStrip";

// jsdom has no layout: the strip geometry is read from this object.
const layout = { client: 300, scroll: 1500 };
const scrollValues = new WeakMap<Element, number>();
const maxScroll = () => Math.max(0, layout.scroll - layout.client);

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.classList.contains("editor-file-tabs") ? layout.client : 0; } });
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get(this: HTMLElement) { return this.classList.contains("editor-file-tabs") ? layout.scroll : 0; } });
  Object.defineProperty(HTMLElement.prototype, "scrollLeft", {
    configurable: true,
    get(this: HTMLElement) { return scrollValues.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { scrollValues.set(this, Math.max(0, Math.min(maxScroll(), value))); },
  });
});

afterAll(() => {
  for (const key of ["clientWidth", "scrollWidth", "scrollLeft"]) {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
});

afterEach(() => {
  cleanup();
  layout.client = 300;
  layout.scroll = 1500;
  vi.unstubAllGlobals();
});

type Observed = { callback: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; targets: Set<Element> };

// Fires its callback only for elements it was told to observe, like a real ResizeObserver would for a size change.
function stubResizeObserver(): Observed[] {
  const observers: Observed[] = [];
  class FakeResizeObserver {
    targets = new Set<Element>();
    observe = vi.fn((target: Element) => { this.targets.add(target); });
    disconnect = vi.fn(() => { this.targets.clear(); });
    constructor(callback: () => void) {
      observers.push({ callback, observe: this.observe, disconnect: this.disconnect, targets: this.targets });
    }
  }
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  return observers;
}

/** Simulates a size change of `target`: the observer fires only if it observes that element. */
function sizeChanged(observers: Observed[], target: Element) {
  const observer = observers.find((item) => item.targets.has(target));
  act(() => { observer?.callback(); });
  return Boolean(observer);
}

function strip(tabKey: string, activeTabId: string | null, count = 15) {
  const ids = Array.from({ length: count }, (_, index) => `file-${index}`);
  return <EditorTabStrip groupName="Editor 1" activeTabId={activeTabId} tabKey={tabKey} onContextMenu={() => {}}>
    {ids.map((id) => <div key={id} className={"editor-file-tab" + (id === activeTabId ? " selected" : "")} data-tab-id={id}>
      <button className="editor-file-tab-select" role="tab" aria-selected={id === activeTabId} type="button">{id}</button>
      <button className="editor-file-tab-close" type="button" aria-label={"Close " + id}>×</button>
    </div>)}
  </EditorTabStrip>;
}

function wheel(target: Element, init: WheelEventInit) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function parts(container: HTMLElement) {
  return {
    nav: container.querySelector(".editor-file-tabs") as HTMLElement,
    bar: container.querySelector(".editor-file-tabs-scrollbar") as HTMLElement,
    thumb: container.querySelector(".editor-file-tabs-scrollbar-thumb") as HTMLElement,
  };
}

describe("tab strip: accessibility", () => {
  it("points the scrollbar at the strip with aria-controls and keeps it out of the tab order", () => {
    const { container } = render(strip("a", "file-0"));
    const { nav, bar } = parts(container);
    expect(nav.id).not.toBe("");
    expect(bar.getAttribute("aria-controls")).toBe(nav.id);
    expect(bar.hasAttribute("tabindex")).toBe(false);
    expect(bar.tabIndex).toBe(-1);
  });
});

describe("tab strip: wheel at the end of the strip", () => {
  it("does not swallow a wheel that cannot move the strip, so the page can take it", () => {
    const { container } = render(strip("a", "file-0"));
    const { nav } = parts(container);
    nav.scrollLeft = 1200;
    const event = wheel(nav, { deltaY: 120 });
    expect(nav.scrollLeft).toBe(1200);
    expect(event.defaultPrevented).toBe(false);
  });

  it("still takes the wheel while the strip can move", () => {
    const { container } = render(strip("a", "file-0"));
    const { nav } = parts(container);
    const event = wheel(nav, { deltaY: 120 });
    expect(nav.scrollLeft).toBe(120);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("tab strip: thumb follows every content width change", () => {
  it("observes the strip and every tab, and re-observes when tabs change", () => {
    const observers = stubResizeObserver();
    const { container, rerender } = render(strip("a|b", "file-0"));
    const { nav } = parts(container);
    const observed = observers[0].observe.mock.calls.map(([target]) => target as Element);
    expect(observed).toContain(nav);
    expect(observed.filter((target) => target.classList.contains("editor-file-tab"))).toHaveLength(15);
    rerender(strip("a|b|c", "file-0", 16));
    expect(observers.length).toBeGreaterThanOrEqual(2);
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it("refreshes the thumb when a tab grows without any tab-list change", () => {
    const observers = stubResizeObserver();
    const { container } = render(strip("a|b", "file-0"));
    const { thumb } = parts(container);
    expect(parseFloat(thumb.style.width)).toBeCloseTo(60);
    layout.scroll = 3600; // a rename or dirty mark widened a tab
    const tab = container.querySelector(".editor-file-tab") as Element;
    expect(sizeChanged(observers, tab)).toBe(true);
    expect(parseFloat(thumb.style.width)).toBe(28);
  });

  it("refreshes the thumb when fonts finish loading", () => {
    const fonts = new EventTarget();
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    try {
      stubResizeObserver();
      const { container } = render(strip("a|b", "file-0"));
      const { thumb } = parts(container);
      expect(parseFloat(thumb.style.width)).toBeCloseTo(60);
      layout.scroll = 3000;
      act(() => { fonts.dispatchEvent(new Event("loadingdone")); });
      expect(parseFloat(thumb.style.width)).toBeCloseTo(30);
    } finally {
      delete (document as unknown as Record<string, unknown>).fonts;
    }
  });

  it("releases its observers on unmount", () => {
    const observers = stubResizeObserver();
    const { unmount } = render(strip("a", "file-0"));
    unmount();
    expect(observers[0].disconnect).toHaveBeenCalled();
  });
});
