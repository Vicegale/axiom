import type { RemoteReviewTarget } from "@axiom/core";
import { reviewWebUrl } from "@axiom/core";
import { parseGlabJson, runGlab } from "./glab.js";
import {
  countPatch,
  type DiffFile,
  type EffectiveDiffResult,
  type FileDiff,
  type FileStatus,
  MAX_CONTENT_CHARS,
  type PrDetails,
  type ReviewPlatform,
  ReviewPlatformError,
  scratchDir,
  testMergeUnreadable,
  tooLarge,
} from "./platform.js";

interface GlMr {
  title?: string;
  author?: { username?: string } | null;
  source_branch?: string;
  target_branch?: string;
  sha?: string;
  diff_refs?: { base_sha?: string; start_sha?: string; head_sha?: string } | null;
  state?: string;
  draft?: boolean;
  work_in_progress?: boolean;
  has_conflicts?: boolean;
  changes_count?: string | number | null;
  web_url?: string;
  merge_commit_sha?: string | null;
}

interface GlDiff {
  old_path?: string;
  new_path?: string;
  new_file?: boolean;
  renamed_file?: boolean;
  deleted_file?: boolean;
  diff?: string;
  collapsed?: boolean;
  too_large?: boolean;
}

export interface GitlabOptions {
  cli: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** GitLab through `glab api --hostname {host}` (ADR 0007). GET only, query in the path. */
export class GitlabPlatform implements ReviewPlatform {
  private readonly project: string;

  constructor(
    readonly target: RemoteReviewTarget,
    private readonly o: GitlabOptions,
  ) {
    this.project = `projects/${encodeURIComponent(target.project)}`;
  }

  private run(...rest: string[]): Promise<string> {
    return runGlab(this.o.cli, ["api", "--hostname", this.target.host, ...rest], {
      cwd: scratchDir(),
      timeoutMs: this.o.timeoutMs,
      env: this.o.env,
    });
  }

  private async one<T>(path: string): Promise<T> {
    const items = parseGlabJson<T>(await this.run(path));
    if (items.length !== 1)
      throw new ReviewPlatformError("other", "glab api did not return an object");
    return items[0] as T;
  }

  private mr(): Promise<GlMr> {
    return this.one<GlMr>(`${this.project}/merge_requests/${this.target.number}`);
  }

  async headSha(): Promise<string> {
    const mr = await this.mr();
    const sha = mr.sha ?? mr.diff_refs?.head_sha;
    if (!sha) throw new ReviewPlatformError("other", "GitLab sent no head commit for this MR");
    return sha;
  }

  async details(): Promise<PrDetails> {
    const t = this.target;
    const mr = await this.mr();
    const headSha = mr.sha ?? mr.diff_refs?.head_sha;
    if (!headSha) throw new ReviewPlatformError("other", "GitLab sent no head commit for this MR");
    const count = parseChangesCount(mr.changes_count);
    return {
      id: t.id,
      platform: "gitlab",
      host: t.host,
      project: t.project,
      number: t.number,
      title: mr.title ?? "",
      author: mr.author?.username ?? "ghost",
      headBranch: mr.source_branch ?? "",
      baseBranch: mr.target_branch ?? "",
      headSha,
      baseSha: mr.diff_refs?.base_sha ?? "",
      state: mr.state === "merged" ? "merged" : mr.state === "closed" ? "closed" : "open",
      draft: mr.draft === true || mr.work_in_progress === true,
      approvals: await this.approvals(),
      webUrl: mr.web_url ?? reviewWebUrl(t),
      changedFiles: count.n,
      changedFilesCapped: count.capped,
      mergeCommitSha: mr.merge_commit_sha ?? null,
      mergeable: mr.has_conflicts === undefined ? null : !mr.has_conflicts,
    };
  }

  /** Length of `approved_by`. A project without approvals answers 404/403: that is zero, not a failure. */
  private async approvals(): Promise<number> {
    try {
      const a = await this.one<{ approved_by?: unknown[] }>(
        `${this.project}/merge_requests/${this.target.number}/approvals`,
      );
      return a.approved_by?.length ?? 0;
    } catch (e) {
      if (e instanceof ReviewPlatformError && (e.kind === "missing" || e.kind === "auth")) throw e;
      return 0;
    }
  }

