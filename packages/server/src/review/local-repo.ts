import { basename } from "node:path";
import { AxiomError, type LocalReviewTarget, validBranchName } from "@axiom/core";
import { type GitOptions, git, runGit } from "./git.js";
import { ReviewPlatformError } from "./platform.js";

/** What the API says when a path is not a repo (spec 10, Local reviews: Way in). */
export const NOT_A_REPO = "Not a git repo on this machine.";

export function notARepo(): AxiomError {
  return new AxiomError("not-found", NOT_A_REPO);
}

export interface Worktree {
  path: string;
  head: string | null;
  /** The short branch name; null when detached or bare. */
  branch: string | null;
  bare: boolean;
  /** The folder is gone (git would prune the entry), so nothing is checked out there. */
  prunable: boolean;
}

export interface BranchInfo {
  name: string;
  tip: string;
  committedAt: string;
  /** Where the branch is checked out now. */
  worktree: string | null;
}

export interface RepoInfo {
  /** The main worktree's path. */
  repo: string;
  name: string;
  defaultBase: string | null;
  branches: BranchInfo[];
}

export interface PathInfo {
  path: string;
  /** The main repo; null when the path is not a git repo or worktree on this machine. */
  repo: string | null;
  /** The top folder of the worktree that holds the path; null for a bare repo or a non-repo. */
  worktree: string | null;
  /** The worktree is a linked one (not the repo's main worktree). */
  linked: boolean;
  /** The branch checked out there; null when detached or not a repo. */
  branch: string | null;
}

/** A local target with its branch and base known (a full id). */
export type FullLocalTarget = LocalReviewTarget & { branch: string; base: string };

export type GitBase = Pick<GitOptions, "bin" | "timeoutMs">;

/** `refs/heads/feat/x` as `feat/x`; null for anything else. */
function shortBranch(ref: string): string | null {
  const m = /^refs\/heads\/(.+)$/.exec(ref.trim());
  return m ? (m[1] as string) : null;
}

/** `git worktree list --porcelain -z`: the main worktree first. */
export function parseWorktrees(out: string): Worktree[] {
  const list: Worktree[] = [];
  let cur: Worktree | null = null;
  for (const field of out.split("\0")) {
    if (field === "") {
      if (cur) list.push(cur);
      cur = null;
      continue;
    }
    const sp = field.indexOf(" ");
    const key = sp < 0 ? field : field.slice(0, sp);
    const value = sp < 0 ? "" : field.slice(sp + 1);
    if (key === "worktree") {
      if (cur) list.push(cur);
      cur = { path: value, head: null, branch: null, bare: false, prunable: false };
    } else if (cur) {
      if (key === "HEAD") cur.head = value;
      else if (key === "branch") cur.branch = value.replace(/^refs\/heads\//, "");
      else if (key === "bare") cur.bare = true;
      else if (key === "prunable") cur.prunable = true;
    }
  }
  if (cur) list.push(cur);
  return list;
}

/** The repo's worktrees, main first, as seen from any folder inside it. Rejects with "not a repo" otherwise. */
export async function worktreesOf(path: string, o: GitBase = {}): Promise<Worktree[]> {
  if (!path.startsWith("/")) throw notARepo();
  const common = await runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    ...o,
    repo: path,
  });
  if (common.code !== 0) throw notARepo();
  const list = await runGit(["worktree", "list", "--porcelain", "-z"], { ...o, repo: path });
  if (list.code !== 0) throw notARepo();
  const worktrees = parseWorktrees(list.stdout);
  if (worktrees.length === 0) throw notARepo();
  return worktrees;
}

/** The sha of a local branch, or null. Branch names come from ids, so they are checked again here. */
export async function branchTip(
  repo: string,
  name: string,
  o: GitBase = {},
): Promise<string | null> {
  if (!validBranchName(name)) return null;
  const r = await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${name}^{commit}`], {
    ...o,
    repo,
  });
  return r.code === 0 ? r.stdout.trim() : null;
}

/**
 * A branch for comparing: the local one, else the same name on `origin` (a repo cloned with only
 * `origin/main` fetched has no local `main`).
 */
export async function baseTip(repo: string, name: string, o: GitBase = {}): Promise<string | null> {
  const local = await branchTip(repo, name, o);
  if (local) return local;
  if (!validBranchName(name)) return null;
  const r = await runGit(
    ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}^{commit}`],
    { ...o, repo },
  );
  return r.code === 0 ? r.stdout.trim() : null;
}

