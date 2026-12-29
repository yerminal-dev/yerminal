import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { McpConfirm } from "./McpConfirm";
import { McpDetails } from "./McpDetails";
import { McpStateLabel } from "./McpMarks";
import { MCP_TOOLS, STATE_WORDS, useMcpStatus, type McpAction, type McpPlan, type McpState, type McpToolId } from "./mcpsApi";

type Pending = { server: string; tool: McpToolId; action: McpAction; plan: McpPlan };

/** Settings > MCPs. `checking` is the stored permission; nothing is read before the user allows it. */
export function McpsSettings({ checking, onCheckingChange }: { checking: boolean; onCheckingChange: (value: boolean) => void }) {
  const { status, failed, refresh } = useMcpStatus(checking && isTauri());
  const [dismissed, setDismissed] = useState(false);
  const [selected, setSelected] = useState("yerminal-mcps");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [backup, setBackup] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /** Where focus goes once the next render has the element; a second choice if it is gone. */
  const focusNext = useRef<string[]>([]);
  const planning = useRef(false);

  useEffect(() => {
    if (!focusNext.current.length || pending) return;
    for (const key of focusNext.current) {
      const element = rootRef.current?.querySelector<HTMLElement>(`[data-mcp-focus="${key}"]`);
      if (element) { element.focus(); focusNext.current = []; return; }
    }
  });
  useEffect(() => { if (!checking) { setPending(null); setMessage(null); setBackup(null); } }, [checking]);

  const select = (name: string) => { setSelected(name); setMessage(null); setBackup(null); };
  const server = status?.servers.find((item) => item.name === selected) ?? status?.servers[0];
  const label = (id: McpToolId) => MCP_TOOLS.find((tool) => tool.id === id)?.label ?? id;

  const ask = async (tool: McpToolId, action: McpAction) => {
    if (!server || planning.current) return;
    planning.current = true;
    setMessage(null);
    setBackup(null);
    try {
      const plan = await invoke<McpPlan>("mcps_plan", { server: server.name, tool, action });
      setPending({ server: server.name, tool, action, plan });
    } catch (error) {
      setMessage(`${label(tool)}: ${String(error)}`);
      void refresh();
    } finally { planning.current = false; }
  };

  const back = (item: Pending) => { focusNext.current = [`act-${item.server}-${item.tool}`, `row-${item.server}`]; };
  const cancel = () => { if (pending) back(pending); setPending(null); };

  const confirm = async () => {
    if (!pending || busy) return;
    const { server: name, tool, action, plan } = pending;
    setBusy(true);
    let problem: string | null = null;
    try {
      setBackup(await invoke<string | null>("mcps_apply", { server: name, tool, action, fingerprint: plan.fingerprint }) ?? null);
    } catch (error) { problem = String(error); }
    const next = await refresh();
    const state = next?.servers.find((item) => item.name === name)?.connected[tool];
    const wanted: McpState = action === "connect" ? "connected" : "not_connected";
    if (!problem && state && state !== wanted) problem = `Done, but the result is: ${STATE_WORDS[state].toLowerCase()}.`;
    // The command's own sentences already name the tool.
    setMessage(problem && (problem.startsWith(label(tool)) ? problem : `${label(tool)}: ${problem}`));
    back(pending);
    setPending(null);
    setBusy(false);
  };

  const title = <h3 id="mcps-title">MCPs</h3>;
  if (!isTauri()) return <section className="mcps" aria-labelledby="mcps-title">{title}<p className="mcps-sub">MCPs are checked in the desktop app.</p></section>;

  if (!checking) return <section ref={rootRef} className="mcps" aria-labelledby="mcps-title">
    {title}
      {dismissed ? <>
        <p className="mcps-sub">Checking is off. Yerminal does not read your agent tools' settings.</p>
        <p><button type="button" className="mcps-button" data-mcp-focus="ask" onClick={() => { focusNext.current = ["allow"]; setDismissed(false); }}>Turn on checking</button></p>
      </> : <div className="mcps-card" role="group" aria-label="Permission to check MCPs">
        <p>Yerminal looks only at the names of MCP servers in your agent tools' settings. Claude Code keeps them in a file that also holds account details; those are never kept or shown. No sign-in, no network.</p>
        <div className="mcps-card-actions">
          <button type="button" className="mcps-button is-primary" data-mcp-focus="allow" onClick={() => { focusNext.current = [`row-${selected}`]; onCheckingChange(true); }}>Allow</button>
          <button type="button" className="mcps-button" onClick={() => { focusNext.current = ["ask"]; setDismissed(true); }}>Not now</button>
        </div>
      </div>}
  </section>;

  const legend: McpState[] = ["connected", "not_connected", "not_installed"];
  if (status?.servers.some((item) => Object.values(item.connected).includes("unknown"))) legend.push("unknown");

  return <section ref={rootRef} className="mcps" aria-labelledby="mcps-title">
    <div className="mcps-top">
      <div>{title}<p className="mcps-sub">Connect Yerminal's MCP servers to your agent tools. Nothing changes until you confirm.</p></div>
      <button type="button" className="mcps-link" onClick={() => { focusNext.current = ["allow"]; setDismissed(false); onCheckingChange(false); }}>Stop checking</button>
    </div>
    {failed && <p className="mcps-problem" role="alert">Could not check MCPs.</p>}
    {!status && !failed && <p className="mcps-sub" role="status">Checking…</p>}
    {status && server && <>
      <div className="mcps-legend">{legend.map((state) => <McpStateLabel key={state} state={state} />)}</div>
      <table className="mcps-table" aria-label="MCP connections by tool">
        <thead><tr><th scope="col">MCP</th>{MCP_TOOLS.map((tool) => <th scope="col" key={tool.id}>{tool.label}</th>)}</tr></thead>
        <tbody>{status.servers.map((item) => <tr key={item.name} data-selected={item.name === server.name} onClick={() => select(item.name)}>
          <th scope="row"><button type="button" aria-pressed={item.name === server.name} data-mcp-focus={`row-${item.name}`}>{item.name}</button></th>
          {MCP_TOOLS.map((tool) => <td key={tool.id}><McpStateLabel state={item.connected[tool.id]} /></td>)}
        </tr>)}</tbody>
      </table>
      <McpDetails server={server} tools={status.tools} message={message} backup={backup} onAct={(tool, action) => void ask(tool, action)} />
    </>}
    {pending && rootRef.current && <McpConfirm server={pending.server} tool={pending.tool} toolLabel={label(pending.tool)} action={pending.action} plan={pending.plan} busy={busy}
      host={rootRef.current.closest<HTMLElement>(".settings-overlay") ?? document.body} onCancel={cancel} onConfirm={() => void confirm()} />}
  </section>;
}
