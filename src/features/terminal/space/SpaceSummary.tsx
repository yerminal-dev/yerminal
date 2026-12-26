import type { PointerEvent as ReactPointerEvent } from "react";
import { displayPath } from "../displayPath";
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
  waiting?: boolean;
  onBodyPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
};

const FAR_TIER_LINES: Record<number, number> = { 5: 3, 6: 5, 7: 8 };

export function SpaceSummary({ sessionId, terminal, detail, tier, midLines, waiting, onBodyPointerDown, onDragPointerDown, onDragPointerMove, onDragPointerUp, onDragPointerCancel }: Props) {
  const lines = useTerminalLines(sessionId);
  if (detail === "mid") {
    const visible = lines.slice(-Math.max(1, Math.min(midLines, lines.length)));
    return <div className="space-summary space-mid-summary" data-state={terminalStateKind(terminal)} data-waiting={waiting ? "true" : undefined} onPointerDown={onBodyPointerDown}>
      <div className="space-mid-inner">
        <div className="space-mid-head" onPointerDown={onDragPointerDown} onPointerMove={onDragPointerMove} onPointerUp={onDragPointerUp} onPointerCancel={onDragPointerCancel}>
          <span className="space-mid-dot" aria-hidden="true" />
          <span className="space-mid-title">{terminal.name}</span>
          {terminal.workingDirectory && <span className="space-mid-cwd">{displayPath(terminal.workingDirectory)}</span>}
          <span className="space-mid-spacer" />
          <SpaceStateChip terminal={terminal} />
        </div>
        <div className="space-mid-lines">
          <div className="space-mid-track">
            {visible.length > 0
              ? visible.map((line, index) => <div className="space-mid-line" key={index}>{line}</div>)
              : <div className="space-summary-empty">No output yet</div>}
          </div>
        </div>
      </div>
    </div>;
  }
  const lineCount = FAR_TIER_LINES[tier] ?? 0;
  const farLines = lineCount > 0 ? lines.slice(-lineCount) : [];
  const lastLine = lines.length > 0 ? lines[lines.length - 1] : "";
  const showName = tier >= 1;
  const showChipText = tier >= 2;
  return <div className="space-summary space-far-summary" data-tier={tier} data-state={terminalStateKind(terminal)} data-waiting={waiting ? "true" : undefined} onPointerDown={onBodyPointerDown}>
    <div className="space-far-inner">
      <div className="space-far-head" onPointerDown={onDragPointerDown} onPointerMove={onDragPointerMove} onPointerUp={onDragPointerUp} onPointerCancel={onDragPointerCancel}>
        <span className="space-far-dot" aria-hidden="true" />
        {showName && <span className="space-far-name">{terminal.name}</span>}
        <span className="space-chip space-far-chip" data-kind={terminalStateKind(terminal)} title={terminalStateLabel(terminalStateKind(terminal))}>
          {showChipText && <span className="space-chip-text">{terminalStateLabel(terminalStateKind(terminal))}</span>}
          <span className="space-chip-icon" aria-hidden="true" />
        </span>
      </div>
      {lineCount > 0 && <div className="space-far-lines">
        {farLines.length > 0
          ? farLines.map((line, index) => <div className="space-far-line" key={index}>{line}</div>)
          : <div className="space-summary-empty">No output yet</div>}
      </div>}
      {tier === 4 && lastLine && <div className="space-far-last">{lastLine}</div>}
    </div>
  </div>;
}
