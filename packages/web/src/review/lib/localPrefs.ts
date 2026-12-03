import { readStored, writeStored } from "../../lib/storage";

/** What the review start page remembers per browser: the mode it was last in, and per repo the
 *  branch last compared with (spec 10, Local reviews: Way in). Storage may be blocked; nothing throws. */
const MODE_KEY = "axiom-review-mode";
const BASES_KEY = "axiom-review-local-bases";

export type StartMode = "link" | "local";

export function loadMode(): StartMode {
  return readStored(MODE_KEY) === "local" ? "local" : "link";
}

export function saveMode(mode: StartMode): void {
  writeStored(MODE_KEY, mode);
}

function readBases(): Record<string, string> {
  const text = readStored(BASES_KEY);
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The branch last compared with in this repo (its main worktree path), if any. */
export function loadBase(repo: string): string | null {
  const v = readBases()[repo];
  return typeof v === "string" && v !== "" ? v : null;
}

export function saveBase(repo: string, base: string): void {
  writeStored(BASES_KEY, JSON.stringify({ ...readBases(), [repo]: base }));
}

/** The full id of a local review: `local:<repo>:<branch>...<base>` (see lib/review-id.ts). */
export function localId(repo: string, branch: string, base: string): string {
  return `local:${repo}:${branch}...${base}`;
}
