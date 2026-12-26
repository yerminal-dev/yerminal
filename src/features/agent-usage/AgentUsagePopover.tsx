import { useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  resetClockLabel,
  resetsInLabel,
  unavailableNote,
  windowLabel,
  type AgentUsage,
  type LimitWindow,
  type ModelUsage,
} from "./agentUsageFormat";
import { claudeLimitsNote, useClaudeStatusLineReport } from "./claudeStatusLine";
import { agyLimitsNote, useAgyStatusLineReport } from "./agyStatusLine";
import { isRefreshableAgent, refreshAgentLimits, useAgentRefreshState } from "./refreshAgentLimits";
import type { UsageState } from "./useAgentUsagePoll";
import "./agent-usage-popover.css";

const FIVE_HOUR_MINUTES = 300;
const WEEK_MINUTES = 10080;

/**
 * Title bar popover: the Stitch layout. Agent tabs, a 5-hour and a weekly limit card, the model row, active sessions and
 * the hourly chart. Sections without backend data show an empty state; nothing is invented.
 */
export function AgentUsagePopover({
  usage,
  busiestId,
  enabled = true,
}: {
  usage: UsageState;
  busiestId: string | null;
  enabled?: boolean;
}) {
  const { snapshot, error } = usage;
  const agents = snapshot?.status === "ok" ? snapshot.agents.filter((agent) => agent.supported || agent.id === "agy") : [];
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = agents.find((agent) => agent.id === (chosen ?? busiestId)) ?? agents[0] ?? null;
  const selectedId = selected?.id ?? "";
  const refresh = useAgentRefreshState(selectedId);
  const refreshId = selected !== null && isRefreshableAgent(selected.id) ? selected.id : null;

  if (!isTauri()) return <div className="usage-pop"><p className="usage-pop-note">Usage is available in the desktop app.</p></div>;
  if (error) return <div className="usage-pop"><p className="usage-pop-error" role="alert">Usage unavailable: {error}</p></div>;
  if (!snapshot) return <div className="usage-pop"><p className="usage-pop-note">Loading usage…</p></div>;
  if (snapshot.status === "disabled") return <div className="usage-pop"><p className="usage-pop-note">Agent usage is off. Turn it on in Settings &gt; Terminal.</p></div>;

  const minutesAgo = Math.max(0, Math.floor((Date.now() - snapshot.generatedAtMs) / 60_000));
  const ago = minutesAgo < 1 ? "just now" : `${minutesAgo} min ago`;

  return <div className="usage-pop">
    <header className="usage-pop-head">
      <div className="usage-pop-heading">
        <h2 className="usage-pop-title">Agent usage</h2>
        <p className="usage-pop-sub">Read from local CLI data · updated {ago}</p>
      </div>
      {refreshId && selected && <>
        <button
          type="button"
          className={`usage-pop-refresh${refresh.loading ? " is-loading" : ""}`}
          aria-disabled={refresh.loading}
          aria-busy={refresh.loading}
          aria-label={`Refresh ${selected.name} limits`}
          title={`Load current ${selected.name} limits from CLI`}
          onClick={() => { if (!refresh.loading) void refreshAgentLimits(refreshId, enabled); }}
        >
          <svg className="usage-pop-refresh-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65M13.5 2.5v2.75H10.75" />
          </svg>
          <span>{refresh.loading ? "Refreshing…" : "Refresh"}</span>
        </button>
        <span className="usage-sr-only" role="status" aria-live="polite">
          {refresh.loading ? `Refreshing ${selected.name} limits…` : ""}
        </span>
      </>}
    </header>

    {agents.length > 0 && <div className="usage-pop-seg" role="group" aria-label="Agent">
      {agents.map((agent) => <button key={agent.id} type="button" className="usage-pop-seg-btn" aria-pressed={agent.id === selected?.id} onClick={() => setChosen(agent.id)}>{agent.name}</button>)}
    </div>}

    {selected && <AgentBody agent={selected} refreshError={refresh.error} />}

    <section className="usage-pop-section" aria-label="Active sessions">
      <h3 className="usage-pop-section-title">Active sessions</h3>
      <p className="usage-pop-empty">No session data yet</p>
    </section>

    <div className="usage-pop-chart" role="img" aria-label="Hourly usage">
      <p className="usage-pop-empty">No hourly history yet</p>
    </div>
  </div>;
}

