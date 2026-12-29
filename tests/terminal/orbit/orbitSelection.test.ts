import { afterEach, describe, expect, it } from "vitest";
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
});
