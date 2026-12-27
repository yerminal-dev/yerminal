import { useEffect, useMemo, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import type { TerminalSession } from "../terminalTypes";
import type { SpaceFrameSource } from "./spaceFrame";
import type { SpaceTileKind } from "./spaceModel";
import type { SpaceSize } from "./spaceTypes";
import { cardAriaLabel, cardOutputPreview, spaceCardState } from "./spaceCardText";
import { paintSpaceCard, type SpaceCardRefs } from "./spaceCardPainter";
import { SpaceCardHeader } from "./SpaceCardHeader";
import { useTerminalLines } from "./spacePreviewStore";
import { RESIZE_DIRECTIONS, type SpaceResizeDirection } from "./spaceInteraction";

export type SpaceCardCallbacks = {
  onActivate?: (id: string) => void;
  onSelect?: (id: string) => void;
  onFocus?: (id: string) => void;
  onClose?: (id: string) => void;
  onStartDrag?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onMoveDrag?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onEndDrag?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onCancelDrag?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onStartResize?: (id: string, direction: SpaceResizeDirection, event: ReactPointerEvent<HTMLElement>) => void;
  onMoveResize?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onEndResize?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onCancelResize?: (id: string, event: ReactPointerEvent<HTMLElement>) => void;
  onNudgeResize?: (id: string, direction: SpaceResizeDirection, key: string) => boolean;
  onOpenMenu?: (id: string, event: ReactMouseEvent<HTMLElement>) => void;
  onHoverChange?: (id: string, hovered: boolean) => void;
};

export type SpaceCardFrameProps = {
  id: string;
  frame: SpaceFrameSource;
  terminal: TerminalSession;
  selected?: boolean;
  attention?: boolean;
  callbacks?: SpaceCardCallbacks;
  children?: ReactNode;
  kind?: SpaceTileKind;
  groupName?: string;
  tool?: string;
  waitingChild?: boolean;
  windowSize?: SpaceSize;
  interactive?: boolean;
  filtered?: boolean;
  tileSize?: SpaceSize;
  editing?: boolean;
  nameDraft?: string;
  nameInputRef?: RefObject<HTMLInputElement | null>;
  onBeginRename?: () => void;
  onChangeNameDraft?: (value: string) => void;
  onSaveRename?: () => void;
  onCancelRename?: () => void;
};

const DEFAULT_WINDOW_SIZE: SpaceSize = { width: 960, height: 540 };
const HEADER_SLOT_HEIGHT = 40;

export function SpaceCardFrame({
  id,
  frame,
  terminal,
  selected = false,
  attention = false,
  callbacks = {},
  children,
  kind,
  groupName,
  tool,
  waitingChild = false,
  windowSize = DEFAULT_WINDOW_SIZE,
  interactive = false,
  filtered = false,
  tileSize,
  editing = false,
  nameDraft,
  nameInputRef,
  onBeginRename,
  onChangeNameDraft,
  onSaveRename,
  onCancelRename,
}: SpaceCardFrameProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cardKind: SpaceTileKind = kind ?? (terminal.parentId ? "agent" : "shell");
  const baseState = spaceCardState(terminal, cardKind);
  const state = attention && baseState !== "exited" ? "waiting" : baseState;
  const toolLabel = tool ?? terminal.profileId ?? terminal.shellLabel ?? terminal.shell;
  const lines = useTerminalLines(id);
  const output = useMemo(() => cardOutputPreview(lines), [lines]);
  const terminalHeight = Math.max(0, windowSize.height - HEADER_SLOT_HEIGHT);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const refs: SpaceCardRefs = { root };
    const paint = () => {
      paintSpaceCard(refs, id, frame.get(), { kind: cardKind, state, selected, waitingChild, tileSize });
    };
    paint();
    return frame.subscribe(paint);
  }, [frame, id, cardKind, state, selected, waitingChild, tileSize?.width, tileSize?.height]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button, .space-card-resize, input, textarea, [contenteditable=true]")) return;
    if (interactive && target?.closest(".space-card-terminal")) return;
    callbacks.onSelect?.(id);
    callbacks.onStartDrag?.(id, event);
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => callbacks.onMoveDrag?.(id, event);
  const handlePointerUp = (event: ReactPointerEvent<HTMLElement>) => callbacks.onEndDrag?.(id, event);
  const handlePointerCancel = (event: ReactPointerEvent<HTMLElement>) => callbacks.onCancelDrag?.(id, event);
  const handleDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button, .space-card-resize, input, textarea")) return;
    if (interactive && target?.closest(".space-card-terminal")) return;
    callbacks.onActivate?.(id);
  };
  return <div
    ref={rootRef}
    className="space-card"
    data-card-id={id}
    data-kind={cardKind}
    data-status={state}
    data-selected={selected ? "true" : undefined}
    data-attention={attention ? "true" : undefined}
    data-waiting-child={waitingChild ? "true" : undefined}
    data-filtered={filtered ? "true" : undefined}
    data-interactive={interactive ? "true" : undefined}
    role="button"
    tabIndex={interactive ? -1 : 0}
    aria-label={cardAriaLabel(terminal.name, state)}
    title={terminal.name}
    onPointerDown={handlePointerDown}
    onPointerMove={handlePointerMove}
    onPointerUp={handlePointerUp}
    onPointerCancel={handlePointerCancel}
    onDoubleClick={handleDoubleClick}
    onPointerEnter={() => callbacks.onHoverChange?.(id, true)}
    onPointerLeave={() => callbacks.onHoverChange?.(id, false)}
    onContextMenu={(event) => {
      event.preventDefault();
      callbacks.onOpenMenu?.(id, event);
    }}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        callbacks.onActivate?.(id);
      }
    }}
  >
    <div className="space-card-body-bg" aria-hidden="true" />
    <div className="space-card-header-rule" aria-hidden="true" />
    <div className="space-card-terminal" style={{ width: windowSize.width, height: terminalHeight }}>
      {children}
    </div>
    <div className="space-card-chrome">
      <SpaceCardHeader
        name={terminal.name}
        groupName={groupName}
        tool={toolLabel}
        path={terminal.workingDirectory}
        kind={cardKind}
        state={state}
        waitingChild={waitingChild}
        editing={editing}
        nameDraft={nameDraft}
        nameInputRef={nameInputRef}
        onBeginRename={onBeginRename}
        onChangeNameDraft={onChangeNameDraft}
        onSaveRename={onSaveRename}
        onCancelRename={onCancelRename}
        onFocusClick={() => callbacks.onFocus?.(id)}
        onCloseClick={() => callbacks.onClose?.(id)}
      />
      <div className="space-card-separator" aria-hidden="true" />
      <div className="space-card-output">
        <span className="space-card-output-text">{output}</span>
      </div>
    </div>
    <div className="space-card-border" aria-hidden="true" />
    {RESIZE_DIRECTIONS.map((direction) => <div
      key={direction}
      className={`space-card-resize ${direction.includes("-") ? "corner" : "edge"} ${direction}`}
      role="separator"
      tabIndex={-1}
      aria-orientation={direction === "left" || direction === "right" ? "vertical" : direction === "top" || direction === "bottom" ? "horizontal" : undefined}
      aria-label={`Resize ${terminal.name} ${direction}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        callbacks.onStartResize?.(id, direction, event);
      }}
      onPointerMove={(event) => callbacks.onMoveResize?.(id, event)}
      onPointerUp={(event) => callbacks.onEndResize?.(id, event)}
      onPointerCancel={(event) => callbacks.onCancelResize?.(id, event)}
      onKeyDown={(event) => {
        if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
        if (callbacks.onNudgeResize?.(id, direction, event.key)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    />)}
  </div>;
}
