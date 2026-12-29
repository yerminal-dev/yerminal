import { STATE_WORDS, type McpState } from "./mcpsApi";
import "./mcps.css";

/** The state by shape, so colour is not the only sign. */
export function McpMark({ state }: { state: McpState }) {
  return <svg className={`mcps-mark is-${state}`} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    {state === "connected" && <><circle cx="8" cy="8" r="6.5" /><path d="M5 8.2l2.1 2.1L11.2 6" /></>}
    {state === "not_connected" && <circle cx="8" cy="8" r="6.5" strokeDasharray="2.6 2.5" />}
    {state === "not_installed" && <path d="M4 8h8" />}
    {state === "unknown" && <path d="M6 6a2 2 0 1 1 2.8 1.83C8.2 8.1 8 8.5 8 9.2v.5M8 12.4v.1" />}
  </svg>;
}

export function McpStateLabel({ state }: { state: McpState }) {
  return <span className={`mcps-state is-${state}`}><McpMark state={state} /><span>{STATE_WORDS[state]}</span></span>;
}
