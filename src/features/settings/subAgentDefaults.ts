/**
 * Defaults for agents started by another agent, kept with the app settings. The backend reads them
 * the same way (`agents/defaults.rs`): what is missing or not understood is the shipped value.
 */
export const SUB_AGENT_LEVELS = ["ask", "edits", "auto", "full"] as const;
export const SUB_AGENT_ANSWERS = ["you", "main", "nobody"] as const;
export const SUB_AGENT_ASKS = ["delete", "push", "outside", "secrets", "paid"] as const;

export type SubAgentLevel = (typeof SUB_AGENT_LEVELS)[number];
export type SubAgentAnswers = (typeof SUB_AGENT_ANSWERS)[number];
export type SubAgentAsk = (typeof SUB_AGENT_ASKS)[number];
/** `model` "" is the tool's own default. */
export type SubAgentDefaults = { permission: SubAgentLevel; answers: SubAgentAnswers; asks: SubAgentAsk[]; tool: string; model: string };

export const SHIPPED_SUB_AGENT_DEFAULTS: SubAgentDefaults = { permission: "ask", answers: "you", asks: [...SUB_AGENT_ASKS], tool: "claude", model: "" };

const NAME = /^[A-Za-z0-9._:/@][A-Za-z0-9._:/@-]{0,63}$/;

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return values.find((item) => item === value) ?? fallback;
}

export function normalizeSubAgentDefaults(value: unknown): SubAgentDefaults {
  const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const shipped = SHIPPED_SUB_AGENT_DEFAULTS;
  const name = (item: unknown, fallback: string) => (typeof item === "string" && NAME.test(item) ? item : fallback);
  // A list that holds anything unknown counts as all checked.
  const asks = Array.isArray(raw.asks) && raw.asks.every((item) => SUB_AGENT_ASKS.includes(item as SubAgentAsk))
    ? SUB_AGENT_ASKS.filter((item) => (raw.asks as unknown[]).includes(item))
    : [...shipped.asks];
  return {
    permission: oneOf(SUB_AGENT_LEVELS, raw.permission, shipped.permission),
    answers: oneOf(SUB_AGENT_ANSWERS, raw.answers, shipped.answers),
    asks,
    tool: name(raw.tool, shipped.tool),
    model: name(raw.model, shipped.model),
  };
}
