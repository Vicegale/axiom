import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Effort, modelFamily, type TokenCounts } from "@axiom/core";
import { ClaudeTimeoutError, spawnClaude } from "../claude.js";
import { extractJsonObject, parseModelUsage } from "../steward/runner.js";

/**
 * One headless Claude Code call of the review page (ADR 0009): the prompt on stdin, the reply
 * checked by the caller, token use from `modelUsage`. The caller runs it inside the review queue.
 */

export interface ReviewCallOptions {
  cli: string;
  model: string;
  effort: Effort;
  prompt: string;
  systemPrompt: string;
  /** The JSON schema the reply must fit (`--json-schema`). */
  schema: object;
  timeoutMs: number;
  /** Extra arguments (R7's questions add `--tools Read,Grep,Glob` and the like); default: no tools. */
  toolArgs?: string[];
  /** The working folder; a fresh empty temporary folder when not given. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ReviewCallResult {
  /** The reply as a JSON value: the envelope's `structured_output`, else the JSON found in `result`. */
  data: unknown;
  text: string;
  /** The model that did the work (from `modelUsage`), else the one asked for. */
  model: string;
  usage: TokenCounts;
  costUsd: number | null;
}

/** The claude arguments of a review call. Exported so tests and docs show the exact flags. */
export function reviewCallArgs(o: ReviewCallOptions): string[] {
  return [
    "-p",
    "--model",
    o.model,
    "--effort",
    o.effort,
    "--no-session-persistence",
    "--output-format",
    "json",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--strict-mcp-config",
    ...(o.toolArgs ?? ["--tools", ""]),
    "--json-schema",
    JSON.stringify(o.schema),
    "--system-prompt",
    o.systemPrompt,
  ];
}

const sum = (u: TokenCounts) =>
  u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;

export async function runReviewCall(o: ReviewCallOptions): Promise<ReviewCallResult> {
  const cwd = o.cwd ?? mkdtempSync(join(tmpdir(), "axiom-review-call-"));
  let stdout: string;
  try {
    stdout = await spawnClaude(o.cli, o.prompt, {
      args: reviewCallArgs(o),
      cwd,
      env: o.env,
      timeoutMs: o.timeoutMs,
    });
  } catch (e) {
    if (e instanceof ClaudeTimeoutError) throw new Error(`Claude Code ${e.message}`);
    throw e;
  } finally {
    if (!o.cwd) rmSync(cwd, { recursive: true, force: true });
  }
  let envelope: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    envelope = parsed as Record<string, unknown>;
  } catch {
    throw new Error("Claude Code did not return a JSON reply");
  }
  const text = typeof envelope.result === "string" ? envelope.result : "";
  if (envelope.is_error === true) {
    if (envelope.subtype === "error_max_turns") {
      throw new Error("Claude Code ran out of turns before it had an answer");
    }
    throw new Error(text || "Claude Code reported an error");
  }

  let data: unknown;
  const structured = envelope.structured_output;
  if (typeof structured === "object" && structured !== null) data = structured;
  else data = extractJsonObject(text);

  const all = parseModelUsage(envelope);
  const family = modelFamily(o.model);
  const main =
    all.find((u) => modelFamily(u.model) === family) ?? [...all].sort((a, b) => sum(b) - sum(a))[0];
  const usage: TokenCounts = main ?? {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  };
  const cost = envelope.total_cost_usd;
  return {
    data,
    text,
    model: main?.model ?? o.model,
    usage: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheCreationTokens: usage.cacheCreationTokens,
    },
    costUsd: typeof cost === "number" && Number.isFinite(cost) ? cost : null,
  };
}
