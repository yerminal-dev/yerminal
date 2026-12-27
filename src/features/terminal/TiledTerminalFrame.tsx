import type { CSSProperties, MouseEvent as ReactMouseEvent, MutableRefObject, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from "react";
import { displayPath } from "./displayPath";
import { TerminalAttentionBadge } from "./TerminalAttentionBadge";
import { PaneRenameInput } from "./TerminalPaneMenu";
import type { TerminalSession } from "./terminalTypes";
import type { SpaceRect, TerminalLayoutMode } from "./space/spaceTypes";

export type SpacePaneDrag = { sourceId: string; pointerId: number; startX: number; startY: number; started: boolean };

type Props = {
  terminal: TerminalSession;
  mode: TerminalLayoutMode;
  paneRect?: SpaceRect;
  hasLayout: boolean;
  focusedTerminalId: string | null;
  activeTerminalId: string | null;
  visibleTerminalIds: readonly string[];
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
  onOpenPaneMenu: (terminal: TerminalSession, event: ReactMouseEvent) => void;
  onFocus: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onToggleFocus: (terminalId: string) => void;
  onBeginRename: (terminal: TerminalSession) => void;
  onChangeRenameDraft: (value: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
  children: ReactNode;
};

export function TiledTerminalFrame({
  terminal, mode, paneRect, hasLayout, focusedTerminalId, activeTerminalId, visibleTerminalIds,
  editingTerminalId, terminalNameDraft, nameInputRef, paneRefs, paneDragRef, draggingPaneId,
  dropTargetPaneId, setDraggingPaneId, setDropTargetPaneId, findPaneAtPoint, finishPaneDrag,
  onOpenPaneMenu, onFocus, onClose, onToggleFocus, onBeginRename, onChangeRenameDraft,
  onSaveRename, onCancelRename, children,
}: Props) {
  const rect = paneRect;
  const isFloating = !focusedTerminalId && mode === "floating" && visibleTerminalIds.includes(terminal.id);
  const isSingleTerminal = focusedTerminalId === terminal.id
    || (!hasLayout && mode === "tiled" && visibleTerminalIds.length === 1 && visibleTerminalIds[0] === terminal.id);
  const hasPaneHeader = Boolean(rect && (isFloating || mode === "tiled"));
  const style: CSSProperties = rect
    ? { left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.width}%`, height: `${rect.height}%` }
    : { display: "none" };
  const startDragOrReorder = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button")) return;
    if (!hasLayout || focusedTerminalId) return;
    if (isFloating) return;
    event.preventDefault();
    onFocus(terminal.id);
    paneDragRef.current = { sourceId: terminal.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, started: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const movePane = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = paneDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.started && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
    drag.started = true;
    setDraggingPaneId(drag.sourceId);
    setDropTargetPaneId(findPaneAtPoint(event.clientX, event.clientY, drag.sourceId));
  };
  const cancelPane = (event: ReactPointerEvent<HTMLElement>) => {
    if (paneDragRef.current?.pointerId !== event.pointerId) return;
    paneDragRef.current = null;
    setDraggingPaneId(null);
    setDropTargetPaneId(null);
  };
  return <div
    className={`terminal-pane-frame ${rect && hasLayout ? "layout-pane" : ""} ${isSingleTerminal ? "single-terminal-pane" : ""} ${isFloating ? "floating-terminal-window" : ""} ${!isFloating && mode === "tiled" ? "tiled-pane" : ""}`}
    style={style}
    ref={(element) => {
      if (element) paneRefs.current.set(terminal.id, element);
      else paneRefs.current.delete(terminal.id);
    }}
    data-terminal-id={terminal.id}
    data-active={terminal.id === activeTerminalId ? "true" : undefined}
    data-drag-over={dropTargetPaneId === terminal.id ? "true" : undefined}
    data-drag-source={draggingPaneId === terminal.id ? "true" : undefined}
    onContextMenu={(event) => onOpenPaneMenu(terminal, event)}
  >
    <div className="pane-box" data-focused={focusedTerminalId === terminal.id ? "true" : undefined}>
      {hasPaneHeader && <header
        className={`terminal-pane-header ${isSingleTerminal ? "single-terminal-pane-header" : ""}`}
        onPointerDown={startDragOrReorder}
        onPointerMove={movePane}
        onPointerUp={finishPaneDrag}
        onPointerCancel={cancelPane}
        onMouseDown={(event) => {
          if (!isFloating || visibleTerminalIds.length <= 1 || event.button !== 1) return;
          if (event.target instanceof Element && event.target.closest(".pane-rename, .pane-close, input, textarea, [contenteditable=true], button")) return;
          event.preventDefault();
        }}
        onAuxClick={(event) => {
          if (!isFloating || visibleTerminalIds.length <= 1 || event.button !== 1) return;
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
        <TerminalAttentionBadge sessionId={terminal.id} />
        {focusedTerminalId === terminal.id && <span className="pane-focus-badge" title="Only this terminal is shown. Press Esc to show all.">Focused</span>}
        {(focusedTerminalId === terminal.id || visibleTerminalIds.length > 1) && <button className="pane-icon-button pane-show-all" type="button" aria-label={focusedTerminalId === terminal.id ? "Show all terminals" : "Focus " + terminal.name} aria-pressed={focusedTerminalId === terminal.id} data-active={focusedTerminalId === terminal.id ? "true" : undefined} title={focusedTerminalId === terminal.id ? "Focus mode on: show all terminals (Esc)" : "Focus mode: show only this terminal"} onClick={() => onToggleFocus(terminal.id)}>{focusedTerminalId === terminal.id ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></svg> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>}</button>}
        <button className="pane-icon-button pane-close" type="button" aria-label={"Close " + terminal.name} title="Close terminal" onClick={() => onClose(terminal.id)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
      </header>}
      <div className="terminal-pane-body">{children}</div>
    </div>
  </div>;
}
