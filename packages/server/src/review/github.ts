import type { RemoteReviewTarget } from "@axiom/core";
import { reviewWebUrl } from "@axiom/core";
import { GhError, ghJson, runGh } from "../steward/gh.js";
import {
  type DiffFile,
  type EffectiveDiffResult,
  type FileDiff,
  type FileStatus,
  GITHUB_FILE_CAP,
  MAX_CONTENT_CHARS,
  type PrDetails,
  type ReviewPlatform,
  ReviewPlatformError,
  scratchDir,
  testMergeUnreadable,
  tooLarge,
} from "./platform.js";

interface GhPull {
  title?: string;
  user?: { login?: string } | null;
  head?: { sha?: string; ref?: string };
  base?: { sha?: string; ref?: string };
  merge_commit_sha?: string | null;
  mergeable?: boolean | null;
  state?: string;
  merged?: boolean;
  draft?: boolean;
  changed_files?: number;
  html_url?: string;
}

interface GhFile {
  filename: string;
  previous_filename?: string;
  status?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
}

interface GhReview {
  user?: { login?: string } | null;
  state?: string;
}

const STATUS: Record<string, FileStatus> = {
  added: "added",
  removed: "deleted",
  modified: "modified",
  renamed: "renamed",
  copied: "copied",
  changed: "modified",
  unchanged: "modified",
};

