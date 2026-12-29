import { useCallback, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { OrbitCardData, OrbitChoice } from "./orbitTypes";
import { ArrowUpwardIcon, CloseFullscreenIcon, NorthEastIcon, PencilIcon, SubdirectoryArrowRightIcon } from "./orbitIcons";
import { PaneRenameInput } from "../TerminalPaneMenu";

export type OrbitRename = {
  id: string;
  draft: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange(value: string): void;
  onSave(): void;
  onCancel(): void;
};

type Props = {
  card: OrbitCardData;
  cards: readonly OrbitCardData[];
  stageHeight: number;
  terminalSlot: ReactNode;
  rename?: OrbitRename;
  onBeginRename?(id: string): void;
  onJump(id: string): void;
  onMinimize(id: string): void;
  onClose(): void;
  onChoice(id: string, choice: OrbitChoice): void;
};

const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable='true'], [tabindex]:not([tabindex='-1'])";

export function OrbitTerminalDialog({ card, cards, stageHeight, terminalSlot, rename, onBeginRename, onJump, onMinimize, onClose, onChoice }: Props) {
  const dialogRef = useRef<HTMLElement>(null);
  const backdropGuardRef = useRef<(() => void) | null>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const renameRef = useRef(rename);
  const cardIdRef = useRef(card.id);
  onCloseRef.current = onClose;
  renameRef.current = rename;
  cardIdRef.current = card.id;
  const renameId = rename?.id ?? null;
  const basis = stageHeight > 0 ? stageHeight : (typeof window !== "undefined" ? window.innerHeight * 0.78 : 640);
  const minHeight = Math.max(200, Math.ceil(basis * 0.6));
  const maxHeight = Math.max(minHeight, Math.floor(basis * 0.92));
  const terminalHeight = Math.max(minHeight, Math.min(maxHeight, Math.ceil(basis * 0.68)));

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let keyboardRestore = false;
    try { keyboardRestore = Boolean(previous?.matches(":focus-visible")); } catch { keyboardRestore = false; }
    const focusInitial = () => {
      const slot = terminalRef.current;
      const target = renameRef.current?.inputRef.current
        ?? slot?.querySelector<HTMLElement>("textarea, input, select, button, a[href], [contenteditable='true'], [tabindex]:not([tabindex='-1'])")
        ?? dialogRef.current;
      target?.focus({ preventScroll: true });
    };
    const raf = requestAnimationFrame(focusInitial);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const active = document.activeElement;
        const insideTerminal = active instanceof Node && Boolean(terminalRef.current?.contains(active));
        const insideRename = active instanceof HTMLElement && active.classList.contains("pane-rename");
        if (!insideTerminal && !insideRename) {
          event.preventDefault();
          event.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const active = document.activeElement;
      if (active instanceof Node && terminalRef.current?.contains(active)) return;
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => element.tabIndex !== -1 && !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");
      if (focusables.length === 0) {
        event.preventDefault();
        root.focus({ preventScroll: true });
        return;
      }
      const index = active instanceof HTMLElement ? focusables.indexOf(active) : -1;
      if (event.shiftKey) {
        if (index <= 0) {
          event.preventDefault();
          focusables[focusables.length - 1].focus();
        }
      } else if (index === -1 || index === focusables.length - 1) {
        event.preventDefault();
        focusables[0].focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKeyDown, true);
      const restoreFallback = () => {
        const chip = Array.from(document.querySelectorAll<HTMLElement>("[data-orbit-dock-chip]")).find((element) => element.dataset.orbitDockChip === cardIdRef.current);
        (chip ?? document.querySelector<HTMLElement>(".orbit-stage"))?.focus({ preventScroll: true });
      };
      if (previous?.isConnected) {
        previous.setAttribute("data-orbit-focus-restore", keyboardRestore ? "keyboard" : "pointer");
        previous.focus({ preventScroll: true });
        previous.removeAttribute("data-orbit-focus-restore");
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (!active || active === document.body) restoreFallback();
        });
      } else restoreFallback();
    };
  }, []);

  useEffect(() => {
    const root = dialogRef.current;
    if (!root) return;
    const raf = requestAnimationFrame(() => {
      if (document.activeElement instanceof Node && root.contains(document.activeElement)) return;
      const slot = terminalRef.current;
      const target = renameRef.current?.inputRef.current
        ?? slot?.querySelector<HTMLElement>("textarea, input, select, button, a[href], [contenteditable='true'], [tabindex]:not([tabindex='-1'])")
        ?? root;
      target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [card.id]);

  useEffect(() => {
    if (!renameId) return;
    const input = renameRef.current?.inputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.select();
    }
    return () => {
      const root = dialogRef.current;
      if (!root?.isConnected) return;
      const slot = terminalRef.current;
      const target = slot?.querySelector<HTMLElement>("textarea, input, select, button, a[href], [contenteditable='true'], [tabindex]:not([tabindex='-1'])") ?? root;
      target.focus({ preventScroll: true });
    };
  }, [renameId]);

  // Page zoom never triggers over the dialog: the backdrop is portalled, so the guard follows the node itself.
  const guardBackdrop = useCallback((backdrop: HTMLDivElement | null) => {
    backdropGuardRef.current?.();
    backdropGuardRef.current = null;
    if (!backdrop) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };
    backdrop.addEventListener("wheel", onWheel, { passive: false, capture: true });
    backdropGuardRef.current = () => backdrop.removeEventListener("wheel", onWheel, { capture: true });
  }, []);
  useEffect(() => () => { backdropGuardRef.current?.(); backdropGuardRef.current = null; }, []);

  const parentCard = card.parentId ? cards.find((item) => item.id === card.parentId) : undefined;
  const parentName = card.parentName ?? parentCard?.name;
  const links: { id: string; name: string; kind: "parent" | "child" }[] = [];
  if (card.parentId && parentName) links.push({ id: card.parentId, name: parentName, kind: "parent" });
  for (const child of cards) if (child.parentId === card.id) links.push({ id: child.id, name: child.name, kind: "child" });

  const dialog = <div ref={guardBackdrop} className="orbit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <article ref={dialogRef} className="orbit-dialog" role="dialog" aria-modal="true" aria-label={card.name} tabIndex={-1}>
      <header className="orbit-dialog-header">
        <div className="orbit-dialog-heading">
          <span className="orbit-dot orbit-dot-lg" data-status={card.status} aria-hidden="true" />
          <div className="orbit-dialog-heading-text">
            <div className="orbit-dialog-title-row">
              {rename
                ? <PaneRenameInput terminalName={card.name} value={rename.draft} inputRef={rename.inputRef} onChange={rename.onChange} onSave={rename.onSave} onCancel={rename.onCancel} />
                : onBeginRename
                  ? <h2 id="orbit-dialog-title" className="orbit-dialog-title">
                    <button
                      type="button"
                      className="orbit-dialog-title-btn"
                      aria-label={`Rename ${card.name}`}
                      title={`Rename ${card.name}`}
                      onClick={(event) => { event.stopPropagation(); onBeginRename(card.id); }}
                    >
                      <span className="orbit-dialog-title-text">{card.name}</span>
                      <PencilIcon className="orbit-dialog-rename-icon" />
                    </button>
                  </h2>
                  : <h2 id="orbit-dialog-title" className="orbit-dialog-title">{card.name}</h2>}
              {card.role && <span className="orbit-dialog-role">{card.role}</span>}
            </div>
            {card.task && <p className="orbit-dialog-task">{card.task}</p>}
          </div>
        </div>
        <div className="orbit-dialog-actions">
          {card.time && <span className="orbit-dialog-time">{card.time}</span>}
          <button type="button" className="orbit-dialog-minimize" title="Minimise" onClick={() => onMinimize(card.id)}>
            <NorthEastIcon /><span>Minimise</span>
          </button>
          <button type="button" className="orbit-dialog-back" title="Back to orbit" onClick={onClose}>
            <CloseFullscreenIcon /><span>Back to orbit</span>
          </button>
        </div>
      </header>
      {links.length > 0 && <div className="orbit-dialog-links">
        {links.map((link) => <button key={`${link.kind}-${link.id}`} type="button" className={`orbit-dialog-chip${link.kind === "parent" ? " is-parent" : ""}`} onClick={() => onJump(link.id)}>
          {link.kind === "parent" ? <ArrowUpwardIcon /> : <SubdirectoryArrowRightIcon />}
          <span>{`${link.kind === "parent" ? "Linked" : "Sub"}: ${link.name}`}</span>
        </button>)}
      </div>}
      <div ref={terminalRef} className="orbit-dialog-terminal" style={{ height: terminalHeight, minHeight }}>
        {terminalSlot}
      </div>
      {card.status === "waiting" && card.choices.length >= 2 && card.choices.length <= 4 && <footer className="orbit-dialog-choices">
        {card.choices.map((choice, index) => <button key={`${choice.input}-${index}`} type="button" className="orbit-choice" onClick={() => onChoice(card.id, choice)}>{`${choice.input}. ${choice.label}`}</button>)}
      </footer>}
    </article>
  </div>;
  const portalHost = document.querySelector<HTMLElement>(".app-shell") ?? document.body;
  return createPortal(dialog, portalHost);
}
