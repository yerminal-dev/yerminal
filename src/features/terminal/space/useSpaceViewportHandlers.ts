import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { rectVisibleOnScreen } from "./spaceCamera";
import { isEditableShortcutTarget, spaceShortcutAction } from "./spaceRouting";
import { setSpaceLook } from "./spaceViewStore";
import { setSpaceNavigation } from "./spaceNavigation";
import type { TerminalSpaceController } from "./spaceController";

function isFullZoom(z: number): boolean {
  return Math.abs(z - 1) <= 1e-6;
}

export function useSpaceViewportHandlers(space: TerminalSpaceController, spaceActive: boolean, workspaceId: string) {
  const spaceRef = useRef(space);
  spaceRef.current = space;

  useEffect(() => {
    if (!spaceActive) {
      setSpaceNavigation(null);
      return;
    }
    setSpaceNavigation({ workspaceId, flyToTerminal: space.flyToTerminal, fitGroup: space.fitGroup });
    return () => setSpaceNavigation(null);
  }, [spaceActive, workspaceId, space.flyToTerminal, space.fitGroup]);

  useEffect(() => {
    if (!spaceActive) {
      setSpaceLook(null);
      return;
    }
    const current = spaceRef.current;
    const selectedId = current.selectedId;
    const rect = selectedId ? current.rects[selectedId] : undefined;
    const selectedNearOnScreen = Boolean(selectedId && rect && current.viewportVisible
      && current.detailFor(selectedId) === "near"
      && rectVisibleOnScreen(rect, current.getCamera(), current.viewport));
    setSpaceLook({ workspaceId, selectedId, selectedNearOnScreen });
  }, [spaceActive, workspaceId, space.selectedId, space.rects, space.detail, space.viewportVisible, space.viewport, space.camera]);
  useEffect(() => () => setSpaceLook(null), []);

  useEffect(() => {
    if (!spaceActive) return;
    const element = spaceRef.current.viewportRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-space-chrome], .space-minimap, .space-edge-marker, .space-group-label")) return;
      const current = spaceRef.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        current.zoomAtPointer(event.clientX, event.clientY, event.deltaY, event.deltaMode);
        return;
      }
      const windowElement = target?.closest<HTMLElement>("[data-space-terminal-id]");
      const id = windowElement?.dataset.spaceTerminalId;
      const atFullZoom = Math.abs(current.getCamera().z - 1) <= 1e-6;
      if (id && atFullZoom && current.detailFor(id) === "near") return;
      event.preventDefault();
      event.stopPropagation();
      current.zoomAtPointer(event.clientX, event.clientY, event.deltaY, event.deltaMode);
    };
    const onPointerMove = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const card = target?.closest<HTMLElement>("[data-space-terminal-id]");
      spaceRef.current.setHoveredSession(card?.dataset.spaceTerminalId ?? null);
    };
    const onPointerLeave = () => spaceRef.current.setHoveredSession(null);
    const onDoubleClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-space-chrome], .space-minimap, .space-edge-marker, .space-group-label, button, input, select, textarea, [contenteditable=true], .pane-rename, .terminal-pane-title")) return;
      const current = spaceRef.current;
      const card = target?.closest<HTMLElement>("[data-space-terminal-id]");
      if (card) {
        const id = card.dataset.spaceTerminalId;
        if (id && !isFullZoom(current.getCamera().z)) {
          event.preventDefault();
          current.flyToTerminal(id);
        }
        return;
      }
      if (target?.closest(".space-window")) return;
      event.preventDefault();
      current.resetView();
    };
    const onContextMenu = (event: MouseEvent) => {
      if (spaceRef.current.layout !== "orbit") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".space-window, [data-space-chrome], .space-minimap, .space-group-label")) return;
      event.preventDefault();
    };
    element.addEventListener("wheel", onWheel, { capture: true, passive: false });
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerleave", onPointerLeave);
    element.addEventListener("dblclick", onDoubleClick);
    element.addEventListener("contextmenu", onContextMenu);
    return () => {
      element.removeEventListener("wheel", onWheel, { capture: true });
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerleave", onPointerLeave);
      element.removeEventListener("dblclick", onDoubleClick);
      element.removeEventListener("contextmenu", onContextMenu);
    };
  }, [spaceActive, space.viewportRef]);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!spaceActive) return;
    const current = spaceRef.current;
    const target = event.target as HTMLElement | null;
    const editable = target ? isEditableShortcutTarget({
      tagName: target.tagName,
      className: typeof target.className === "string" ? target.className : "",
      isContentEditable: target.isContentEditable,
      insideDialog: Boolean(target.closest("[role=dialog], [role=alertdialog], [role=menu]")),
      insideMonaco: Boolean(target.closest(".monaco-code-editor")),
    }) : false;
    const action = spaceShortcutAction({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      repeat: event.repeat,
      defaultPrevented: event.defaultPrevented,
      modalOpen: Boolean(document.querySelector("[aria-modal=\"true\"]")),
      editable,
      terminalFocused: Boolean(target?.closest(".xterm")),
    });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "fit-all") current.fitAll();
    else if (action === "fit-group") current.fitGroup();
    else if (action === "zoom-100") current.zoom100();
    else if (action === "zoom-in") current.zoomBy(1.25);
    else if (action === "zoom-out") current.zoomBy(1 / 1.25);
    else if (action === "next-waiting") current.nextWaiting();
    else if (action === "escape") current.selectTerminal(null);
  }, [spaceActive]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!spaceActive) return;
    const current = spaceRef.current;
    if (current.layout !== "orbit" && event.button !== 0) return;
    if (current.layout === "orbit" && event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-space-chrome], .space-minimap, .space-edge-marker, .space-window, .space-group-label, .floating-terminal-dock-guides")) return;
    if (event.button === 2) event.preventDefault();
    current.startPan(event);
  }, [spaceActive]);

  return { onKeyDown, onPointerDown };
}
