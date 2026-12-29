import { afterEach, describe, expect, it, vi } from "vitest";
import { ORBIT_SELECTION_EVENTS, blockOrbitSelection } from "../../../src/features/terminal/orbit/orbitSelection";

/** A press or selection that starts in the Orbit stage is cancelled; the rename field keeps its text selectable. */
function startSelectionIn(element: HTMLElement, type: string = "selectstart"): boolean {
  const event = new Event(type, { bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("orbit selection guard", () => {
  let host: HTMLElement | null = null;
  afterEach(() => {
    host?.remove();
    host = null;
  });

  function mount(markup: string): HTMLElement {
    host = document.createElement("div");
    host.className = "orbit-view";
    host.innerHTML = markup;
    for (const type of ORBIT_SELECTION_EVENTS) host.addEventListener(type, blockOrbitSelection);
    document.body.appendChild(host);
    return host;
  }

  it("cancels a selection that starts on the stage background, a label or a control", () => {
    const view = mount(`<div class="orbit-stage"><span class="orbit-summary">3 terminals · 3 in orbit</span><button>Orbit</button></div>`);
    expect(startSelectionIn(view.querySelector(".orbit-stage") as HTMLElement)).toBe(true);
    expect(startSelectionIn(view.querySelector(".orbit-summary") as HTMLElement)).toBe(true);
    expect(startSelectionIn(view.querySelector("button") as HTMLElement)).toBe(true);
  });

  it("cancels the press that would start a selection on the stage, so WebKit cannot start it in the sidebar", () => {
    const view = mount(`<div class="orbit-stage"><span class="orbit-summary">3 terminals · 3 in orbit</span></div>`);
    expect(startSelectionIn(view.querySelector(".orbit-summary") as HTMLElement, "mousedown")).toBe(true);
    expect(startSelectionIn(view.querySelector(".orbit-stage") as HTMLElement, "mousedown")).toBe(true);
  });

  it("lets a selection start inside the rename field and other text fields", () => {
    const view = mount(`<div class="orbit-hub-label"><input class="orbit-hub-rename-input" value="z1" /><textarea>notes</textarea></div>`);
    expect(startSelectionIn(view.querySelector("input") as HTMLElement)).toBe(false);
    expect(startSelectionIn(view.querySelector("input") as HTMLElement, "mousedown")).toBe(false);
    expect(startSelectionIn(view.querySelector("textarea") as HTMLElement)).toBe(false);
  });

  it("moves focus to the pressed button, as the browser would, while the press stays cancelled", () => {
    const view = mount(`<div class="orbit-dock"><button id="dock">Free</button></div>`);
    const button = view.querySelector("#dock") as HTMLElement;
    const event = new Event("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it("moves focus to the nearest focusable ancestor of a press on plain stage content", () => {
    const view = mount(`<div class="orbit-stage" tabindex="-1"><article class="orbit-card"><span>z1</span></article></div>`);
    (view.querySelector("span") as HTMLElement).dispatchEvent(new Event("mousedown", { bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(view.querySelector(".orbit-stage"));
  });

  it("skips a disabled button and uses the next focusable ancestor", () => {
    const view = mount(`<div class="orbit-stage" tabindex="-1"><button disabled>Orbit</button></div>`);
    (view.querySelector("button") as HTMLElement).dispatchEvent(new Event("mousedown", { bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(view.querySelector(".orbit-stage"));
  });

  it("blurs a focused control outside the view when the press has no focusable target", () => {
    const outside = document.createElement("button");
    outside.id = "outside-control";
    document.body.appendChild(outside);
    outside.focus();
    const view = mount(`<article class="orbit-card"><span>z1</span></article>`);
    (view.querySelector("span") as HTMLElement).dispatchEvent(new Event("mousedown", { bubbles: true, cancelable: true }));
    expect(document.activeElement).not.toBe(outside);
    outside.remove();
  });

  it("keeps focus where it is inside a dialog when the press has no focusable target", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.innerHTML = `<button id="dialog-button">Back</button>`;
    document.body.appendChild(dialog);
    const inside = dialog.querySelector("button") as HTMLElement;
    inside.focus();
    const view = mount(`<article class="orbit-card"><span>z1</span></article>`);
    (view.querySelector("span") as HTMLElement).dispatchEvent(new Event("mousedown", { bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(inside);
    dialog.remove();
  });

  it("moves focus from a press without the keyboard focus ring", () => {
    const view = mount(`<div class="orbit-dock"><button id="dock">Free</button></div>`);
    const button = view.querySelector("#dock") as HTMLButtonElement;
    const focus = vi.spyOn(button, "focus");
    button.dispatchEvent(new Event("mousedown", { bubbles: true, cancelable: true }));
    expect(focus).toHaveBeenCalledWith(expect.objectContaining({ focusVisible: false }));
    focus.mockRestore();
  });
});
