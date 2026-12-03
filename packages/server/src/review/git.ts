import { execFile } from "node:child_process";
import { ReviewPlatformError, scratchDir } from "./platform.js";

/** Every git call of a local review stops after this long (ADR 0010). */
export const GIT_TIMEOUT_MS = 30_000;
/** Output cap of one call; diffs of huge branches stop here instead of filling memory. */
export const GIT_MAX_OUTPUT = 256 * 1024 * 1024;

export interface GitRun {
  code: number;
  stdout: string;
  stderr: string;
}

export interface GitOptions {
  /** `-C <dir>`; the process itself runs in an empty scratch folder. */
  repo?: string;
  timeoutMs?: number;
  /** Written to git's stdin. */
  input?: string;
  /** Added to the safe environment (for example `GIT_INDEX_FILE`). */
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  /** The git binary (default `git` on PATH). */
  bin?: string;
}

/** Config every call sets through `GIT_CONFIG_*`: no hooks, no filesystem monitor, no signing (ADR 0010). */
const CONFIG: Array<[string, string]> = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["commit.gpgsign", "false"],
  ["protocol.ext.allow", "never"],
];

/**
 * The environment of every git call: the server's own, minus anything that points git at another
 * repo or config, with prompts and optional locks off (so `status` never refreshes the owner's index).
 */
export function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      /^GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(k) ||
      k === "GIT_DIR" ||
      k === "GIT_WORK_TREE" ||
      k === "GIT_INDEX_FILE" ||
      k === "GIT_COMMON_DIR" ||
      k === "GIT_NAMESPACE" ||
      k === "GIT_EXTERNAL_DIFF" ||
      k === "GIT_ASKPASS" ||
      k === "SSH_ASKPASS" ||
      k === "GIT_PAGER" ||
      k === "GIT_OPTIONAL_LOCKS"
    ) {
      continue;
    }
    env[k] = v;
  }
  env.GIT_CONFIG_COUNT = String(CONFIG.length);
  CONFIG.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_PAGER = "cat";
  env.LC_ALL = "C";
  return { ...env, ...extra };
}

/** Runs git with `execFile` (no shell). Resolves with the exit code; rejects only when git can't run or times out. */
export function runGit(args: string[], o: GitOptions = {}): Promise<GitRun> {
  const timeoutMs = o.timeoutMs ?? GIT_TIMEOUT_MS;
  const full = o.repo === undefined ? args : ["-C", o.repo, ...args];
  return new Promise((resolve, reject) => {
    const child = execFile(
      o.bin ?? "git",
      full,
      {
        cwd: scratchDir(),
        env: gitEnv(o.env),
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: o.maxBuffer ?? GIT_MAX_OUTPUT,
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        if (!err) return resolve({ code: 0, stdout, stderr });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
        if (e.code === "ENOENT") {
          return reject(
            new ReviewPlatformError(
              "missing",
              `git is not installed or cannot be run (${e.message})`,
            ),
          );
        }
        if (e.killed) {
          return reject(
            new ReviewPlatformError(
              "other",
              `git ${args[0]} timed out after ${timeoutMs / 1000} s`,
            ),
          );
        }
        if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          return reject(new ReviewPlatformError("too-large", `git ${args[0]} printed too much`));
        }
        if (typeof e.code === "number") return resolve({ code: e.code, stdout, stderr });
        return reject(new ReviewPlatformError("other", `git ${args[0]} failed: ${e.message}`));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });
}

/** The last lines of git's complaint, for messages. */
export function gitComplaint(r: GitRun): string {
  const text = r.stderr.trim() || r.stdout.trim();
  return text.split("\n").slice(-3).join(" ").slice(0, 500);
}

/** Runs git and returns stdout; a non-zero exit is a {@link ReviewPlatformError}. */
export async function git(args: string[], o: GitOptions = {}): Promise<string> {
  const r = await runGit(args, o);
  if (r.code !== 0) {
    throw new ReviewPlatformError("other", `git ${args[0]} failed (${r.code}): ${gitComplaint(r)}`);
  }
  return r.stdout;
}
