import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { type PlatformErrorKind, ReviewPlatformError } from "./platform.js";

/** `glab` on PATH, else the bare name. Looked up once at server start. */
export function findGlab(env: NodeJS.ProcessEnv = process.env): string {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, "glab");
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {}
  }
  return "glab";
}

/** Sorts `glab`'s stderr into the causes `gh`'s errors use. The wording is not documented, so this is defensive. */
export function classifyGlab(stderr: string): PlatformErrorKind {
  const s = stderr.toLowerCase();
  if (/429|rate limit|too many requests|retry-after/.test(s)) return "rate-limit";
  if (
    /401|unauthorized|unauthenticated|not logged in|glab auth login|authentication|invalid token|token.*(expired|revoked)/.test(
      s,
    )
  ) {
    return "auth";
  }
  if (/403|forbidden|404|not found/.test(s)) return "not-found";
  return "other";
}

export interface RunGlabOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

/** Runs `glab` with `args` (GET `glab api` calls only) and resolves with its stdout. */
export function runGlab(
  cli: string,
  args: string[],
  options: RunGlabOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cli,
      args,
      {
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 64 * 1024 * 1024,
        cwd: options.cwd,
        env: { ...(options.env ?? process.env), GLAB_NO_PROMPT: "1", NO_COLOR: "1" },
      },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "EACCES") {
          return reject(new ReviewPlatformError("missing", `cannot run ${cli}: ${err.message}`));
        }
        const text = (stderr || stdout || err.message).trim().slice(0, 300);
        reject(new ReviewPlatformError(classifyGlab(text), text));
      },
    );
  });
}

/**
 * Parses what `glab api` prints. `--paginate` may print one JSON array per page back to back (not
 * documented either way), so a stream of JSON values is read and arrays are joined.
 */
export function parseGlabJson<T>(out: string): T[] {
  const text = out.trim();
  if (text === "") return [];
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? (v as T[]) : [v as T];
  } catch {}
  const items: T[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "[" || c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        const v = JSON.parse(text.slice(start, i + 1)) as unknown;
        if (Array.isArray(v)) items.push(...(v as T[]));
        else items.push(v as T);
        start = -1;
      }
      if (depth < 0) break;
    }
  }
  if (depth !== 0 || (items.length === 0 && text !== "[]")) {
    throw new ReviewPlatformError("other", "glab api did not return JSON");
  }
  return items;
}
