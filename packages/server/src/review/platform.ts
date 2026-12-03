import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewTarget } from "@axiom/core";

/** What the plan and question endpoints answer for a local id until the AI slice (plan L3) lands. */
export const LOCAL_AI_NOT_YET = "Not yet available for local reviews.";

/** Largest file text Axiom stores or serves (spec 10, Diff pane: File size). */
export const MAX_CONTENT_CHARS = 1_000_000;

export type PlatformErrorKind =
  | "missing"
  | "auth"
  | "rate-limit"
  | "not-found"
  | "too-large"
  | "other";

/** A failed platform read, in the same causes as Steward's `GhError`. */
export class ReviewPlatformError extends Error {
  constructor(
    readonly kind: PlatformErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "ReviewPlatformError";
  }
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";
export type PrState = "open" | "closed" | "merged";

export interface PrDetails {
  id: string;
  platform: "github" | "gitlab";
  host: string;
  project: string;
  number: number;
  title: string;
  author: string;
  headBranch: string;
  baseBranch: string;
  /** The PR's current head commit. */
  headSha: string;
  /** The base branch's tip as the platform reports it (GitLab: the merge base). */
  baseSha: string;
  state: PrState;
  draft: boolean;
  /** People whose latest review approves. */
  approvals: number;
  webUrl: string;
  /** How many files the platform says changed; null when it does not say. */
  changedFiles: number | null;
  /** GitLab reports `1000+` when it stopped counting. */
  changedFilesCapped: boolean;
  /** Facts only the effective diff needs (R5). */
  mergeCommitSha: string | null;
  mergeable: boolean | null;
}

/** The page's facts about a local review (spec 10, Local reviews). */
export interface LocalDetails {
  /** The canonical id `local:<repo>:<branch>...<base>`; a short id the page opened is replaced by it. */
  id: string;
  platform: "local";
  /** The repo's main worktree. */
  repo: string;
  /** The repo's folder name. */
  repoName: string;
  branch: string;
  base: string;
  /** The repo's default branch, what the Compared with picker starts at. */
  defaultBase: string | null;
  /** Where the branch is checked out now; null when nowhere. */
  worktree: string | null;
  /** The review's head commit: the snapshot with uncommitted changes on, else the branch tip. */
  headSha: string;
  /** The branch's last commit. */
  tipSha: string;
  /** The base branch's tip. */
  baseSha: string;
  /**
   * What `GET {id}/head` returns as `token` while nothing has changed: the tip, plus with
   * uncommitted changes on a hash of the worktree's status. The 5 s check compares it.
   */
  headToken: string;
  uncommitted: {
    /** The branch is checked out in a worktree, so it can have uncommitted changes. */
    available: boolean;
    /** The head is a snapshot of that worktree. */
    on: boolean;
    /** The worktree differs from the tip (when `on`). */
    hasChanges: boolean;
  };
}

export type ReviewDetails = PrDetails | LocalDetails;

export interface DiffFile {
  path: string;
  previousPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** Null when the platform sent none: binary, too large, or nothing to show. */
  patch: string | null;
  /** Local reviews with uncommitted changes on: this file's change includes uncommitted edits. */
  uncommitted?: boolean;
}

export interface FileDiff {
  baseSha: string;
  files: DiffFile[];
  /** The platform has more changed files than it listed. */
  truncated: boolean;
}

/**
 * The diff of what merging would change, or why there isn't one. `unreadable` marks a failed
 * platform read (as opposed to a known reason), so the service may stand in a stored diff.
 */
export type EffectiveDiffResult =
  | { ok: true; diff: FileDiff; effectiveBase: string }
  | { ok: false; reason: string; unreadable?: boolean };

/** GitHub lists at most this many files of a compare. */
export const GITHUB_FILE_CAP = 300;

export function testMergeUnreadable(): EffectiveDiffResult {
  return { ok: false, reason: "the test merge couldn't be read", unreadable: true };
}

export interface ReviewPlatform<D extends ReviewDetails = PrDetails> {
  readonly target: ReviewTarget;
  details(): Promise<D>;
  /** The PR's head commit now (one call). */
  headSha(): Promise<string>;
  /** Files changed since the merge base, as the platform counts them. */
  realDiff(details: D): Promise<FileDiff>;
  /** The effective diff, from the platform's test merge; `{ok:false}` carries the reason it can't be had. */
  effectiveDiff(details: D): Promise<EffectiveDiffResult>;
  /** The file's text at `sha`; null when the file is not there. Rejects over {@link MAX_CONTENT_CHARS}. */
  fileText(path: string, sha: string): Promise<string | null>;
}

let scratch: string | null = null;
/** An empty working folder for CLI calls, so neither CLI picks up a repository from the current directory. */
export function scratchDir(): string {
  if (scratch === null) {
    const dir = join(tmpdir(), "axiom-review-scratch");
    mkdirSync(dir, { recursive: true });
    scratch = dir;
  }
  return scratch;
}

/** Counts `+` and `-` lines of a patch (the platform sends no per-file counts on GitLab). */
export function countPatch(patch: string | null): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  if (patch) {
    for (const line of patch.split("\n")) {
      if (line.startsWith("+")) additions++;
      else if (line.startsWith("-")) deletions++;
    }
  }
  return { additions, deletions };
}

export function tooLarge(): ReviewPlatformError {
  return new ReviewPlatformError(
    "too-large",
    `the file is over ${MAX_CONTENT_CHARS.toLocaleString("en-US")} characters`,
  );
}

/** The sentence for an unreadable PR (spec 10, Page: Load failed). */
export function cantRead(id: string, cli: "gh" | "glab"): string {
  return `Axiom can't read ${id}: no such PR, or your ${cli} login has no access to the repo`;
}

/** The message the API shows for a platform failure. */
export function describePlatformError(e: ReviewPlatformError, id: string, cli: "gh" | "glab") {
  switch (e.kind) {
    case "not-found":
      return cantRead(id, cli);
    case "missing":
      return `${cli} is not installed or cannot be run (${e.message})`;
    default:
      return e.message;
  }
}