/** The repo's default branch (spec 10, Local reviews: Compared with); null for a repo with no branch. */
export async function defaultBase(
  repo: string,
  worktrees: Worktree[],
  o: GitBase = {},
): Promise<string | null> {
  const head = await runGit(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], {
    ...o,
    repo,
  });
  if (head.code === 0) {
    const name = head.stdout.trim().replace(/^refs\/remotes\/origin\//, "");
    if (name && (await baseTip(repo, name, o))) return name;
  }
  for (const name of ["main", "master"]) {
    if (await baseTip(repo, name, o)) return name;
  }
  const current = worktrees[0]?.branch;
  if (current && (await branchTip(repo, current, o))) return current;
  return null;
}

/** The local branches, newest commit first, each with the worktree that has it checked out. */
export async function listBranches(
  repo: string,
  worktrees: Worktree[],
  o: GitBase = {},
): Promise<BranchInfo[]> {
  const out = await git(
    [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)",
      "refs/heads",
    ],
    { ...o, repo },
  );
  const where = new Map<string, string>();
  for (const w of worktrees) {
    if (w.branch && !w.prunable && !where.has(w.branch)) where.set(w.branch, w.path);
  }
  const branches: BranchInfo[] = [];
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [ref, tip, date] = line.split("\0");
    if (!ref || !tip) continue;
    const name = ref.replace(/^refs\/heads\//, "");
    const t = Date.parse(date ?? "");
    branches.push({
      name,
      tip,
      committedAt: Number.isNaN(t) ? "" : new Date(t).toISOString(),
      worktree: where.get(name) ?? null,
    });
  }
  return branches;
}

/** The repo that holds `path`, its default branch and branches (`GET /api/review/local/repo`). */
export async function repoInfo(path: string, o: GitBase = {}): Promise<RepoInfo> {
  const worktrees = await worktreesOf(path, o);
  const repo = (worktrees[0] as Worktree).path;
  const [branches, base] = await Promise.all([
    listBranches(repo, worktrees, o),
    defaultBase(repo, worktrees, o),
  ]);
  return { repo, name: basename(repo), defaultBase: base, branches };
}

/**
 * The full target for an id: the repo's main worktree path, the branch (for `local:<path>`, the one
 * checked out at that path) and the base (default: the repo's default branch). Rejects when the
 * path is not a repo, no branch is checked out there, or the repo has no default branch.
 */
export async function resolveLocalTarget(
  t: LocalReviewTarget,
  o: GitBase = {},
): Promise<FullLocalTarget> {
  const worktrees = await worktreesOf(t.repo, o);
  const repo = (worktrees[0] as Worktree).path;
  let branch = t.branch;
  if (branch === null) {
    const r = await runGit(["symbolic-ref", "-q", "HEAD"], { ...o, repo: t.repo });
    branch = r.code === 0 ? shortBranch(r.stdout) : null;
    if (!branch) {
      throw new AxiomError("not-found", `No branch is checked out at ${t.repo}.`);
    }
  }
  let base = t.base;
  if (base === null) {
    base = await defaultBase(repo, worktrees, o);
    if (!base) throw new AxiomError("not-found", `${repo} has no default branch to compare with.`);
  }
  return {
    id: `local:${repo}:${branch}...${base}`,
    platform: "local",
    repo,
    branch,
    base,
  };
}

/** Whether `path` is a git repo or worktree here, and which (`POST /api/review/local/paths`). */
export async function pathInfo(path: string, o: GitBase = {}): Promise<PathInfo> {
  const none: PathInfo = { path, repo: null, worktree: null, linked: false, branch: null };
  let worktrees: Worktree[];
  try {
    worktrees = await worktreesOf(path, o);
  } catch (e) {
    if (e instanceof ReviewPlatformError) throw e;
    return none;
  }
  const repo = (worktrees[0] as Worktree).path;
  const [top, head] = await Promise.all([
    runGit(["rev-parse", "--path-format=absolute", "--show-toplevel"], { ...o, repo: path }),
    runGit(["symbolic-ref", "-q", "HEAD"], { ...o, repo: path }),
  ]);
  const worktree = top.code === 0 ? top.stdout.trim() : null;
  return {
    path,
    repo,
    worktree,
    linked: worktree !== null && worktree !== repo,
    branch: head.code === 0 && worktree !== null ? shortBranch(head.stdout) : null,
  };
}
