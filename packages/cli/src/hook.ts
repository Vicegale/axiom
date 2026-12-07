import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type Axiom,
  defaultDatabasePath,
  describeToolUse,
  openDatabase,
  type RuntimePatch,
} from "@axiom/core";
import { readTranscriptRuntime } from "./transcript.js";

export const HOOK_EVENTS = [
  "session-start",
  "prompt",
  "pre-tool",
  "notification",
  "permission",
  "stop",
  "session-end",
  "subagent-start",
  "subagent-stop",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** The fields of Claude Code's hook payload that Axiom uses. */
interface HookPayload {
  session_id?: string;
  hook_event_name?: string;
  notification_type?: string;
  message?: string;
  reason?: string;
  cwd?: string;
  prompt?: string;
  last_assistant_message?: unknown;
  tool_name?: string;
  tool_input?: unknown;
  transcript_path?: unknown;
  effort?: unknown;
  /** `SessionStart`: startup, resume, clear or compact. */
  source?: string;
  /** `SubagentStart` / `SubagentStop`. */
  agent_id?: unknown;
  agent_type?: unknown;
}

/** The reasoning effort level a payload carries (`effort: {level: "high"}`), when it does. */
function effortLevel(p: HookPayload): string | undefined {
  const e = p.effort;
  if (typeof e !== "object" || e === null) return undefined;
  const level = (e as { level?: unknown }).level;
  return typeof level === "string" && level.trim() !== "" ? level.trim() : undefined;
}

/** The reply a Stop payload carries, when there is one. */
function lastReply(p: HookPayload): string | null {
  const m = p.last_assistant_message;
  return typeof m === "string" && m.trim() !== "" ? m : null;
}

export function hookLogPath(env: NodeJS.ProcessEnv): string {
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "axiom", "hook.log");
}

export function logFailure(env: NodeJS.ProcessEnv, event: string, error: unknown): void {
  try {
    const path = hookLogPath(env);
    mkdirSync(dirname(path), { recursive: true });
    const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ");
    appendFileSync(path, `${new Date().toISOString()} ${event} ${message}\n`);
  } catch {
    // The hook must never break the agent, even when it cannot log.
  }
}

/** The running subagents a Stop payload lists in `background_tasks` (background shells don't count). */
function runningSubagents(p: HookPayload): { key: string; title?: string }[] {
  const tasks = (p as { background_tasks?: unknown }).background_tasks;
  if (!Array.isArray(tasks)) return [];
  const out: { key: string; title?: string }[] = [];
  for (const t of tasks) {
    if (typeof t !== "object" || t === null) continue;
    const { type, status } = t as { type?: unknown; status?: unknown };
    // The task's id is the subagent's `agent_id`; its description names it when no call did.
    if (type === "subagent" && status === "running") {
      out.push({ key: field(t, "id") ?? "", title: field(t, "description") });
    }
  }
  return out;
}

/** Running subagents listed in a Stop payload's `background_tasks` (background shells don't count). */
export function runningSubagentCount(p: HookPayload): number {
  return runningSubagents(p).length;
}

/**
 * Running background commands a Stop payload lists in `background_tasks`: everything running that
 * is not a subagent. Claude Code 2.1.325 lists both `Bash` with `run_in_background` and `Monitor`
 * as `type: "shell"` (checked 2026-11-26); other types count too, so a new name still counts.
 */
export function runningCommandCount(p: HookPayload): number {
  const tasks = (p as { background_tasks?: unknown }).background_tasks;
  if (!Array.isArray(tasks)) return 0;
  return tasks.filter((t) => {
    if (typeof t !== "object" || t === null) return false;
    const { type, status } = t as { type?: unknown; status?: unknown };
    return type !== "subagent" && status === "running";
  }).length;
}

/** The Agent (called Task in older versions) tool: the one that starts a subagent. */
function isSubagentTool(name: string): boolean {
  return name === "Agent" || name === "Task";
}

