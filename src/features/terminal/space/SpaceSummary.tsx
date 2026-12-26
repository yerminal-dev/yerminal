import type { PointerEvent as ReactPointerEvent } from "react";
import type { TerminalSession } from "../terminalTypes";
import { agentStateFor } from "./spaceLinks";
import { useTerminalLines } from "./spacePreviewStore";

type StateKind = "running" | "waiting" | "reported" | "exited" | "shell" | "parent";

export function terminalStateKind(terminal: TerminalSession): StateKind {
  const state = agentStateFor(terminal);
  if (state) return state;
  if (terminal.parentId) return "running";
  return "shell";
}

export function terminalStateLabel(kind: StateKind): string {
  return kind === "shell" ? "shell" : kind;
}

export function SpaceStateChip({ terminal }: { terminal: TerminalSession }) {
  const kind = terminalStateKind(terminal);
  return <span className="space-chip" data-kind={kind} title={terminalStateLabel(kind)}>
    <span className="space-chip-text">{terminalStateLabel(kind)}</span>
    <span className="space-chip-icon" aria-hidden="true" />
  </span>;
}

type Props = {
  sessionId: string;
  terminal: TerminalSession;
  detail: "mid" | "far";
  tier: number;
  midLines: number;
  onDragPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
};

export function SpaceSummary({ sessionId, terminal, detail, tier, midLines, onDragPointerDown, onDragPointerMove, onDragPointerUp, onDragPointerCancel }: Props) {
  const lines = useTerminalLines(sessionId);
  if (detail === "mid") {
    const visible = lines.slice(-Math.max(1, Math.min(midLines, lines.length)));
    return <div className="space-summary space-mid-summary" data-state={terminalStateKind(terminal)}>
      <div className="space-mid-lines">
        {visible.length > 0
          ? visible.map((line, index) => <div className="space-mid-line" key={index}>{line}</div>)
          : <div className="space-summary-empty">No output yet</div>}
      </div>
    </div>;
  }
  const lineCount = tier === 7 ? 8 : tier === 6 ? 5 : tier === 5 ? 3 : 0;
  const farLines = lineCount > 0 ? lines.slice(-lineCount) : [];
  const lastLine = lines.length > 0 ? lines[lines.length - 1] : "";
  return <div className="space-summary space-far-summary" data-tier={tier} data-state={terminalStateKind(terminal)}>
    <div className="space-far-head" onPointerDown={onDragPointerDown} onPointerMove={onDragPointerMove} onPointerUp={onDragPointerUp} onPointerCancel={onDragPointerCancel}>
      <span className="space-far-dot" aria-hidden="true" />
      <span className="space-far-name">{terminal.name}</span>
      <SpaceStateChip terminal={terminal} />
    </div>
    {lineCount > 0 && <div className="space-far-lines">
      {farLines.length > 0
        ? farLines.map((line, index) => <div className="space-far-line" key={index}>{line}</div>)
        : <div className="space-summary-empty">No output yet</div>}
    </div>}
    {tier === 4 && lastLine && <div className="space-far-last">{lastLine}</div>}
  </div>;
}
