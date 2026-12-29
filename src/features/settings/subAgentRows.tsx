import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { normalizeSubAgentDefaults, SUB_AGENT_ANSWERS, SUB_AGENT_ASKS, SUB_AGENT_LEVELS, type SubAgentAnswers, type SubAgentAsk, type SubAgentDefaults, type SubAgentLevel } from "./subAgentDefaults";

type Tool = { id: string; name: string; models?: string[] };
export type SubAgentRow = { id: string; section: "terminal"; group: "sub-agents"; label: string; description: string; control: ReactNode; stacked?: boolean };

const LEVELS: Record<SubAgentLevel, [string, string]> = {
  ask: ["Ask", "Asks before it changes files or runs commands."],
  edits: ["Edits", "Changes files without asking; asks before other commands."],
  auto: ["Auto", "The tool decides what is safe and asks about the rest."],
  full: ["Full", "Skips the tool's permission prompts."],
};
const ANSWERS: Record<SubAgentAnswers, [string, string]> = {
  you: ["You", "Its questions wait for you in its own terminal."],
  main: ["Main agent", "It answers Claude Code's questions only. Commands, file edits, folder trust, sign-in and permission changes always come to you, and so do questions of other tools."],
  nobody: ["Nobody", "It decides or reports blocked."],
};
const ASKS: Record<SubAgentAsk, string> = { delete: "Delete", push: "Push", outside: "Outside the project folder", secrets: "Secrets", paid: "Paid use" };

/** The agent tools and which of them are installed; empty until the app has answered. */
function useAgentTools() {
  const [tools, setTools] = useState<Tool[]>([]);
  const [installed, setInstalled] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    const ask = <T,>(command: string, take: (value: T) => void) => void Promise.resolve(invoke<T>(command))
      .then((value) => { if (live && Array.isArray(value)) take(value); })
      .catch(() => undefined);
    ask<Tool[]>("list_agent_profile_details", setTools);
    ask<string[]>("installed_agent_profiles", setInstalled);
    return () => { live = false; };
  }, []);
  return { tools, installed };
}

function Segmented<T extends string>({ label, values, names, value, onChange }: { label: string; values: readonly T[]; names: Record<T, [string, string]>; value: T; onChange: (value: T) => void }) {
  return <div className="settings-seg" role="group" aria-label={label}>{values.map((item) => <button key={item} type="button" aria-pressed={value === item} onClick={() => onChange(item)}>{names[item][0]}</button>)}</div>;
}

export function useSubAgentRows(stored: SubAgentDefaults | undefined, onChange: (value: SubAgentDefaults) => void): SubAgentRow[] {
  const { tools, installed } = useAgentTools();
  const value = normalizeSubAgentDefaults(stored);
  const set = (change: Partial<SubAgentDefaults>) => onChange({ ...value, ...change });
  const listed = tools.some((tool) => tool.id === value.tool) ? tools : [...tools, { id: value.tool, name: value.tool === "claude" ? "Claude Code" : value.tool }];
  const known = listed.find((tool) => tool.id === value.tool)?.models ?? [];
  const models = value.model && !known.includes(value.model) ? [...known, value.model] : known;
  const row = (id: string, label: string, description: string, control: ReactNode, stacked?: boolean): SubAgentRow => ({ id: "sub-agent-" + id, section: "terminal", group: "sub-agents", label, description, control, stacked });
  return [
    row("permission", "Permission level", LEVELS[value.permission][1], <Segmented label="Permission level" values={SUB_AGENT_LEVELS} names={LEVELS} value={value.permission} onChange={(permission) => set({ permission })} />),
    row("answers", "Who answers its questions", ANSWERS[value.answers][1], <Segmented label="Who answers a sub-agent's questions" values={SUB_AGENT_ANSWERS} names={ANSWERS} value={value.answers} onChange={(answers) => set({ answers })} />),
    row("asks", "Always asks you", "Yerminal tells every sub-agent to stop and ask for these. At Full the tool itself does not enforce it. Questions are matched by words, so a rare wording can be missed.",
      <div className="settings-checks" role="group" aria-label="Always asks you">{SUB_AGENT_ASKS.map((ask) => <label key={ask}><input type="checkbox" checked={value.asks.includes(ask)} onChange={(event) => set({ asks: SUB_AGENT_ASKS.filter((item) => item === ask ? event.currentTarget.checked : value.asks.includes(item)) })} />{ASKS[ask]}</label>)}</div>, true),
    row("tool", "Default tool", "Used when the main agent names no tool.", <select className="settings-select" aria-label="Default tool" value={value.tool} onChange={(event) => set({ tool: event.currentTarget.value, model: "" })}>{listed.map((tool) => {
      const missing = installed !== null && !installed.includes(tool.id);
      return <option key={tool.id} value={tool.id} disabled={missing}>{tool.name}{missing ? " (not installed)" : ""}</option>;
    })}</select>),
    row("model", "Default model", "Used when the main agent names no model.", <select className="settings-select" aria-label="Default model" value={value.model} onChange={(event) => set({ model: event.currentTarget.value })}><option value="">Tool default</option>{models.map((model) => <option key={model} value={model}>{model}</option>)}</select>),
  ];
}
