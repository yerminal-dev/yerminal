import { memo, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { OrbitFrame, OrbitPoint } from "./orbitTypes";

const HUB_RENAME_WIDTH = 180;
const HUB_RENAME_HEIGHT = 26;
const HUB_RENAME_PAD = 8;

export function computeHubRenameRect(
  hub: OrbitPoint | undefined,
  frame: OrbitFrame | null,
  stage: HTMLElement | null,
): { left: number; top: number; width: number } {
  const scale = frame?.scale ?? 1;
  const scroll = stage?.querySelector<HTMLElement>(".orbit-stage-scroll");
  const visLeft = scroll?.scrollLeft ?? 0;
  const visTop = scroll?.scrollTop ?? 0;
  const visW = scroll?.clientWidth || stage?.clientWidth || frame?.content.width || 960;
  const visH = scroll?.clientHeight || stage?.clientHeight || frame?.content.height || 790;
  const width = Math.min(HUB_RENAME_WIDTH, Math.max(160, visW - HUB_RENAME_PAD * 2));
  const cx = hub ? hub.x : visLeft + visW / 2;
  const cy = hub ? hub.y + 26 * scale : visTop + visH / 2;
  const left = Math.min(Math.max(cx - width / 2, visLeft + HUB_RENAME_PAD), Math.max(visLeft + HUB_RENAME_PAD, visLeft + visW - width - HUB_RENAME_PAD));
  const top = Math.min(Math.max(cy - HUB_RENAME_HEIGHT / 2, visTop + HUB_RENAME_PAD), Math.max(visTop + HUB_RENAME_PAD, visTop + visH - HUB_RENAME_HEIGHT - HUB_RENAME_PAD));
  return { left, top, width };
}

type LabelProps = {
  id: string;
  name: string;
  count: number;
  label: string;
  renamable: boolean;
  editing: boolean;
  onStartRename: (id: string, name: string) => void;
};

export const OrbitHubLabel = memo(function OrbitHubLabel({ id, name, count, label, renamable, editing, onStartRename }: LabelProps) {
  const content = <>
    <span className="orbit-hub-dot" aria-hidden="true" />
    <span className="orbit-hub-name">
      <span className="orbit-hub-name-text">{name}</span>
      <span className="orbit-hub-count">{` (${count})`}</span>
    </span>
  </>;
  if (!renamable) {
    return <div className="orbit-hub-label" title={label}>
      {content}
    </div>;
  }
  const stopPointer = (event: ReactPointerEvent<HTMLButtonElement>) => event.stopPropagation();
  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onStartRename(id, name);
  };
  return <button
    type="button"
    className={"orbit-hub-label is-renamable" + (editing ? " is-editing" : "")}
    aria-label={`Rename terminal group ${name}`}
    title="Click to rename"
    onPointerDown={stopPointer}
    onClick={handleClick}
    onDoubleClick={(event) => event.stopPropagation()}
  >
    {content}
  </button>;
});

type OverlayProps = {
  groupId: string;
  initialName: string;
  left: number;
  top: number;
  width: number;
  onSave: (groupId: string, name: string, returnFocus: boolean) => void;
  onCancel: (groupId: string, returnFocus: boolean) => void;
};

export function OrbitHubRenameOverlay({ groupId, initialName, left, top, width, onSave, onCancel }: OverlayProps) {
  const [draft, setDraft] = useState(initialName);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const closedRef = useRef(false);
  const onSaveRef = useRef(onSave);
  const onCancelRef = useRef(onCancel);
  onSaveRef.current = onSave;
  onCancelRef.current = onCancel;

  const commit = (returnFocus: boolean) => {
    if (closedRef.current) return;
    closedRef.current = true;
    const trimmed = draftRef.current.trim();
    if (!trimmed || trimmed === initialName.trim()) onCancelRef.current(groupId, returnFocus);
    else onSaveRef.current(groupId, trimmed, returnFocus);
  };

  const cancel = (returnFocus: boolean) => {
    if (closedRef.current) return;
    closedRef.current = true;
    onCancelRef.current(groupId, returnFocus);
  };

  useEffect(() => {
    closedRef.current = false;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        commit(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancel(true);
      }
    };
    const stop = (event: Event) => event.stopPropagation();
    const onDocumentPointerDown = (event: PointerEvent) => {
      const overlay = overlayRef.current;
      if (overlay && event.target instanceof Node && overlay.contains(event.target)) return;
      commit(false);
    };
    input.addEventListener("keydown", onKeyDown);
    input.addEventListener("keyup", stop);
    input.addEventListener("keypress", stop);
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    return () => {
      closedRef.current = true;
      input.removeEventListener("keydown", onKeyDown);
      input.removeEventListener("keyup", stop);
      input.removeEventListener("keypress", stop);
      document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    };
  }, []);

  return <div
    ref={overlayRef}
    className="orbit-hub-rename-overlay"
    style={{ left: `${left}px`, top: `${top}px`, width: `${width}px` }}
    onPointerDown={(event) => event.stopPropagation()}
    onMouseDown={(event) => event.stopPropagation()}
    onClick={(event) => event.stopPropagation()}
    onDoubleClick={(event) => event.stopPropagation()}
  >
    <input
      ref={inputRef}
      type="text"
      className="orbit-hub-rename-input"
      aria-label={`New name for terminal group ${initialName}`}
      autoComplete="off"
      maxLength={60}
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => commit(false)}
    />
  </div>;
}
