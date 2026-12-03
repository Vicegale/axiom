import { readStored, writeStored } from "../../lib/storage";
import type { AskOptions } from "../plan/types";
import type { AskChoice, AskTool } from "./types";

export const CHOICE_KEY = "axiom-review-ask";

export const TOOL_LABEL: Record<AskTool, string> = { "claude-code": "Claude Code", t3: "T3" };

export const modelsOf = (o: AskOptions, tool: AskTool) =>
  tool === "t3" ? o.t3.models : o.claudeCode.models;
export const effortsOf = (o: AskOptions, tool: AskTool) =>
  tool === "t3" ? o.t3.efforts : o.claudeCode.efforts;

/** A choice the lists offer: anything they don't have falls back to the tool's default. */
export function normalize(o: AskOptions, c: Partial<AskChoice> | null | undefined): AskChoice {
  const tool: AskTool = c?.tool && o.tools.includes(c.tool) ? c.tool : o.default.tool;
  const models = modelsOf(o, tool);
  const efforts = effortsOf(o, tool);
  const fallbackModel = tool === o.default.tool ? o.default.model : models[0];
  const model = c?.model && models.includes(c.model) ? c.model : (fallbackModel ?? "");
  const effort =
    c?.effort && efforts.includes(c.effort)
      ? c.effort
      : efforts.includes(o.default.effort)
        ? o.default.effort
        : (efforts[0] ?? "");
  return { tool, model, effort };
}

/** What the picker starts at when the tool changes. */
export function switchTool(o: AskOptions, c: AskChoice, tool: AskTool): AskChoice {
  if (tool === c.tool) return c;
  return normalize(o, { tool, effort: c.effort });
}

/** The last choice made in this browser (spec 10: per browser, in `localStorage`). */
export function rememberedChoice(o: AskOptions): AskChoice {
  let saved: Partial<AskChoice> | null = null;
  try {
    const raw = readStored(CHOICE_KEY);
    saved = raw ? (JSON.parse(raw) as Partial<AskChoice>) : null;
  } catch {
    saved = null;
  }
  return normalize(o, saved);
}

export function remember(c: AskChoice): void {
  writeStored(CHOICE_KEY, JSON.stringify(c));
}