function AgentBody({ agent, refreshError }: { agent: AgentUsage; refreshError: string | null }) {
  const note = unavailableNote(agent, claudeLimitsNote(useClaudeStatusLineReport()), agyLimitsNote(useAgyStatusLineReport()));
  if (!agent.available) {
    return <div className="usage-pop-body" role="region" aria-label={`${agent.name} usage`}>
      {refreshError && <p className="usage-pop-error" role="alert">{refreshError}</p>}
      <p className="usage-pop-empty">{note}</p>
    </div>;
  }
  const windows = agent.limits ? [agent.limits.primary, agent.limits.secondary].filter((w): w is LimitWindow => w !== null) : [];
  const primary = windows.find((window) => window.windowMinutes === FIVE_HOUR_MINUTES)
    ?? windows.find((window) => window.windowMinutes !== WEEK_MINUTES)
    ?? null;
  const secondary = windows.find((window) => window.windowMinutes === WEEK_MINUTES)
    ?? windows.find((window) => window !== primary)
    ?? null;
  const primaryTitle = primary && primary.windowMinutes !== FIVE_HOUR_MINUTES ? `${windowLabel(primary.windowMinutes)} window` : "5-hour window";
  const secondaryTitle = secondary && secondary.windowMinutes !== WEEK_MINUTES ? `${windowLabel(secondary.windowMinutes)} window` : "Weekly";
  const topModel = agent.models.reduce<ModelUsage | null>((best, model) => (!best || model.total > best.total ? model : best), null)?.model ?? null;

  return <div className="usage-pop-body" role="region" aria-label={`${agent.name} usage`}>
    {refreshError && <p className="usage-pop-error" role="alert">{refreshError}</p>}
    {agent.limitsSupported && !agent.limits && <p className="usage-pop-empty">{note}</p>}
    <LimitCard title={primaryTitle} window={primary} limitsSupported={agent.limitsSupported} />
    <LimitCard title={secondaryTitle} window={secondary} limitsSupported={agent.limitsSupported} />
    <div className="usage-pop-card usage-pop-model">
      <span className="usage-pop-card-title">Model</span>
      <span className="usage-pop-model-name">{topModel ?? "No data"}</span>
    </div>
  </div>;
}

function LimitCard({ title, window, limitsSupported }: { title: string; window: LimitWindow | null; limitsSupported: boolean }) {
  const label = <span className="usage-pop-card-title">{title}</span>;
  if (!limitsSupported) return <div className="usage-pop-card">{label}<p className="usage-pop-empty">Not readable locally for this tool</p></div>;
  if (!window) return <div className="usage-pop-card">{label}<p className="usage-pop-empty">Not available</p></div>;
  if (window.ended || window.remainingPercent === null) {
    return <div className="usage-pop-card">{label}<p className="usage-pop-empty">Window ended · waiting for next run</p></div>;
  }
  const used = Math.round(100 - Math.min(100, Math.max(0, window.remainingPercent)));
  const now = Date.now();
  const reset = window.resetsAtMs === null
    ? null
    : window.windowMinutes < 1440
      ? `Resets in ${resetsInLabel(window.resetsAtMs, now)} · ${resetClockLabel(window.resetsAtMs, window.windowMinutes)}`
      : `Resets ${resetClockLabel(window.resetsAtMs, window.windowMinutes)}`;
  return <div className="usage-pop-card">
    <div className="usage-pop-card-head">
      {label}
      <span className="usage-pop-card-value">{used}%</span>
    </div>
    <div className="usage-pop-bar" aria-hidden="true"><span style={{ width: `${used}%` }} /></div>
    {reset && <p className="usage-pop-reset">{reset}</p>}
  </div>;
}
