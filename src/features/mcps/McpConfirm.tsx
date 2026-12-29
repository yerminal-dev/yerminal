import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { McpAction, McpPlan, McpToolId } from "./mcpsApi";

type Props = { server: string; tool: McpToolId; toolLabel: string; action: McpAction; plan: McpPlan; busy: boolean; host: HTMLElement; onCancel: () => void; onConfirm: () => void };

/** What is about to happen, before it happens. Cancel is focused first and Escape cancels. */
export function McpConfirm({ server, tool, toolLabel, action, plan, busy, host, onCancel, onConfirm }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ busy, onCancel });
  latest.current = { busy, onCancel };
  const verb = action === "connect" ? "Connect" : "Remove";

  useEffect(() => {
    const behind = host.querySelector<HTMLElement>(".settings-dialog");
    behind?.setAttribute("inert", "");
    cancelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!latest.current.busy) latest.current.onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); behind?.removeAttribute("inert"); };
  }, [host]);

  // Disabled buttons lose focus, so the box itself holds it while the command runs.
  useEffect(() => { if (busy) boxRef.current?.focus(); }, [busy]);

  const trap = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
  };

  return createPortal(
    <div className="mcps-backdrop">
      <div ref={boxRef} tabIndex={-1} className="mcps-confirm" role="alertdialog" aria-modal="true" aria-labelledby="mcps-confirm-title" aria-describedby="mcps-confirm-note" aria-busy={busy} onKeyDown={trap}>
        <h2 id="mcps-confirm-title">{verb} {server} {action === "connect" ? "to" : "from"} {toolLabel}?</h2>
        <p id="mcps-confirm-note">Nothing changes until you press {verb}.</p>
        <span className="mcps-label">{plan.command ? "Command Yerminal runs" : "Change Yerminal makes"}</span>
        <div className="mcps-code">{plan.command ?? plan.change}</div>
        {!plan.command && <p>{toolLabel} has no remove command, so Yerminal deletes this one entry itself.</p>}
        <span className="mcps-label">File it changes</span>
        <div className="mcps-code">{plan.file}</div>
        {tool === "claude" && <p>This file also holds account details. Only the server entry changes.</p>}
        <div className="mcps-confirm-actions">
          <button ref={cancelRef} type="button" className="mcps-button" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="mcps-button is-primary" disabled={busy} onClick={onConfirm}>{busy ? "Working…" : verb}</button>
        </div>
      </div>
    </div>,
    host,
  );
}
