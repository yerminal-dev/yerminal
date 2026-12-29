/**
 * The Orbit stage, dock and controls are not text. A press in them must not start a text selection: WebKit would
 * otherwise start it at the nearest selectable text outside the view (the terminal list beside it), so the press
 * itself is cancelled. Text fields keep their own focus and selection, so the rename field stays editable.
 */
export function blockOrbitSelection(event: Event): void {
  const target = event.target;
  if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;
  event.preventDefault();
}

/** The events that start a selection: the press (which WebKit uses) and the selection itself. */
export const ORBIT_SELECTION_EVENTS = ["mousedown", "selectstart"] as const;
