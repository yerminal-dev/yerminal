import { useEffect, useRef, type RefObject } from "react";
import { displayPath } from "../displayPath";
import { PaneRenameInput } from "../TerminalPaneMenu";
import type { SpaceTileKind } from "./spaceModel";
import { layoutCardHeaderText, type SpaceCardState } from "./spaceCardText";

export type SpaceCardHeaderProps = {
  name: string;
  groupName?: string;
  tool?: string;
  path?: string | null;
  kind: SpaceTileKind;
  state: SpaceCardState;
  waitingChild?: boolean;
  allowTool?: boolean;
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

let measureCanvas: HTMLCanvasElement | null = null;

function measureWithFont(text: string, font: string): number {
  try {
    if (!measureCanvas) measureCanvas = document.createElement("canvas");
    const context = measureCanvas.getContext("2d");
    if (!context) return text.length * 7;
    context.font = font;
    return context.measureText(text).width;
  } catch {
    return text.length * 7;
  }
}

function fontOf(element: HTMLElement | null): string {
  if (!element) return "620 12px sans-serif";
  const style = getComputedStyle(element);
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function StatusMark({ kind, state }: { kind: SpaceTileKind; state: SpaceCardState }) {
  const common = { viewBox: "0 0 16 16", focusable: "false" as const, "aria-hidden": true };
  if (state === "waiting") {
    return <svg {...common}>
      <path className="space-card-mark-diamond" d="M8 1.4 14.6 8 8 14.6 1.4 8Z" />
      <circle className="space-card-mark-hole" cx="8" cy="8" r="2.1" />
    </svg>;
  }
  if (state === "running") {
    return <svg {...common}>
      <circle className="space-card-mark-track" cx="8" cy="8" r="6.4" />
      <path className="space-card-mark-arc" d="M8 1.6A6.4 6.4 0 0 1 13.1 10.9" />
      <circle className="space-card-mark-bead" cx="13.1" cy="10.9" r="1.35" />
    </svg>;
  }
  if (state === "reported") {
    return <svg {...common}>
      <circle className="space-card-mark-track" cx="8" cy="8" r="6.4" />
      <path className="space-card-mark-check" d="M4.6 8.1 6.9 10.5 11.5 5.5" />
    </svg>;
  }
  if (state === "exited") {
    return <svg {...common}>
      <rect className="space-card-mark-square" x="3" y="3" width="10" height="10" rx="2" />
      <path className="space-card-mark-dash" d="M5.5 8h5" />
    </svg>;
  }
  if (state === "parent" || kind === "lead") {
    return <svg {...common}>
      <circle className="space-card-mark-ring" cx="8" cy="8" r="6.6" />
      <circle className="space-card-mark-core" cx="8" cy="8" r="2.8" />
    </svg>;
  }
  return <svg {...common}>
    <path className="space-card-mark-prompt" d="M4 4.4 6.9 8 4 11.6M8.4 11.6h3.8" />
  </svg>;
}

export function SpaceCardHeader({
  name,
  groupName,
  tool = "",
  path,
  kind,
  state,
  waitingChild,
  allowTool = true,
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
  const rowRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLSpanElement>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const toolRef = useRef<HTMLSpanElement>(null);
  const toolTextRef = useRef<HTMLSpanElement>(null);
  const actionsRef = useRef<HTMLSpanElement>(null);
  const pathText = path ? displayPath(path) ?? path : "";

  useEffect(() => {
    const row = rowRef.current;
    const nameEl = nameRef.current;
    if (!row || !nameEl) return;
    const sync = () => {
      if (!rowRef.current || !nameRef.current || rowRef.current.clientWidth <= 0) return;
      const nameFont = fontOf(nameRef.current);
      const toolFont = fontOf(toolTextRef.current ?? toolRef.current);
      const markWidth = markRef.current?.offsetWidth ?? 0;
      const actionsWidth = actionsRef.current?.offsetWidth ?? 0;
      const waitChild = row.querySelector<HTMLElement>(".space-card-wait-child");
      const waitChildWidth = waitChild && waitChild.offsetWidth > 0 ? waitChild.offsetWidth + 6 : 0;
      const pathElement = row.querySelector<HTMLElement>(".space-card-path");
      const pathWidth = pathElement && pathElement.offsetWidth > 0 ? pathElement.offsetWidth + 6 : 0;
      const availableWidth = Math.max(0, rowRef.current.clientWidth - markWidth - 20 - waitChildWidth - pathWidth - (actionsWidth > 0 ? actionsWidth + 8 : 0));
      const layout = layoutCardHeaderText({
        name,
        tool,
        groupName,
        availableWidth,
        measureName: (text) => measureWithFont(text, nameFont),
        measureTool: (text) => measureWithFont(text, toolFont),
        allowTool,
        toolGap: 8,
        toolPillPadX: 4.5,
      });
      nameRef.current.textContent = layout.name;
      nameRef.current.title = layout.fullName;
      if (toolRef.current) toolRef.current.hidden = !layout.showTool || !layout.tool;
      if (toolTextRef.current) toolTextRef.current.textContent = layout.tool;
      row.dataset.nameClipped = layout.ellipsized ? "true" : "false";
      row.dataset.toolShown = layout.showTool ? "true" : "false";
      row.dataset.prefixDropped = layout.droppedGroupPrefix ? "true" : "false";
    };
    sync();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(row);
    window.addEventListener("resize", sync);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [name, tool, groupName, allowTool, kind, state, editing]);

  return <div className="space-card-header">
    <div className="space-card-row1" ref={rowRef}>
      <span className="space-card-mark" ref={markRef} data-status={state} data-kind={kind} aria-hidden="true">
        <StatusMark kind={kind} state={state} />
      </span>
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
          ref={nameRef}
          title={name}
          onDoubleClick={(event) => {
            // Below 100% the card flies in and its terminal takes the focus, so typing would end up in the shell.
            if (event.currentTarget.closest<HTMLElement>(".space-card")?.dataset.fullZoom !== "true") return;
            event.stopPropagation();
            onBeginRename?.();
          }}
        >{name}</span>}
      {waitingChild && <span className="space-card-wait-child" title="Waiting child" aria-hidden="true" />}
      {pathText && <span className="space-card-path" title={pathText}>{pathText}</span>}
      <span className="space-card-row-spacer" />
      <span className="space-card-tool" ref={toolRef} hidden={!tool}>
        <span className="space-card-tool-text" ref={toolTextRef}>{tool}</span>
      </span>
      <span className="space-card-actions" ref={actionsRef}>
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
    </div>
  </div>;
}
