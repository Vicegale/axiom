import type { DatabaseSync } from "node:sqlite";
import {
  AxiomError,
  classifyFile,
  type FileKind,
  familyLabel,
  familyOrder,
  type LocalReviewTarget,
  parseReviewTarget,
  type RemoteReviewTarget,
  type ReviewPlatformName,
  type ReviewTarget,
} from "@axiom/core";
import { GithubPlatform } from "./github.js";
import { GitlabPlatform } from "./gitlab.js";
import { contentKey } from "./keys.js";
import { LocalPlatform, readBlobText } from "./local.js";
import { LocalApi } from "./local-api.js";
import { type FullLocalTarget, resolveLocalTarget } from "./local-repo.js";
import {
  type DiffFile,
  describePlatformError,
  type FileDiff,
  type LocalDetails,
  MAX_CONTENT_CHARS,
  type PrDetails,
  type ReviewPlatform,
  ReviewPlatformError,
  tooLarge,
} from "./platform.js";
import { cliOpenPrLister, type OpenPrLister, ReviewRepos } from "./repos.js";

export type ReviewView = "real" | "effective";

export interface ReviewFile extends DiffFile {
  contentKey: string;
  /** The kind of the file (B6.3), computed now from its path. */
  role: FileKind;
  /** The file list group it sits in. */
  family: string;
}

export interface ReviewDiff {
  prId: string;
  platform: ReviewPlatformName;
  headSha: string;
  baseSha: string;
  files: ReviewFile[];
  truncated: boolean;
  fetchedAt: string;
  /** The view this diff is (not always the one asked for). */
  view: ReviewView;
  /** The base the effective diff was taken from (the test merge's first parent); null for the real view. */
  effectiveBase: string | null;
  /** Why this isn't the view asked for ("Showing the real diff: <note>"), or a stand-in notice, or the truncation note. */
  note: string | null;
}

export interface ViewedMark {
  path: string;
  contentKey: string;
  at: string;
}

export interface ReviewServiceOptions {
  db: DatabaseSync;
  now: () => Date;
  ghCli: string;
  glabCli: string;
  /** Test seam: replaces the CLI-backed platforms. */
  platformFor?: (t: ReviewTarget) => ReviewPlatform;
  timeoutMs?: number;
  /** The `git` binary of local reviews (default: `git` on PATH). */
  gitBin?: string;
  /** Test seam: lists a repo's open PRs instead of `gh` / `glab`. */
  openPrLister?: OpenPrLister;
}

/** Local reads kept for plans and questions. */
const SHOWN_CAP = 12;

export const SHA = /^[0-9a-f]{7,64}$/i;

interface DiffRow {
  base_sha: string;
  truncated: number;
  note: string | null;
  files: string;
  fetched_at: string;
}

/** Computes everything the page needs from a stored file: kind, family and content key. */
export function enrich(f: DiffFile): ReviewFile {
  const role = classifyFile(f.path);
  return { ...f, contentKey: contentKey(f), role, family: familyLabel(role) };
}

