import type { DatabaseSync } from "node:sqlite";
import {
  AxiomError,
  classifyFile,
  type FileKind,
  familyLabel,
  familyOrder,
  parseReviewTarget,
  type ReviewTarget,
} from "@axiom/core";
import { GithubPlatform } from "./github.js";
import { GitlabPlatform } from "./gitlab.js";
import { contentKey } from "./keys.js";
import {
  type DiffFile,
  describePlatformError,
  type FileDiff,
  MAX_CONTENT_CHARS,
  type PrDetails,
  type ReviewPlatform,
  ReviewPlatformError,
  tooLarge,
} from "./platform.js";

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
  platform: "github" | "gitlab";
  headSha: string;
  baseSha: string;
  files: ReviewFile[];
  truncated: boolean;
  fetchedAt: string;
  /** The view this diff is (not always the one asked for). */
  view: ReviewView;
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
}

export const SHA = /^[0-9a-f]{7,64}$/i;
const EFFECTIVE_NOTE = "Showing the real diff: the effective diff is not available yet.";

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
  constructor(private readonly o: ReviewServiceOptions) {}

  /** Parses the route's id; anything but a review id is a 400. */
  target(id: string): ReviewTarget {
    const t = parseReviewTarget(id);
    if (!t || t.id !== id) throw new AxiomError("validation", "not a PR or MR id");
    return t;
  }

  cli(t: ReviewTarget): "gh" | "glab" {
    return t.platform === "github" ? "gh" : "glab";
  }

  private platform(t: ReviewTarget): ReviewPlatform {
    if (this.o.platformFor) return this.o.platformFor(t);
    const common = { timeoutMs: this.o.timeoutMs };
    return t.platform === "github"
      ? new GithubPlatform(t, { cli: this.o.ghCli, ...common })
      : new GitlabPlatform(t, { cli: this.o.glabCli, ...common });
  }

  /** Runs a platform call; failures carry the message the API shows. */
  async call<T>(t: ReviewTarget, fn: (p: ReviewPlatform) => Promise<T>): Promise<T> {
    try {
      return await fn(this.platform(t));
    } catch (e) {
      if (e instanceof ReviewPlatformError && e.kind !== "too-large") {
        throw new ReviewPlatformError(e.kind, describePlatformError(e, t.id, this.cli(t)));
      }
      throw e;
    }
  }

  /** The PR and its diff. The head comes from the platform; the diff from storage when this head was fetched before. */
  async read(t: ReviewTarget, view: ReviewView): Promise<{ pr: PrDetails; diff: ReviewDiff }> {
    return this.call(t, async (platform) => {
      const pr = await platform.details();
      // View `effective` is R5: until then it serves the real diff and says so.
      const note = view === "effective" ? EFFECTIVE_NOTE : null;
      const stored = this.stored(t.id, pr.headSha, "real", "");
      const diff = stored ?? (await this.fetchReal(platform, pr));
      return { pr, diff: { ...diff, note: note ?? diff.note } };
    });
  }

  private stored(prId: string, head: string, view: ReviewView, base: string): ReviewDiff | null {
    const row = this.o.db
      .prepare(
        "SELECT base_sha, truncated, note, files, fetched_at FROM review_diff WHERE pr_id = ? AND head_sha = ? AND view = ? AND effective_base = ?",
      )
      .get(prId, head, view, base) as DiffRow | undefined;
    if (!row) return null;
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
      note: row.note,
    };
  }

  private async fetchReal(platform: ReviewPlatform, pr: PrDetails): Promise<ReviewDiff> {
    const d: FileDiff = await platform.realDiff(pr);
    const fetchedAt = this.o.now().toISOString();
    const note = d.truncated
      ? `${pr.platform === "github" ? "GitHub" : "GitLab"} listed ${d.files.length} of this ${pr.platform === "github" ? "PR" : "MR"}'s files; the rest are on ${pr.platform === "github" ? "GitHub" : "GitLab"}.`
      : null;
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
      note,
    };
  }

  headSha(t: ReviewTarget): Promise<string> {
    return this.call(t, (p) => p.headSha());
  }

  /** The file's text at `sha`; null when the file is not there. Cached; never stored over the size limit. */
  async content(t: ReviewTarget, path: string, sha: string): Promise<string | null> {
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
