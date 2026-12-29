import { isTauri } from "@tauri-apps/api/core";
import { McpMark } from "./McpMarks";
import { MCP_TOOLS, STATE_WORDS, useMcpStatus } from "./mcpsApi";
import { requestOpenMcps } from "./openMcps";
import { readAppSettings } from "../settings/appSettings";

/** The usage popover's one line: which Yerminal MCPs the shown agent has. */
export function UsageMcpsLine({ agentId }: { agentId: string }) {
  // The usage panel calls Antigravity by its program's name.
  const id = agentId === "agy" ? "antigravity" : agentId;
  const tool = MCP_TOOLS.find((item) => item.id === id);
  const checking = readAppSettings().mcpCheck === true && isTauri();
  const { status, failed } = useMcpStatus(checking);
  if (!tool) return null;
  const connected = status?.servers.filter((server) => server.connected[tool.id] === "connected").length ?? 0;
  return <div className="mcps-line" role="group" aria-label={`Yerminal MCPs for ${tool.label}`}>
    <b>Yerminal MCPs</b>
    {!checking ? <small>Not checked</small> : failed ? <small>Could not check</small> : !status ? <small>Checking…</small> : <>
      <span className="mcps-marks">{status.servers.map((server) => {
        const text = `${server.name}: ${STATE_WORDS[server.connected[tool.id]]}`;
        return <span key={server.name} role="img" aria-label={text} title={text}><McpMark state={server.connected[tool.id]} /></span>;
      })}</span>
      <small>{connected} of {status.servers.length} connected</small>
    </>}
    <button type="button" className="mcps-link" onClick={requestOpenMcps}>Manage</button>
  </div>;
}