/** `gh api --paginate --slurp` prints an array of pages; a single page or object also works. */
export function flattenPages<T>(slurped: unknown): T[] {
  if (!Array.isArray(slurped)) return [];
  const out: T[] = [];
  for (const page of slurped) {
    if (Array.isArray(page)) out.push(...(page as T[]));
    else out.push(page as T);
  }
  return out;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Maps `gh` failures: a 403 that is not a rate limit means no access, like a 404. */
function convert(e: unknown): never {
  if (e instanceof GhError) {
    let kind = e.kind;
    if (kind === "other" && /http 403|forbidden/i.test(e.message)) kind = "not-found";
    throw new ReviewPlatformError(kind, e.message);
  }
  throw e;
}

export interface GithubOptions {
  cli: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** GitHub through `gh api --hostname {host}` (ADR 0007). GET only. */
export class GithubPlatform implements ReviewPlatform {
  private readonly repo: string;

  constructor(
    readonly target: RemoteReviewTarget,
    private readonly o: GithubOptions,
  ) {
    this.repo = `repos/${target.project}`;
  }

  private args(...rest: string[]): string[] {
    return ["api", "--hostname", this.target.host, ...rest];
  }

  private opts() {
    return { cwd: scratchDir(), timeoutMs: this.o.timeoutMs, env: this.o.env };
  }

  private async json<T>(...rest: string[]): Promise<T> {
    try {
      return await ghJson<T>(this.o.cli, this.args(...rest), this.opts());
    } catch (e) {
      return convert(e);
    }
  }

  private pull(): Promise<GhPull> {
    return this.json<GhPull>(`${this.repo}/pulls/${this.target.number}`);
  }

  async headSha(): Promise<string> {
    const sha = (await this.pull()).head?.sha;
    if (!sha) throw new ReviewPlatformError("other", "GitHub sent no head commit for this PR");
    return sha;
  }

  async details(): Promise<PrDetails> {
    const t = this.target;
    const pr = await this.pull();
    const headSha = pr.head?.sha;
    if (!headSha) throw new ReviewPlatformError("other", "GitHub sent no head commit for this PR");
    const reviews = flattenPages<GhReview>(
      await this.json(
        "--paginate",
        "--slurp",
        `${this.repo}/pulls/${t.number}/reviews?per_page=100`,
      ),
    );
    return {
      id: t.id,
      platform: "github",
      host: t.host,
      project: t.project,
      number: t.number,
      title: pr.title ?? "",
      author: pr.user?.login ?? "ghost",
      headBranch: pr.head?.ref ?? "",
      baseBranch: pr.base?.ref ?? "",
      headSha,
      baseSha: pr.base?.sha ?? "",
      state: pr.merged ? "merged" : pr.state === "closed" ? "closed" : "open",
      draft: pr.draft === true,
      approvals: countApprovals(reviews),
      webUrl: pr.html_url ?? reviewWebUrl(t),
      changedFiles: typeof pr.changed_files === "number" ? pr.changed_files : null,
      changedFilesCapped: false,
      mergeCommitSha: pr.merge_commit_sha ?? null,
      mergeable: pr.mergeable ?? null,
    };
  }

  async realDiff(d: PrDetails): Promise<FileDiff> {
    const files = flattenPages<GhFile>(
      await this.json(
        "--paginate",
        "--slurp",
        `${this.repo}/pulls/${this.target.number}/files?per_page=100`,
      ),
    ).map(toDiffFile);
    return {
      baseSha: await this.mergeBase(d),
      files,
      truncated: d.changedFiles !== null && files.length < d.changedFiles,
    };
  }

  /** The merge base of the base tip and the head; falls back to the base tip when compare fails. */
  private async mergeBase(d: PrDetails): Promise<string> {
    if (!d.baseSha) return "";
    try {
      const cmp = await this.json<{ merge_base_commit?: { sha?: string } }>(
        `${this.repo}/compare/${d.baseSha}...${d.headSha}?per_page=1`,
      );
      return cmp.merge_base_commit?.sha ?? d.baseSha;
    } catch (e) {
      if (e instanceof ReviewPlatformError && (e.kind === "missing" || e.kind === "auth")) throw e;
      return d.baseSha;
    }
  }

  /** The test merge's compare (ADR 0007, GitHub, "Effective diff"). */
  async effectiveDiff(d: PrDetails): Promise<EffectiveDiffResult> {
    if (d.state !== "open") return { ok: false, reason: "only an open PR has a test merge" };
    if (d.mergeable === false) return { ok: false, reason: "the PR has conflicts" };
    if (!d.mergeCommitSha || d.mergeable === null) {
      return { ok: false, reason: "GitHub hasn't made a test merge yet" };
    }
    try {
      const commit = await this.json<{ parents?: Array<{ sha?: string }> }>(
        `${this.repo}/commits/${d.mergeCommitSha}`,
      );
      const base = commit.parents?.[0]?.sha;
      if (commit.parents?.[1]?.sha !== d.headSha) {
        return { ok: false, reason: "the test merge is from before the latest push" };
      }
      if (!base) return testMergeUnreadable();
      const pages = flattenPages<{ files?: GhFile[] }>(
        await this.json(
          "--paginate",
          "--slurp",
          `${this.repo}/compare/${base}...${d.mergeCommitSha}?per_page=100`,
        ),
      );
      const files = pages.flatMap((p) => p.files ?? []).map(toDiffFile);
      // The compare lists at most 300 files and says no total, so the PR's own count is the only other sign.
      const truncated =
        files.length >= GITHUB_FILE_CAP ||
        (d.changedFiles !== null &&
          d.changedFiles > GITHUB_FILE_CAP &&
          files.length < d.changedFiles);
      return { ok: true, effectiveBase: base, diff: { baseSha: base, files, truncated } };
    } catch {
      return testMergeUnreadable();
    }
  }

  async fileText(path: string, sha: string): Promise<string | null> {
    let text: string;
    try {
      text = await runGh(
        this.o.cli,
        this.args(
          "-H",
          "Accept: application/vnd.github.raw",
          `${this.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(sha)}`,
        ),
        this.opts(),
      );
    } catch (e) {
      if (e instanceof GhError && e.kind === "not-found") return null;
      return convert(e);
    }
    if (text.length > MAX_CONTENT_CHARS) throw tooLarge();
    return text;
  }
}

function toDiffFile(f: GhFile): DiffFile {
  const status = STATUS[f.status ?? "modified"] ?? "modified";
  const renamed = f.previous_filename && f.previous_filename !== f.filename;
  return {
    path: f.filename,
    previousPath: renamed ? (f.previous_filename as string) : null,
    status,
    additions: f.additions ?? 0,
    deletions: f.deletions ?? 0,
    patch: f.patch ? f.patch : null,
  };
}

/** Users whose latest decisive review is APPROVED; a later plain comment does not take it back. */
export function countApprovals(reviews: GhReview[]): number {
  const latest = new Map<string, string>();
  for (const r of reviews) {
    const login = r.user?.login;
    const state = r.state;
    if (!login || !state || state === "COMMENTED" || state === "PENDING") continue;
    latest.set(login, state);
  }
  let n = 0;
  for (const s of latest.values()) if (s === "APPROVED") n++;
  return n;
}
