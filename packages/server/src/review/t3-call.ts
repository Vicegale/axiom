import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderError, runCapture } from "../sending.js";
import { extractJsonObject } from "../steward/runner.js";

/**
 * One question turn run as a T3 thread (ADR 0009): `t3 thread start` for a new thread,
 * `t3 thread send` for a follow-up, both with `--output-schema --wait --json`. T3 starts a thread
 * in its project's root, whatever path is given (spec 10, Open question 5), so Axiom registers one
 * project for the checkouts folder and the prompt names the checkout.
 */

export interface T3CallResult {
  threadId: string;
  /** The reply as JSON: the `output` field, else the JSON found in `reply`. */
  data: unknown;
  text: string;
}

export interface T3CallOptions {
  t3Cli: string;
  /** T3 project id or a path in it. */
  project: string;
  prompt: string;
  schema: object;
  timeoutMs: number;
  /** New thread: its title and the provider instance, model and effort. */
  start?: { title: string; instance: string; model: string; effort: string };
  /** Follow-up: the T3 thread to send to. */
  threadId?: string;
}

/** The arguments of the T3 call. Exported so tests and docs show the exact flags. */
export function t3CallArgs(o: T3CallOptions, schemaFile: string): string[] {
  if (o.threadId) {
    return ["thread", "send", o.threadId, "-", "--output-schema", schemaFile, "--wait", "--json"];
  }
  if (!o.start) throw new Error("a new T3 thread needs its title, instance and model");
  const s = o.start;
  return [
    "thread",
    "start",
    o.project,
    "-",
    "--title",
    s.title,
    "--provider",
    s.instance,
    "--model",
    s.model,
    "--option",
    `effort=${s.effort}`,
    "--output-schema",
    schemaFile,
    "--wait",
    "--json",
  ];
}

export async function runT3Call(o: T3CallOptions): Promise<T3CallResult> {
  const dir = mkdtempSync(join(tmpdir(), "axiom-review-t3-"));
  try {
    const schemaFile = join(dir, "answer-schema.json");
    writeFileSync(schemaFile, JSON.stringify(o.schema));
    const r = await runCapture(o.t3Cli, t3CallArgs(o, schemaFile), o.prompt, {
      timeoutMs: o.timeoutMs,
    });
    let json: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(r.stdout);
      if (typeof parsed === "object" && parsed !== null) json = parsed as Record<string, unknown>;
    } catch {}
    const err = typeof json.error === "string" && json.error ? json.error : null;
    if (r.code === 2) {
      throw new ProviderError(
        "T3 is waiting for an answer in this thread (an approval or a question); open it in T3",
      );
    }
    if (r.code !== 0 || err) {
      const why = err ?? (r.stderr.trim() || r.stdout.trim()).slice(0, 500);
      throw new ProviderError(`T3 failed${why ? `: ${why}` : ` (exit ${r.code})`}`);
    }
    const threadId = o.threadId ?? (typeof json.threadId === "string" ? json.threadId : "");
    if (!threadId) throw new ProviderError("T3 printed no thread id");
    const text = typeof json.reply === "string" ? json.reply : "";
    let data: unknown;
    if (typeof json.output === "object" && json.output !== null) data = json.output;
    else if (typeof json.output === "string") data = extractJsonObject(json.output);
    else data = extractJsonObject(text);
    return { threadId, data, text };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Registers the checkouts folder as one T3 project (once). Returns its id or root path. */
export async function ensureT3Project(o: {
  t3Cli: string;
  root: string;
  title: string;
  existing: () => string | null;
}): Promise<string> {
  const known = o.existing();
  if (known) return known;
  const r = await runCapture(o.t3Cli, ["project", "add", o.root, "--title", o.title], "", {
    timeoutMs: 60_000,
  });
  if (r.code !== 0 && !/already/i.test(r.stderr + r.stdout)) {
    const why = (r.stderr.trim() || r.stdout.trim()).slice(0, 300);
    throw new ProviderError(`t3 project add failed${why ? `: ${why}` : ""}`);
  }
  return o.root;
}
