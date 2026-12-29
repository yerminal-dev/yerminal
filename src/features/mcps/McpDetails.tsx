import { useEffect, useState } from "react";
import { McpStateLabel } from "./McpMarks";
import { MCP_TOOLS, type McpAction, type McpServer, type McpStatus, type McpToolId } from "./mcpsApi";

const KIMI_HINT = "Kimi Code has no command to add a server. Use /mcp-config inside Kimi.";

/** The selected server: what to say to an agent, and each tool with its Connect or Remove. */
export function McpDetails({ server, tools, message, backup, onAct }: { server: McpServer; tools: McpStatus["tools"]; message: string | null; backup: string | null; onAct: (tool: McpToolId, action: McpAction) => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [server.name]);
  const copy = () => { void navigator.clipboard.writeText(server.example).then(() => setCopied(true)).catch(() => undefined); };

  return <div className="mcps-details">
    <h4>{server.name}</h4>
    <p>{server.summary}</p>
    <p className="mcps-say">
      <i>Say to an agent</i>
      <code>{server.example}</code>
      <button type="button" className="mcps-button" aria-label="Copy example sentence" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
    </p>
    {message && <p className="mcps-problem" role="alert">{message}</p>}
    {backup && <p className="mcps-saved" role="status">The file before this change is saved as {backup}</p>}
    {MCP_TOOLS.map(({ id, label }) => {
      const state = server.connected[id];
      const button = (action: McpAction, text: string) => <button type="button" className="mcps-button" data-mcp-focus={`act-${server.name}-${id}`} aria-label={`${text} ${server.name}, ${label}`} onClick={() => onAct(id, action)}>{text}</button>;
      return <div className="mcps-tool" key={id}>
        <span>{label}</span>
        <McpStateLabel state={state} />
        {state === "connected" ? button("remove", "Remove")
          : state !== "not_connected" ? <span />
          : !server.published ? <span className="mcps-note">Not published yet</span>
          : tools.find((tool) => tool.id === id)?.connect ? button("connect", "Connect")
          : <span className="mcps-note" title={KIMI_HINT}>Add in Kimi</span>}
      </div>;
    })}
  </div>;
}
