/** What /api/review/* returns (packages/server/src/review/service.ts and platform.ts). */
import type { FileKind } from "./lib/families";

export type FileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";
export type ReviewViewName = "real" | "effective";

export interface ReviewFile {
  path: string;
  previousPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** Null when the platform sent none: binary, too large, or nothing to show. */
  patch: string | null;
  contentKey: string;
  role: FileKind;
  family: string;
  /** Local reviews with the switch on: this file's change includes uncommitted edits. */
  uncommitted?: boolean;
}

export interface ReviewPr {
  id: string;
  platform: "github" | "gitlab";
  host: string;
  project: string;
  number: number;
  title: string;
  author: string;
  headBranch: string;
  baseBranch: string;
  headSha: string;
  baseSha: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  approvals: number;
  webUrl: string;
  changedFiles: number | null;
  changedFilesCapped: boolean;
}

export interface ReviewDiff {
  prId: string;
  platform: "github" | "gitlab" | "local";
  headSha: string;
  baseSha: string;
  files: ReviewFile[];
  truncated: boolean;
  fetchedAt: string;
  /** The view this diff is (not always the one asked for). */
  view: ReviewViewName;
  /** The base the effective diff was cut from (read the base side of a patch there); null for the real view. */
  effectiveBase: string | null;
  note: string | null;
}

export interface ReviewData {
  pr: ReviewPr;
  diff: ReviewDiff;
}

/** A branch of a repo on this machine (packages/server/src/review/platform.ts, LocalDetails). */
export interface LocalReviewPr {
  /** The canonical id `local:<repo>:<branch>...<base>`. */
  id: string;
  platform: "local";
  /** The repo's main worktree. */
  repo: string;
  repoName: string;
  branch: string;
  base: string;
  defaultBase: string | null;
  /** Where the branch is checked out now; null when nowhere. */
  worktree: string | null;
  /** The review's head: the snapshot with uncommitted changes on, else the branch tip. */
  headSha: string;
  tipSha: string;
  baseSha: string;
  /** What `GET {id}/head` answers as `token` while nothing has changed. */
  headToken: string;
  uncommitted: { available: boolean; on: boolean; hasChanges: boolean };
}

export interface LocalReviewData {
  pr: LocalReviewPr;
  diff: ReviewDiff;
}

/** What `GET /api/review/{id}` answers: a PR or MR, or a local branch. */
export type AnyReviewData = ReviewData | LocalReviewData;

export const isLocalData = (d: AnyReviewData): d is LocalReviewData => d.pr.platform === "local";

/** `GET /api/review/local/repo?path=`. */
export interface LocalRepo {
  repo: string;
  name: string;
  defaultBase: string | null;
  /** Newest commit first. */
  branches: { name: string; tip: string; committedAt: string; worktree: string | null }[];
}

/** `GET /api/review/local/suggestions`. */
/** A repo on the Repos tab (spec 10, Repos and Recent). `key` is `<platform>:<host>/<project>`. */
export interface ReviewRepoItem {
  key: string;
  platform: "github" | "gitlab";
  host: string;
  project: string;
  /** `owner/repo` on github.com, else with its host. */
  label: string;
  addedAt: string;
  usedAt: string;
}

/** An open PR or MR of a repo. */
export interface OpenPrItem {
  id: string;
  number: number;
  title: string;
  author: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  url: string;
}

/** A PR the owner opened on the Review page, newest first. */
export interface RecentPrItem {
  id: string;
  repo: string;
  repoLabel: string;
  number: number;
  title: string;
  author: string;
  state: string;
  draft: boolean;
  openedAt: string;
}

export interface LocalSuggestion {
  repo: string;
  name: string;
}

export interface ViewedMark {
  path: string;
  contentKey: string;
  at: string;
}