/** The text of a string field of an object, or undefined. */
function field(o: unknown, key: string): string | undefined {
  if (typeof o !== "object" || o === null) return undefined;
  const v = (o as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/**
 * Stores the session's effort (from the payload) and model and context (from the tail of its
 * transcript). Whatever is missing is left alone; a transcript that cannot be read is not an error.
 */
function recordRuntime(axiom: Axiom, threadId: number, payload: HookPayload): void {
  const patch: RuntimePatch = {};
  const effort = effortLevel(payload);
  if (effort) patch.effort = effort;
  if (typeof payload.transcript_path === "string" && payload.transcript_path !== "") {
    const t = readTranscriptRuntime(payload.transcript_path);
    if (t) {
      patch.model = t.model;
      patch.contextUsed = t.contextUsed;
      patch.contextMax = t.contextMax;
    }
  }
  axiom.setThreadRuntime(threadId, patch);
}

/** A permission request, as opposed to an idle reminder or any other notification. */
function isPermissionRequest(p: HookPayload): boolean {
  if (p.notification_type !== undefined) return p.notification_type === "permission_prompt";
  return /permission/i.test(p.message ?? "");
}

/**
 * `axiom hook <event>`. Reads Claude Code's hook payload from stdin and records it on the attached
 * thread. Never throws and always returns 0: a failing hook must not disturb the agent. Failures
 * are appended to the hook log.
 */
export function runHook(
  event: string,
  env: NodeJS.ProcessEnv,
  options: { db?: string; readStdin?: () => string } = {},
): number {
  // Axiom's own `claude -p` runs (the summaries) must never touch the database.
  if (env.AXIOM_INTERNAL === "1") return 0;
  // The permission hook waits for the owner: it is async and lives in permission.ts.
  if (event === "permission") return 0;
  try {
    if (!(HOOK_EVENTS as readonly string[]).includes(event))
      throw new Error(`unknown hook event "${event}"`);
    // T3 is the source of truth for T3 threads: do not record this session as a Claude Code
    // thread. If the T3 thread is attached, ask the server to re-read it now.
    const raw = (options.readStdin ?? (() => readFileSync(0, "utf8")))();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("hook payload is not a JSON object");
    }
    const payload = parsed as HookPayload;
    const subagents = runningSubagentCount(payload);
    const commands = runningCommandCount(payload);

    // Runs before every tool call: one short write, no history, no notification, no refresh.
    if (event === "pre-tool") {
      if (typeof payload.tool_name !== "string" || payload.tool_name === "") return 0;
      const line = describeToolUse(payload.tool_name, payload.tool_input);
      const t3Id = env.T3CODE_THREAD_ID;
      const sessionId = payload.session_id || env.CLAUDE_CODE_SESSION_ID;
      if (!t3Id && !sessionId) return 0;
      const axiom = openDatabase(options.db ?? defaultDatabasePath(env));
      try {
        const thread = t3Id
          ? axiom.findThread({ provider: "t3", providerThreadId: t3Id })
          : axiom.findThread({ provider: "claude-code", providerThreadId: sessionId as string });
        if (thread && thread.endedAt === null) {
          axiom.setThreadActivity(thread.id, line);
          // T3 reports its own threads' effort; a direct session's comes with the payload.
          const effort = t3Id ? undefined : effortLevel(payload);
          if (effort) axiom.setThreadRuntime(thread.id, { effort });
          // A direct session's subagent starts without a description: queue this call's.
          if (!t3Id && isSubagentTool(payload.tool_name)) {
            axiom.queueSubagentCall(thread.id, {
              title: field(payload.tool_input, "description"),
              agentType: field(payload.tool_input, "subagent_type") ?? "general-purpose",
              // Inside a subagent the payload carries its `agent_id`: it is this one's parent.
              parentKey: field(payload, "agent_id") ?? null,
            });
          }
        }
      } finally {
        axiom.close();
      }
      return 0;
    }

    const t3ThreadId = env.T3CODE_THREAD_ID;
    if (t3ThreadId) {
      const axiom = openDatabase(options.db ?? defaultDatabasePath(env));
      try {
        axiom.recordHookEvent();
        const thread = axiom.findThread({ provider: "t3", providerThreadId: t3ThreadId });
        if (thread) {
          if (event === "stop") {
            const reply = lastReply(payload);
            if (reply) axiom.setThreadReply(thread.id, reply);
            axiom.setRunningSubagents(thread.id, subagents);
            axiom.setRunningCommands(thread.id, subagents > 0 ? 0 : commands);
            // The T3 sync may have seen the finished run first and stopped the thread already.
            if (
              subagents > 0 &&
              thread.endedAt === null &&
              axiom.getThread(thread.id).status !== "wip"
            ) {
              axiom.threadWorking(thread.id);
            } else if (subagents === 0 && commands > 0) {
              axiom.threadWaitingOnCommands(thread.id);
            }
          } else if (event === "session-end") {
            axiom.setRunningSubagents(thread.id, 0);
            axiom.setRunningCommands(thread.id, 0);
          }
          axiom.requestProviderRefresh("t3");
        }
      } finally {
        axiom.close();
      }
      return 0;
    }
    const sessionId = payload.session_id || env.CLAUDE_CODE_SESSION_ID;
    if (!sessionId) throw new Error("hook payload has no session_id");

    const axiom = openDatabase(options.db ?? defaultDatabasePath(env));
    try {
      axiom.recordHookEvent();
      const thread = axiom.findThread({ provider: "claude-code", providerThreadId: sessionId });
      if (!thread) return 0; // not attached to a topic: ignored
      if (payload.cwd && axiom.threadCwd(thread.id) !== payload.cwd) {
        axiom.setThreadCwd(thread.id, payload.cwd);
      }
      switch (event as HookEvent) {
        case "pre-tool":
          break; // handled above
        case "session-start":
          axiom.threadReopened(thread.id);
          // Whatever a crashed run left is gone; a compaction keeps the same run going.
          if (payload.source !== "compact") axiom.clearSubagents(thread.id);
          break;
        case "prompt":
          // A direct Claude Code session has no name of its own: the first prompt names it.
          if (!thread.title && payload.prompt) {
            axiom.fillThreadTitle(thread.id, payload.prompt.split("\n")[0] ?? "");
          }
          // The owner's message, shown on the Desk with the reply it leads to.
          if (payload.prompt) axiom.setThreadPrompt(thread.id, payload.prompt);
          // A new turn: the last one's finished subagents leave the tree.
          axiom.startSubagentTurn(thread.id);
          axiom.threadWorking(thread.id);
          break;
        case "notification":
          if (isPermissionRequest(payload)) {
            axiom.threadWaitingOnOwner(thread.id, payload.message || "Permission requested");
          }
          break;
        case "stop": {
          const reply = lastReply(payload);
          if (reply) axiom.setThreadReply(thread.id, reply);
          // Waiting on running subagents is not stopping: the thread stays wip until it is
          // re-invoked and stops again with none left. Waiting only on background commands is a
          // stop into `monitoring` (01): each command re-invokes the agent when it finishes.
          axiom.setRunningSubagents(thread.id, subagents);
          axiom.keepSubagents(thread.id, runningSubagents(payload));
          if (subagents === 0) {
            axiom.setRunningCommands(thread.id, commands);
            axiom.threadStopped(thread.id);
          }
          recordRuntime(axiom, thread.id, payload);
          break;
        }
        // Not the parent's Stop: one subagent finished (or began) while the parent goes on.
        case "subagent-start": {
          const id = field(payload, "agent_id");
          if (id && thread.endedAt === null) {
            axiom.subagentStarted(thread.id, id, field(payload, "agent_type"));
          }
          break;
        }
        case "subagent-stop": {
          const id = field(payload, "agent_id");
          if (id) axiom.subagentStopped(thread.id, id);
          break;
        }
        case "session-end":
          axiom.setRunningSubagents(thread.id, 0);
          axiom.threadEnded(thread.id, payload.reason);
          break;
      }
    } finally {
      axiom.close();
    }
  } catch (error) {
    logFailure(env, event, error);
  }
  return 0;
}