  async realDiff(d: PrDetails): Promise<FileDiff> {
    const items = parseGlabJson<GlDiff>(
      await this.run(
        "--paginate",
        `${this.project}/merge_requests/${this.target.number}/diffs?per_page=100`,
      ),
    );
    const files = items.map(toDiffFile);
    return {
      baseSha: d.baseSha,
      files,
      truncated: d.changedFilesCapped || (d.changedFiles !== null && files.length < d.changedFiles),
    };
  }

  /** The merge ref's compare (ADR 0007, GitLab, "Effective diff"). */
  async effectiveDiff(d: PrDetails): Promise<EffectiveDiffResult> {
    if (d.state !== "open") return { ok: false, reason: "only an open MR has a test merge" };
    const mr = `${this.project}/merge_requests/${this.target.number}`;
    let commitId: string | undefined;
    try {
      commitId = (await this.one<{ commit_id?: string }>(`${mr}/merge_ref`)).commit_id;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/400/.test(msg) && /not mergeable|cannot be merged|conflict/i.test(msg)) {
        return { ok: false, reason: "the MR has conflicts" };
      }
      return testMergeUnreadable();
    }
    if (!commitId) return testMergeUnreadable();
    try {
      const commit = await this.one<{ parent_ids?: string[] }>(
        `${this.project}/repository/commits/${commitId}`,
      );
      const base = commit.parent_ids?.[0];
      if (commit.parent_ids?.[1] !== d.headSha) {
        return { ok: false, reason: "the test merge is from before the latest push" };
      }
      if (!base) return testMergeUnreadable();
      const cmp = await this.one<{ diffs?: GlDiff[]; compare_timeout?: boolean }>(
        `${this.project}/repository/compare?from=${base}&to=${commitId}&straight=true`,
      );
      const files = (cmp.diffs ?? []).map(toDiffFile);
      return {
        ok: true,
        effectiveBase: base,
        diff: { baseSha: base, files, truncated: cmp.compare_timeout === true },
      };
    } catch {
      return testMergeUnreadable();
    }
  }

  async fileText(path: string, sha: string): Promise<string | null> {
    let file: { content?: string; size?: number; encoding?: string };
    try {
      file = await this.one(
        `${this.project}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(sha)}`,
      );
    } catch (e) {
      if (e instanceof ReviewPlatformError && e.kind === "not-found") return null;
      throw e;
    }
    if (typeof file.size === "number" && file.size > MAX_CONTENT_CHARS) throw tooLarge();
    const raw = file.content ?? "";
    const text = file.encoding === "text" ? raw : Buffer.from(raw, "base64").toString("utf8");
    if (text.length > MAX_CONTENT_CHARS) throw tooLarge();
    return text;
  }
}

/** `changes_count` is a string, `"1000+"` when GitLab stopped counting. */
export function parseChangesCount(v: string | number | null | undefined): {
  n: number | null;
  capped: boolean;
} {
  if (typeof v === "number") return { n: v, capped: false };
  if (typeof v !== "string") return { n: null, capped: false };
  const m = /^(\d+)(\+?)$/.exec(v.trim());
  return m ? { n: Number(m[1]), capped: m[2] === "+" } : { n: null, capped: false };
}

function toDiffFile(f: GlDiff): DiffFile {
  const path = f.new_path ?? f.old_path ?? "";
  const status: FileStatus = f.new_file
    ? "added"
    : f.deleted_file
      ? "deleted"
      : f.renamed_file
        ? "renamed"
        : "modified";
  const noPatch = f.collapsed === true || f.too_large === true || !f.diff;
  const patch = noPatch ? null : (f.diff as string);
  return {
    path,
    previousPath: f.old_path && f.old_path !== path ? f.old_path : null,
    status,
    ...countPatch(patch),
    patch,
  };
}
