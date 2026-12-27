import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import type { TerminalSession } from "../terminalTypes";
import type { SpaceFrameSnapshot, SpaceFrameSource } from "./spaceFrame";
import type { SpaceTileKind } from "./spaceModel";
import type { SpaceSize } from "./spaceTypes";
import { cardAriaLabel, spaceCardState } from "./spaceCardText";
import { createCardBoxPacer, placeSpaceCard } from "./spaceCardBox";
import { SpaceCardHeader } from "./SpaceCardHeader";
import { RESIZE_DIRECTIONS, type SpaceResizeDirection } from "./spaceInteraction";

export type SpaceCardCallbacks = {
  onActivate?: (id: string) => void;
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
  const rowRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const cardKind: SpaceTileKind = kind ?? (terminal.parentId ? "agent" : "shell");
  const baseState = spaceCardState(terminal, cardKind);
  const state = attention && baseState !== "exited" ? "waiting" : baseState;
  const terminalHeight = Math.max(0, windowSize.height - HEADER_SLOT_HEIGHT);

  useEffect(() => {
    const root = rootRef.current;
    const row = rowRef.current;
    const terminalBox = terminalRef.current;
    if (!root || !row || !terminalBox) return;
    const elements = { root, row, terminal: terminalBox };
    const options = {
      kind: cardKind, windowSize: { width: windowSize.width, height: windowSize.height }, tileSize, selected, waiting: state === "waiting", editing,
    };
    const due = createCardBoxPacer(Math.floor(Math.random() * 8));
    const place = (snapshot: SpaceFrameSnapshot) => {
      if (!due(snapshot, editing || root.dataset.live === "true" || snapshot.live.has(id))) return;
      placeSpaceCard(elements, id, snapshot, options);
    };
    placeSpaceCard(elements, id, frame.get(), options);
    return frame.subscribe(place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, id, cardKind, state, selected, editing, windowSize.width, windowSize.height, tileSize?.width, tileSize?.height]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button, .space-card-resize, input, textarea, [contenteditable=true]")) return;
    if (interactive && target?.closest(".space-card-terminal")) return;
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
    style={{ width: windowSize.width, height: windowSize.height }}
    data-card-id={id}
    data-kind={cardKind}
    data-status={state}
    data-selected={selected ? "true" : undefined}
    data-attention={attention ? "true" : undefined}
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
    <div ref={terminalRef} className="space-card-terminal" style={{ width: windowSize.width, height: terminalHeight }}>
      {children}
    </div>
    <SpaceCardHeader
      rowRef={rowRef}
      name={terminal.name}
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
