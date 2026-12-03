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
  platform: "github" | "gitlab";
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

export interface ViewedMark {
  path: string;
  contentKey: string;
  at: string;
}