/** Files in reading order: family, then path. */
export function sortFiles(files: ReviewFile[]): ReviewFile[] {
  return [...files].sort(
    (a, b) =>
      familyOrder(a.role) - familyOrder(b.role) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}

export class ReviewService {
  /** The `/api/review/local/*` reads (repo, suggestions, paths). */
  readonly localApi: LocalApi;
  /** The repo list and Recent tab (spec 10, Repos and Recent). */
  readonly repos: ReviewRepos;

  constructor(private readonly o: ReviewServiceOptions) {
    this.localApi = new LocalApi({ db: o.db, now: o.now, gitBin: o.gitBin });
    this.repos = new ReviewRepos({
      db: o.db,
      now: o.now,
      listOpen:
        o.openPrLister ??
        cliOpenPrLister({ ghCli: o.ghCli, glabCli: o.glabCli, timeoutMs: o.timeoutMs }),
    });
  }

  /** Parses the route's id; anything but a review id is a 400. */
  target(id: string): ReviewTarget {
    const t = parseReviewTarget(id);
    if (!t || t.id !== id) throw new AxiomError("validation", "not a PR or MR id");
    return t;
  }

  cli(t: RemoteReviewTarget): "gh" | "glab" {
    return t.platform === "github" ? "gh" : "glab";
  }

  private platform(t: RemoteReviewTarget): ReviewPlatform {
    if (this.o.platformFor) return this.o.platformFor(t);
    const common = { timeoutMs: this.o.timeoutMs };
    return t.platform === "github"
      ? new GithubPlatform(t, { cli: this.o.ghCli, ...common })
      : new GitlabPlatform(t, { cli: this.o.glabCli, ...common });
  }

  /** Runs a platform call; failures carry the message the API shows. */
  async call<T>(t: RemoteReviewTarget, fn: (p: ReviewPlatform) => Promise<T>): Promise<T> {
    try {
      return await fn(this.platform(t));
    } catch (e) {
      if (e instanceof ReviewPlatformError && e.kind !== "too-large") {
        throw new ReviewPlatformError(e.kind, describePlatformError(e, t.id, this.cli(t)));
      }
      throw e;
    }
  }

  /**
   * A local id as the full one: the repo's main worktree, the branch (`local:<path>` takes the one
   * checked out there) and the base (default: the repo's default branch). Other ids come back as
   * they are. Rejects (404) when the path is not a repo or the branch is unknown.
   */
  async resolve(t: ReviewTarget): Promise<ReviewTarget> {
    if (t.platform !== "local") return t;
    return resolveLocalTarget(t, { bin: this.o.gitBin });
  }

  /** A full id is used as it is (details() canonicalises the repo path); a short one is resolved. */
  private async full(t: LocalReviewTarget): Promise<FullLocalTarget> {
    if (t.branch !== null && t.base !== null) return { ...t, branch: t.branch, base: t.base };
    return resolveLocalTarget(t, { bin: this.o.gitBin });
  }

  private localPlatform(t: FullLocalTarget, uncommitted: boolean): LocalPlatform {
    return new LocalPlatform(t, { uncommitted, bin: this.o.gitBin });
  }

  /**
   * A local review read from git each time (nothing goes to `review_diff`). The answer carries the
   * canonical id in `pr.id` and `diff.prId`, so a page opened with a short id can replace it.
   */
  async readLocal(
    t: LocalReviewTarget,
    view: ReviewView,
    uncommitted: boolean,
  ): Promise<{ pr: LocalDetails; diff: ReviewDiff }> {
    const platform = this.localPlatform(await this.full(t), uncommitted);
    const pr = await platform.details();
    const make = (
      d: FileDiff,
      v: ReviewView,
      effectiveBase: string | null,
      note: string | null,
    ) => ({
      prId: pr.id,
      platform: "local" as const,
      headSha: pr.headSha,
      baseSha: d.baseSha,
      files: sortFiles(d.files.map(enrich)),
      truncated: d.truncated,
      fetchedAt: this.o.now().toISOString(),
      view: v,
      effectiveBase,
      note,
    });
    let diff: ReviewDiff;
    if (view === "effective") {
      const eff = await platform.effectiveDiff(pr);
      diff = eff.ok
        ? make(eff.diff, "effective", eff.effectiveBase, null)
        : make(await platform.realDiff(pr), "real", null, eff.reason);
    } else {
      diff = make(await platform.realDiff(pr), "real", null, null);
    }
    this.remember(pr, diff, uncommitted);
    return { pr, diff };
  }

  /** Local diffs are not stored; the page's last read of each (id, switch) is kept here, like `latestDiff` for PRs. */
  private readonly shown = new Map<string, { pr: LocalDetails; diff: ReviewDiff }>();

  private remember(pr: LocalDetails, diff: ReviewDiff, uncommitted: boolean): void {
    const key = `${pr.id}|${uncommitted ? 1 : 0}`;
    this.shown.delete(key);
    this.shown.set(key, { pr, diff });
    // The oldest reads go first (a diff with patches can be big).
    for (const old of this.shown.keys()) {
      if (this.shown.size <= SHOWN_CAP) break;
      this.shown.delete(old);
    }
  }

  /** The head of the local review as the page last showed it (plan state compares plans with it). */
  shownHead(id: string, uncommitted: boolean): string | null {
    return this.shown.get(`${id}|${uncommitted ? 1 : 0}`)?.diff.headSha ?? null;
  }

  /**
   * What the page shows for a local id and switch: its last read, else one now. Plans and questions
   * use it, so they match what the owner sees (a snapshot is not rebuilt behind the page's back).
   */
  async localView(
    t: LocalReviewTarget,
    uncommitted: boolean,
  ): Promise<{ pr: LocalDetails; diff: ReviewDiff }> {
    const hit = this.shown.get(`${t.id}|${uncommitted ? 1 : 0}`);
    return hit ?? this.readLocal(t, "effective", uncommitted);
  }

  /**
   * The head check. GitHub and GitLab: `{headSha}`. Local: `{headSha: tip, token}`, where `token`
   * is compared with the details' `headToken`; with `uncommitted` it also moves when the worktree does.
   */
  async head(t: ReviewTarget, uncommitted = false): Promise<{ headSha: string; token?: string }> {
    if (t.platform === "local") {
      return this.localPlatform(await this.full(t), uncommitted).head();
    }
    return { headSha: await this.headSha(t) };
  }

  /** The PR and its diff. The head comes from the platform; the diff from storage when this head was fetched before. */
  async read(
    t: RemoteReviewTarget,
    view: ReviewView,
  ): Promise<{ pr: PrDetails; diff: ReviewDiff }> {
    return this.call(t, async (platform) => {
      const pr = await platform.details();
      this.repos.opened(pr);
      const real = async () =>
        this.stored(t.id, pr.headSha, "real", "") ?? (await this.fetchReal(platform, pr));
      if (view === "real") return { pr, diff: await real() };
      // The target moves without the head moving, so the effective diff is read every time.
      const eff = await platform.effectiveDiff(pr);
      if (eff.ok) return { pr, diff: this.saveEffective(pr, eff.diff, eff.effectiveBase) };
      if (eff.unreadable) {
        const last = this.lastEffective(t.id, pr.headSha);
        if (last) {
          return {
            pr,
            diff: {
              ...last,
              note: `${eff.reason}; showing the last effective diff read for this head (${last.fetchedAt})`,
            },
          };
        }
      }
      const diff = await real();
      return { pr, diff: { ...diff, note: eff.reason } };
    });
  }

  private stored(prId: string, head: string, view: ReviewView, base: string): ReviewDiff | null {
    const row = this.o.db
      .prepare(
        "SELECT base_sha, truncated, note, files, fetched_at FROM review_diff WHERE pr_id = ? AND head_sha = ? AND view = ? AND effective_base = ?",
      )
      .get(prId, head, view, base) as DiffRow | undefined;
    return row ? this.fromRow(prId, head, view, base, row) : null;
  }

  /** The newest stored effective diff of this head, whatever its base. */
  private lastEffective(prId: string, head: string): ReviewDiff | null {
    const row = this.o.db
      .prepare(
        "SELECT base_sha, truncated, note, files, fetched_at, effective_base FROM review_diff WHERE pr_id = ? AND head_sha = ? AND view = 'effective' ORDER BY fetched_at DESC, rowid DESC LIMIT 1",
      )
      .get(prId, head) as (DiffRow & { effective_base: string }) | undefined;
    return row ? this.fromRow(prId, head, "effective", row.effective_base, row) : null;
  }

  /** The newest stored diff of the PR, of any head and view: what the page last showed (plans and questions use it). */
  latestDiff(prId: string): ReviewDiff | null {
    const row = this.o.db
      .prepare(
        "SELECT head_sha, view, effective_base, base_sha, truncated, note, files, fetched_at FROM review_diff WHERE pr_id = ? ORDER BY fetched_at DESC, rowid DESC LIMIT 1",
      )
      .get(prId) as
      | (DiffRow & { head_sha: string; view: ReviewView; effective_base: string })
      | undefined;
    return row ? this.fromRow(prId, row.head_sha, row.view, row.effective_base, row) : null;
  }

  /** The newest stored diff of this head, whatever its view (a thread's follow-up rebuilds its lines from it). */
  diffForHead(prId: string, head: string): ReviewDiff | null {
    const row = this.o.db
      .prepare(
        "SELECT view, effective_base, base_sha, truncated, note, files, fetched_at FROM review_diff WHERE pr_id = ? AND head_sha = ? ORDER BY fetched_at DESC, rowid DESC LIMIT 1",
      )
      .get(prId, head) as (DiffRow & { view: ReviewView; effective_base: string }) | undefined;
    return row ? this.fromRow(prId, head, row.view, row.effective_base, row) : null;
  }

  private fromRow(
    prId: string,
    head: string,
    view: ReviewView,
    base: string,
    row: DiffRow,
  ): ReviewDiff {
    const files = (JSON.parse(row.files) as DiffFile[]).map(enrich);
    return {
      prId,
      platform: prId.startsWith("gitlab:") ? "gitlab" : "github",
      headSha: head,
      baseSha: row.base_sha,
      files: sortFiles(files),
      truncated: row.truncated === 1,
      fetchedAt: row.fetched_at,
      view,
      effectiveBase: view === "effective" ? base : null,
      note: row.note,
    };
  }

  private truncationNote(pr: PrDetails, d: FileDiff): string | null {
    if (!d.truncated) return null;
    const host = pr.platform === "github" ? "GitHub" : "GitLab";
    return `${host} listed ${d.files.length} of this ${pr.platform === "github" ? "PR" : "MR"}'s files; the rest are on ${host}.`;
  }

  private saveEffective(pr: PrDetails, d: FileDiff, effectiveBase: string): ReviewDiff {
    const fetchedAt = this.o.now().toISOString();
    const note = this.truncationNote(pr, d);
    this.o.db
      .prepare(
        "INSERT OR REPLACE INTO review_diff (pr_id, head_sha, view, effective_base, base_sha, truncated, note, files, fetched_at) VALUES (?, ?, 'effective', ?, ?, ?, ?, ?, ?)",
      )
      .run(
        pr.id,
        pr.headSha,
        effectiveBase,
        d.baseSha,
        d.truncated ? 1 : 0,
        note,
        JSON.stringify(d.files),
        fetchedAt,
      );
    return {
      prId: pr.id,
      platform: pr.platform,
      headSha: pr.headSha,
      baseSha: d.baseSha,
      files: sortFiles(d.files.map(enrich)),
      truncated: d.truncated,
      fetchedAt,
      view: "effective",
      effectiveBase,
      note,
    };
  }

  private async fetchReal(platform: ReviewPlatform, pr: PrDetails): Promise<ReviewDiff> {
    const d: FileDiff = await platform.realDiff(pr);
    const fetchedAt = this.o.now().toISOString();
    const note = this.truncationNote(pr, d);
    this.o.db
      .prepare(
        "INSERT OR REPLACE INTO review_diff (pr_id, head_sha, view, effective_base, base_sha, truncated, note, files, fetched_at) VALUES (?, ?, 'real', '', ?, ?, ?, ?, ?)",
      )
      .run(
        pr.id,
        pr.headSha,
        d.baseSha,
        d.truncated ? 1 : 0,
        note,
        JSON.stringify(d.files),
        fetchedAt,
      );
    return {
      prId: pr.id,
      platform: pr.platform,
      headSha: pr.headSha,
      baseSha: d.baseSha,
      files: sortFiles(d.files.map(enrich)),
      truncated: d.truncated,
      fetchedAt,
      view: "real",
      effectiveBase: null,
      note,
    };
  }

  headSha(t: RemoteReviewTarget): Promise<string> {
    return this.call(t, (p) => p.headSha());
  }

  /** The file's text at `sha`; null when the file is not there. Cached; never stored over the size limit. */
  async content(t: ReviewTarget, path: string, sha: string): Promise<string | null> {
    if (t.platform === "local") {
      // Straight from git, snapshot commits included (they are real objects); never stored.
      return readBlobText(t.repo, path, sha, { bin: this.o.gitBin });
    }
    const repo = `${t.platform}:${t.host}/${t.project}`;
    const hit = this.o.db
      .prepare("SELECT content FROM review_content WHERE repo = ? AND commit_sha = ? AND path = ?")
      .get(repo, sha.toLowerCase(), path) as { content: string } | undefined;
    if (hit) return hit.content;
    const text = await this.call(t, (p) => p.fileText(path, sha));
    if (text === null) return null;
    if (text.length > MAX_CONTENT_CHARS) throw tooLarge();
    this.o.db
      .prepare(
        "INSERT OR REPLACE INTO review_content (repo, commit_sha, path, content, fetched_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(repo, sha.toLowerCase(), path, text, this.o.now().toISOString());
    return text;
  }

  viewed(prId: string): ViewedMark[] {
    return (
      this.o.db
        .prepare(
          "SELECT path, content_key AS contentKey, at FROM review_viewed WHERE pr_id = ? ORDER BY path",
        )
        .all(prId) as unknown as ViewedMark[]
    ).map((r) => ({ path: r.path, contentKey: r.contentKey, at: r.at }));
  }

  /** Ticks (with the content key) or unticks the files. */
  setViewed(
    prId: string,
    viewed: boolean,
    files: Array<{ path: string; contentKey: string }>,
  ): void {
    const at = this.o.now().toISOString();
    const db = this.o.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (viewed) {
        const put = db.prepare(
          "INSERT INTO review_viewed (pr_id, path, content_key, at) VALUES (?, ?, ?, ?) ON CONFLICT (pr_id, path) DO UPDATE SET content_key = excluded.content_key, at = excluded.at",
        );
        for (const f of files) put.run(prId, f.path, f.contentKey, at);
      } else {
        const del = db.prepare("DELETE FROM review_viewed WHERE pr_id = ? AND path = ?");
        for (const f of files) del.run(prId, f.path);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
