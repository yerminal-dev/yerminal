import { useRef, type RefObject } from "react";
import { PaneRenameInput } from "../TerminalPaneMenu";

export type SpaceCardHeaderProps = {
  rowRef: RefObject<HTMLDivElement | null>;
  name: string;
  editing?: boolean;
  nameDraft?: string;
  nameInputRef?: RefObject<HTMLInputElement | null>;
  onBeginRename?: () => void;
  onChangeNameDraft?: (value: string) => void;
  onSaveRename?: () => void;
  onCancelRename?: () => void;
  onFocusClick?: () => void;
  onCloseClick?: () => void;
};

/** Input layer of a card's title row. The scene canvas paints the name; this row only takes clicks and holds the controls. */
export function SpaceCardHeader({
  rowRef,
  name,
  editing = false,
  nameDraft,
  nameInputRef,
  onBeginRename,
  onChangeNameDraft,
  onSaveRename,
  onCancelRename,
  onFocusClick,
  onCloseClick,
}: SpaceCardHeaderProps) {
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  return <div className="space-card-row" ref={rowRef}>
    {editing
      ? <span
        className="space-card-name-editor"
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <PaneRenameInput
          terminalName={name}
          value={nameDraft ?? name}
          inputRef={nameInputRef ?? fallbackInputRef}
          onChange={onChangeNameDraft ?? (() => {})}
          onSave={onSaveRename ?? (() => {})}
          onCancel={onCancelRename ?? (() => {})}
        />
      </span>
      : <span
        className="space-card-name"
        title={name}
        onDoubleClick={(event) => {
          // Below 100% the card flies in and its terminal takes the focus, so typing would end up in the shell.
          if (event.currentTarget.closest<HTMLElement>(".space-card")?.dataset.fullZoom !== "true") return;
          event.stopPropagation();
          onBeginRename?.();
        }}
      >{name}</span>}
    <span className="space-card-actions">
      <button
        className="space-card-action space-card-focus"
        type="button"
        aria-label={`Focus ${name}`}
        title="Focus terminal"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); onFocusClick?.(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
      </button>
      <button
        className="space-card-action space-card-close"
        type="button"
        aria-label={`Close ${name}`}
        title="Close terminal"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); onCloseClick?.(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </span>
  </div>;
}
