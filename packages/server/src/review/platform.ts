import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewTarget } from "@axiom/core";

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

export interface DiffFile {
  path: string;
  previousPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** Null when the platform sent none: binary, too large, or nothing to show. */
  patch: string | null;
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

export interface ReviewPlatform {
  readonly target: ReviewTarget;
  details(): Promise<PrDetails>;
  /** The PR's head commit now (one call). */
  headSha(): Promise<string>;
  /** Files changed since the merge base, as the platform counts them. */
  realDiff(details: PrDetails): Promise<FileDiff>;
  /** The effective diff, from the platform's test merge; `{ok:false}` carries the reason it can't be had. */
  effectiveDiff(details: PrDetails): Promise<EffectiveDiffResult>;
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
