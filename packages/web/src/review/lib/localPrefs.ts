import { readStored, writeStored } from "../../lib/storage";

/** What the review start page remembers per browser: the mode it was last in, and per repo the
 *  branch last compared with (spec 10, Local reviews: Way in). Storage may be blocked; nothing throws. */
const MODE_KEY = "axiom-review-mode";
const BASES_KEY = "axiom-review-local-bases";

export type StartMode = "link" | "repos" | "recent" | "local";
const MODES: readonly StartMode[] = ["link", "repos", "recent", "local"];
const REPO_KEY = "axiom-review-repo";

export function loadMode(): StartMode {
  const m = readStored(MODE_KEY);
  return MODES.includes(m as StartMode) ? (m as StartMode) : "link";
}

/** The repo last picked on the Repos tab (its key). */
export function loadRepo(): string | null {
  return readStored(REPO_KEY);
}

export function saveRepo(key: string): void {
  writeStored(REPO_KEY, key);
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
