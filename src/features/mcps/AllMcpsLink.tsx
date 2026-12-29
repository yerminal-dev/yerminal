import { requestOpenMcps } from "./openMcps";
import "./mcps.css";

/** Leads from a place that shows one install command to Settings > MCPs. `before` closes that place. */
export function AllMcpsLink({ before }: { before?: () => void }) {
  return <button type="button" className="mcps-link mcps-all" onClick={() => { before?.(); requestOpenMcps(); }}>All MCPs</button>;
}
