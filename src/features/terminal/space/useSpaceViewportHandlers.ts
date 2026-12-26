import { useCallback, useEffect, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { rectVisibleOnScreen } from "./spaceCamera";
import { isEditableShortcutTarget, spaceShortcutAction } from "./spaceRouting";
import { setSpaceLook } from "./spaceViewStore";
import { setSpaceNavigation } from "./spaceNavigation";
import type { TerminalSpaceController } from "./spaceController";

export function useSpaceViewportHandlers(space: TerminalSpaceController, spaceActive: boolean, workspaceId: string) {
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
    const selectedId = space.selectedId;
    const rect = selectedId ? space.rects[selectedId] : undefined;
    const selectedNearOnScreen = Boolean(selectedId && rect && space.detailFor(selectedId) === "near"
      && rectVisibleOnScreen(rect, space.camera, space.viewport));
    setSpaceLook({
      workspaceId,
      selectedId,
      selectedNearOnScreen,
      onScreenNearIds: space.detail.nearIds.filter((id) => !space.isFiltered(id)),
    });
    return () => setSpaceLook(null);
  }, [spaceActive, workspaceId, space.selectedId, space.rects, space.detail, space.detailFor, space.isFiltered, space.camera, space.viewport]);

  useEffect(() => {
    if (!spaceActive) return;
    const element = space.viewportRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-space-chrome], .space-minimap, .space-edge-marker, .space-group-label")) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        space.zoomAtPointer(event.clientX, event.clientY, event.deltaY, event.deltaMode);
        return;
      }
      const windowElement = target?.closest<HTMLElement>("[data-space-terminal-id]");
      const id = windowElement?.dataset.spaceTerminalId;
      if (id && space.detailFor(id) === "near" && Math.abs(space.camera.z - 1) <= 1e-6) return;
      event.preventDefault();
      event.stopPropagation();
      space.zoomAtPointer(event.clientX, event.clientY, event.deltaY, event.deltaMode);
    };
    element.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => element.removeEventListener("wheel", onWheel, { capture: true });
  }, [spaceActive, space.viewportRef, space.zoomAtPointer, space.detailFor, space.camera.z]);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!spaceActive) return;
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
    if (action === "fit-all") space.fitAll();
    else if (action === "fit-group") space.fitGroup();
    else if (action === "zoom-100") space.zoom100();
    else if (action === "zoom-in") space.zoomBy(1.25);
    else if (action === "zoom-out") space.zoomBy(1 / 1.25);
    else if (action === "next-waiting") space.nextWaiting();
    else if (action === "escape") space.selectTerminal(null);
  }, [space, spaceActive]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!spaceActive || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-space-chrome], .space-minimap, .space-edge-marker, .space-window, .space-group-label, .floating-terminal-dock-guides")) return;
    space.startPan(event);
  }, [space, spaceActive]);

  return { onKeyDown, onPointerDown };
}
