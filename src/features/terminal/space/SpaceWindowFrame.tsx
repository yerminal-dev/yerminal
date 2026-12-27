import { Suspense, lazy, type CSSProperties, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { displayPath } from "../displayPath";
import { TerminalAttentionBadge } from "../TerminalAttentionBadge";
import type { TerminalExitOptions } from "../TerminalPane";
import { PaneRenameInput } from "../TerminalPaneMenu";
import type { TerminalSession } from "../terminalTypes";
import { RESIZE_DIRECTIONS, type SpaceResizeDirection } from "./spaceInteraction";
import type { TerminalSpaceController } from "./spaceController";
import { SpaceStateChip, SpaceSummary, terminalStateKind } from "./SpaceSummary";
import type { SpaceRect } from "./spaceTypes";

const TerminalPane = lazy(() => import("../TerminalPane"));

export type SpacePaneDrag = { sourceId: string; pointerId: number; startX: number; startY: number; started: boolean };

type SpaceWindowFrameProps = {
  terminal: TerminalSession;
  space: TerminalSpaceController;
  spaceActive: boolean;
  paneRect?: SpaceRect;
  hasLayout: boolean;
  focusedTerminalId: string | null;
  activeTerminalId: string | null;
  visibleTerminalIds: readonly string[];
  terminalCount: number;
  editingTerminalId: string | null;
  terminalNameDraft: string;
  nameInputRef: RefObject<HTMLInputElement | null>;
  paneRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  paneDragRef: MutableRefObject<SpacePaneDrag | null>;
  draggingPaneId: string | null;
  dropTargetPaneId: string | null;
  setDraggingPaneId: (sessionId: string | null) => void;
  setDropTargetPaneId: (sessionId: string | null) => void;
  findPaneAtPoint: (clientX: number, clientY: number, sourceId: string) => string | null;
  finishPaneDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  focusTerminalInSpace: (sessionId: string) => void;
  onOpenPaneMenu: (terminal: TerminalSession, event: ReactMouseEvent) => void;
  onFocus: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onToggleFocus: (terminalId: string) => void;
  onBeginRename: (terminal: TerminalSession) => void;
  onChangeRenameDraft: (value: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
  onExit: (sessionId: string, options?: TerminalExitOptions) => void;
  onLinkHint?: (message: string) => void;
};

export function SpaceWindowFrame({
  terminal,
  space,
  spaceActive,
  paneRect,
  hasLayout,
  focusedTerminalId,
  activeTerminalId,
  visibleTerminalIds,
  terminalCount,
  editingTerminalId,
  terminalNameDraft,
  nameInputRef,
  paneRefs,
  paneDragRef,
  draggingPaneId,
  dropTargetPaneId,
  setDraggingPaneId,
  setDropTargetPaneId,
  findPaneAtPoint,
  finishPaneDrag,
  focusTerminalInSpace,
  onOpenPaneMenu,
  onFocus,
  onClose,
  onToggleFocus,
  onBeginRename,
  onChangeRenameDraft,
  onSaveRename,
  onCancelRename,
  onExit,
  onLinkHint,
}: SpaceWindowFrameProps) {
  const spaceRect = spaceActive ? space.rects[terminal.id] : undefined;
  const rect = spaceActive ? spaceRect : paneRect;
  const isFloating = spaceActive || (!focusedTerminalId && space.mode === "floating" && visibleTerminalIds.includes(terminal.id));
  const isSingleTerminal = focusedTerminalId === terminal.id || (!hasLayout && space.mode === "tiled" && visibleTerminalIds.length === 1 && visibleTerminalIds[0] === terminal.id);
  const hasPaneHeader = spaceActive ? true : Boolean(rect && (isFloating || space.mode === "tiled"));
  const detailLevel = spaceActive ? space.detailFor(terminal.id) : undefined;
  const filtered = spaceActive ? space.isFiltered(terminal.id) : false;
  const interactive = spaceActive ? space.interactiveFor(terminal.id) : undefined;
  const statusKind = spaceActive ? terminalStateKind(terminal) : undefined;
  const windowCount = spaceActive ? terminalCount : visibleTerminalIds.length;
  const style: CSSProperties = rect
    ? spaceActive && spaceRect
      ? { left: `${spaceRect.x}px`, top: `${spaceRect.y}px`, width: `${spaceRect.width}px`, height: `${spaceRect.height}px` }
      : { left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.width}%`, height: `${rect.height}%` }
    : { display: "none" };
  const startDragOrReorder = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button, .space-resize-handle")) return;
    if (spaceActive) { space.startDrag(terminal.id, event); return; }
    if (!hasLayout || focusedTerminalId) return;
    if (isFloating) return;
    event.preventDefault();
    onFocus(terminal.id);
    paneDragRef.current = { sourceId: terminal.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, started: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const movePaneOrSpace = (event: ReactPointerEvent<HTMLElement>) => {
    if (spaceActive) { space.moveDrag(terminal.id, event); return; }
    const drag = paneDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.started && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
    drag.started = true;
    setDraggingPaneId(drag.sourceId);
    setDropTargetPaneId(findPaneAtPoint(event.clientX, event.clientY, drag.sourceId));
  };
  const endPaneOrSpace = (event: ReactPointerEvent<HTMLElement>) => {
    if (spaceActive) { space.endDrag(terminal.id, event); return; }
    finishPaneDrag(event);
  };
  const cancelPaneOrSpace = (event: ReactPointerEvent<HTMLElement>) => {
    if (spaceActive) { space.cancelDrag(terminal.id, event); return; }
    if (paneDragRef.current?.pointerId !== event.pointerId) return;
    paneDragRef.current = null;
    setDraggingPaneId(null);
    setDropTargetPaneId(null);
  };
  return <div
    className={`terminal-pane-frame ${rect && !spaceActive && hasLayout ? "layout-pane" : ""} ${isSingleTerminal ? "single-terminal-pane" : ""} ${isFloating ? "floating-terminal-window" : ""}${spaceActive ? " space-window" : ""} ${!isFloating && space.mode === "tiled" ? "tiled-pane" : ""}`}
    style={style}
    ref={(element) => {
      if (element) paneRefs.current.set(terminal.id, element);
      else paneRefs.current.delete(terminal.id);
    }}
    data-terminal-id={terminal.id}
    data-space-terminal-id={spaceActive ? terminal.id : undefined}
    data-active={spaceActive ? (terminal.id === space.selectedId ? "true" : undefined) : terminal.id === activeTerminalId ? "true" : undefined}
    data-selected={spaceActive && terminal.id === space.selectedId ? "true" : undefined}
    data-detail={detailLevel}
    data-filtered={filtered ? "true" : undefined}
    data-interactive={spaceActive ? String(Boolean(interactive)) : undefined}
    data-status={statusKind}
    data-waiting={spaceActive && space.waitingIds.includes(terminal.id) ? "true" : undefined}
    data-dragging={space.draggingSessionId === terminal.id ? "true" : undefined}
    data-resizing={space.resizingSessionId === terminal.id ? "true" : undefined}
    data-drag-over={dropTargetPaneId === terminal.id ? "true" : undefined}
    data-drag-source={draggingPaneId === terminal.id ? "true" : undefined}
    onContextMenu={(event) => onOpenPaneMenu(terminal, event)}
  >
    {spaceActive && RESIZE_DIRECTIONS.map((direction: SpaceResizeDirection) => <div
      key={direction}
      className={`floating-terminal-resize-handle space-resize-handle ${direction.includes("-") ? "corner" : "edge"} ${direction}`}
      role="separator"
      tabIndex={0}
      aria-orientation={direction === "left" || direction === "right" ? "vertical" : direction === "top" || direction === "bottom" ? "horizontal" : undefined}
      aria-label={`Resize ${terminal.name} ${direction}`}
      aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown"
      title="Drag to resize · Alt+Shift+Arrow to adjust while focused"
      onFocus={() => focusTerminalInSpace(terminal.id)}
      onKeyDown={(event) => {
        if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
        if (space.nudgeResize(terminal.id, direction, event.key)) {
          event.preventDefault();
          event.stopPropagation();
          onFocus(terminal.id);
        }
      }}
      onPointerDown={(event) => space.startResize(terminal.id, direction, event)}
      onPointerMove={(event) => space.moveResize(terminal.id, event)}
      onPointerUp={(event) => space.endResize(terminal.id, event)}
      onPointerCancel={(event) => space.cancelResize(terminal.id, event)}
    />)}
    <div className="pane-box" data-focused={focusedTerminalId === terminal.id ? "true" : undefined}>
    {hasPaneHeader && <header
      className={`terminal-pane-header ${isSingleTerminal ? "single-terminal-pane-header" : ""}`}
      onPointerDown={startDragOrReorder}
      onPointerMove={movePaneOrSpace}
      onPointerUp={endPaneOrSpace}
      onPointerCancel={cancelPaneOrSpace}
      onMouseDown={(event) => {
        if (!isFloating || windowCount <= 1 || event.button !== 1) return;
        if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button")) return;
        event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (!isFloating || windowCount <= 1 || event.button !== 1) return;
        if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button")) return;
        event.preventDefault();
        event.stopPropagation();
        onClose(terminal.id);
      }}
    >
      <span className={`pane-dot${terminal.exited ? "" : " on"}`} aria-hidden="true" />
      {editingTerminalId === terminal.id ? <PaneRenameInput terminalName={terminal.name} value={terminalNameDraft} inputRef={nameInputRef} onChange={onChangeRenameDraft} onSave={onSaveRename} onCancel={onCancelRename} />
        : <span className="terminal-pane-title" title={terminal.name} onDoubleClick={() => onBeginRename(terminal)}>{terminal.name}</span>}
      {terminal.workingDirectory && <span className="pane-cwd" title={displayPath(terminal.workingDirectory) ?? undefined}>{displayPath(terminal.workingDirectory)}</span>}
      <span className="pane-spacer" />
      {spaceActive && <SpaceStateChip terminal={terminal} />}
      <TerminalAttentionBadge sessionId={terminal.id} />
      {focusedTerminalId === terminal.id && <span className="pane-focus-badge" title="Only this terminal is shown. Press Esc to show all.">Focused</span>}
      {(focusedTerminalId === terminal.id || windowCount > 1) && <button className="pane-icon-button pane-show-all" type="button" aria-label={focusedTerminalId === terminal.id ? "Show all terminals" : "Focus " + terminal.name} aria-pressed={focusedTerminalId === terminal.id} data-active={focusedTerminalId === terminal.id ? "true" : undefined} title={focusedTerminalId === terminal.id ? "Focus mode on: show all terminals (Esc)" : "Focus mode: show only this terminal"} onClick={() => onToggleFocus(terminal.id)}>{focusedTerminalId === terminal.id ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>}</button>}
      <button className="pane-icon-button pane-close" type="button" aria-label={"Close " + terminal.name} title="Close terminal" onClick={() => onClose(terminal.id)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
    </header>}
    <div
      className="terminal-pane-body"
      onPointerDown={(event) => {
        if (!spaceActive || interactive || event.button !== 0) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(".space-far-head")) return;
        event.preventDefault();
        event.stopPropagation();
        space.flyToTerminal(terminal.id);
      }}
    >
      <Suspense key={terminal.id} fallback={<div className="terminal-placeholder">Loading terminal…</div>}>
        <TerminalPane
          sessionId={terminal.id}
          shell={terminal.shell}
          profileId={terminal.profileId}
          workingDirectory={terminal.workingDirectory}
          startCommand={terminal.startCommand}
          focusOnStart={terminal.focusOnStart}
          active={spaceActive ? terminal.id === space.selectedId : terminal.id === activeTerminalId}
          visible={spaceActive ? true : Boolean(rect)}
          detail={detailLevel}
          interactive={interactive}
          onLinkHint={onLinkHint}
          onFocus={focusTerminalInSpace}
          onExit={onExit}
        />
      </Suspense>
    </div>
    {spaceActive && detailLevel && detailLevel !== "near" && <SpaceSummary
      sessionId={terminal.id}
      terminal={terminal}
      detail={detailLevel}
      tier={space.detail.farTiers[terminal.id] ?? 0}
      waiting={space.waitingIds.includes(terminal.id)}
      onBodyPointerDown={(event) => {
        if (event.button !== 0) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(".space-far-head, .space-mid-head, button, input")) return;
        event.preventDefault();
        event.stopPropagation();
        space.flyToTerminal(terminal.id);
      }}
      onDragPointerDown={(event) => {
        if (event.button !== 0) return;
        if (event.target instanceof Element && event.target.closest("button, input")) return;
        space.startDrag(terminal.id, event);
      }}
      onDragPointerMove={(event) => space.moveDrag(terminal.id, event)}
      onDragPointerUp={(event) => space.endDrag(terminal.id, event)}
      onDragPointerCancel={(event) => space.cancelDrag(terminal.id, event)}
    />}
    </div>
  </div>;
}
