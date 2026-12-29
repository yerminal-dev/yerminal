/** What a press may focus: the same controls the browser would focus itself, minus disabled ones. */
const FOCUS_TARGET = "button, [tabindex]";

/**
 * The Orbit stage, dock and controls are not text. A press in them must not start a text selection: WebKit would
 * otherwise start it at the nearest selectable text outside the view (the terminal list beside it), so the press
 * itself is cancelled. The press still does what the browser would have done with focus: it moves focus to the
 * nearest focusable ancestor, or leaves the view's focus when there is none (not inside a dialog). Text fields keep
 * their own focus and selection, so the rename field stays editable.
 */
export function blockOrbitSelection(event: Event): void {
  const target = event.target;
  if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;
  event.preventDefault();
  if (event.type !== "mousedown" || !(target instanceof Element)) return;
  const view = event.currentTarget instanceof Element ? event.currentTarget : null;
  for (let el: Element | null = target; el && el !== view; el = el.parentElement) {
    if (el instanceof HTMLElement && el.matches(FOCUS_TARGET) && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true") {
      // a press is not keyboard use: focus moves without the focus ring that keyboard focus shows
      el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
      return;
    }
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement && !active.closest("[role='dialog']")) active.blur();
}

/** The events that start a selection: the press (which WebKit uses) and the selection itself. */
export const ORBIT_SELECTION_EVENTS = ["mousedown", "selectstart"] as const;
