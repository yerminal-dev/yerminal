import { isTauri } from "@tauri-apps/api/core";
import {
  formatBreakdown,
  formatPercentLeft,
  formatTokens,
  limitResetLabel,
  unavailableNote,
  windowLabel,
  type AgentUsage,
  type LimitSnapshot,
  type LimitWindow,
} from "./agentUsageFormat";
import { claudeLimitsNote, useClaudeStatusLineReport } from "./claudeStatusLine";
import { agyLimitsNote, useAgyStatusLineReport } from "./agyStatusLine";
import { isRefreshableAgent, refreshAgentLimits, useAgentRefreshState } from "./refreshAgentLimits";
import { useAgentUsagePoll, type UsageState } from "./useAgentUsagePoll";
import "./agent-usage.css";


/**
 * Per-agent usage list for the terminal monitor. Usage comes from `usage` when a parent already polls it (the title bar
 * indicator does), otherwise the panel polls itself. The backend reads the local logs only while `enabled` is true.
 */
export function AgentUsagePanel({ enabled, usage }: { enabled: boolean; usage?: UsageState }) {
  const own = useAgentUsagePoll(enabled, usage === undefined);
  const { snapshot, error } = usage ?? own;

  if (!isTauri()) return <section className="agent-usage" aria-label="Agent usage"><p className="agent-usage-note">Usage is available in the desktop app.</p></section>;
  if (error) return <section className="agent-usage" aria-label="Agent usage"><p className="agent-usage-error" role="alert">Usage unavailable: {error}</p></section>;
  if (!snapshot) return <section className="agent-usage" aria-label="Agent usage"><p className="agent-usage-note">Loading usage…</p></section>;
  if (snapshot.status === "disabled") return <section className="agent-usage" aria-label="Agent usage"><p className="agent-usage-note">{"Agent usage is off. Turn it on in Settings > Terminal."}</p></section>;

  return <section className="agent-usage" aria-label="Agent usage" aria-live="polite">
    {snapshot.agents.map((agent) => <AgentRow key={agent.id} agent={agent} enabled={enabled} />)}
  </section>;
}

function AgentRow({ agent, enabled }: { agent: AgentUsage; enabled: boolean }) {
  const hasData = agent.supported && agent.available;
  const note = unavailableNote(agent, claudeLimitsNote(useClaudeStatusLineReport()), agyLimitsNote(useAgyStatusLineReport()));
  const showTokens = agent.id !== "agy" || agent.today.total > 0 || agent.week.total > 0;
  const refresh = useAgentRefreshState(agent.id);
  const refreshId = isRefreshableAgent(agent.id) ? agent.id : null;
  return <div className="agent-usage-row" role="region" aria-label={`${agent.name} usage`}>
    <div className="agent-usage-head">
      <span className="agent-usage-name">{agent.name}</span>
      {agent.planType && <span className="agent-usage-plan">{agent.planType}</span>}
      {refreshId && <>
        <button
          type="button"
          className={`agent-usage-refresh${refresh.loading ? " is-loading" : ""}`}
          aria-disabled={refresh.loading}
          aria-busy={refresh.loading}
          aria-label={`Refresh ${agent.name} limits`}
          title={`Load current ${agent.name} limits from CLI`}
          onClick={() => { if (!refresh.loading) void refreshAgentLimits(refreshId, enabled); }}
        >
          <svg className="agent-usage-refresh-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65M13.5 2.5v2.75H10.75" />
          </svg>
          <span>{refresh.loading ? "Refreshing…" : "Refresh"}</span>
        </button>
        <span className="agent-usage-sr-only" role="status" aria-live="polite">
          {refresh.loading ? `Refreshing ${agent.name} limits…` : ""}
        </span>
      </>}
    </div>
    {refresh.error && <div className="agent-usage-error" role="alert">{refresh.error}</div>}
    {!hasData ? <div className="agent-usage-empty">{note}</div> : <>
      {agent.limitsSupported
        ? agent.limits ? <LimitBars limits={agent.limits} /> : <div className="agent-usage-empty">{note}</div>
        : <div className="agent-usage-note">Limit percentage can&apos;t be read locally for this tool.</div>}
      {showTokens && <div className="agent-usage-group">
        <div className="agent-usage-group-title">Tokens</div>
        <dl className="agent-usage-stats">
          <div className="agent-usage-stat"><dt>Today</dt><dd><TokenValue value={agent.today.total} /></dd></div>
          <div className="agent-usage-stat"><dt>Week</dt><dd><TokenValue value={agent.week.total} /></dd></div>
        </dl>
        <div className="agent-usage-breakdown" title="Week, by token kind">{formatBreakdown(agent.week)}</div>
        <div className="agent-usage-note">Totals include cache tokens.</div>
      </div>}
      {agent.models.length > 0 && <div className="agent-usage-group">
        <div className="agent-usage-group-title">Models</div>
        <dl className="agent-usage-models">
          {agent.models.slice(0, 4).map((model) => <div className="agent-usage-model" key={model.model}>
            <dt>{model.model}</dt>
            <dd><TokenValue value={model.total} /></dd>
          </div>)}
        </dl>
      </div>}
      {agent.error && <div className="agent-usage-error">{agent.error}</div>}
    </>}
  </div>;
}

/** Token count as number and unit, so the K / M suffix can be styled apart from the digits. */
function TokenValue({ value }: { value: number }) {
  const text = formatTokens(value);
  const unit = text.match(/[KM]$/)?.[0] ?? "";
  return <>
    <span className="agent-usage-num">{unit ? text.slice(0, -1) : text}</span>
    {unit && <span className="agent-usage-unit">{unit}</span>}
  </>;
}

function LimitBars({ limits }: { limits: LimitSnapshot }) {
  const windows = [limits.primary, limits.secondary].filter((window): window is LimitWindow => window !== null);
  return <div className="agent-usage-group">
    <div className="agent-usage-group-title">Limits</div>
    <div className="agent-usage-limits">
      {windows.map((window) => window.ended || window.remainingPercent === null
        ? <div className="agent-usage-limit is-ended" key={window.windowMinutes}>
          <span className="agent-usage-window">{windowLabel(window.windowMinutes)}</span>
          <span className="agent-usage-value">Window ended</span>
          <span className="agent-usage-reset">Waiting for next run</span>
        </div>
        : <div className="agent-usage-limit" key={window.windowMinutes}>
          <span className="agent-usage-window">{windowLabel(window.windowMinutes)}</span>
          <span className="agent-usage-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, window.remainingPercent))}%` }} /></span>
          <span className="agent-usage-value">{formatPercentLeft(window.remainingPercent)}</span>
          {window.resetsAtMs !== null && <span className="agent-usage-reset">{limitResetLabel(window.resetsAtMs)}</span>}
        </div>)}
    </div>
  </div>;
}
