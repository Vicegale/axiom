import type { DatabaseSync } from "node:sqlite";
import {
  AxiomError,
  parseReviewRepo,
  parseReviewTarget,
  type ReviewRepo,
  reviewRepoLabel,
  reviewRepoOf,
} from "@axiom/core";
import { GhError, ghJson } from "../steward/gh.js";
import { parseGlabJson, runGlab } from "./glab.js";
import { type PrDetails, ReviewPlatformError, scratchDir } from "./platform.js";

/** How many PRs the Recent tab keeps (spec 10, Repos and Recent). */
export const RECENT_KEEP = 50;
/** Open PRs read per repo: the platform's largest page. */
export const OPEN_PRS_MAX = 100;

export interface ReviewRepoRow extends ReviewRepo {
  /** `owner/repo` on github.com, else with its host. */
  label: string;
  addedAt: string;
  usedAt: string;
}

export interface OpenPr {
  /** The review id (`github:acme/app#12`), what the row opens. */
  id: string;
  number: number;
  title: string;
  author: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface RecentPr {
  id: string;
  repo: string;
  /** The repo as the owner writes it. */
  repoLabel: string;
  number: number;
  title: string;
  author: string;
  state: string;
  draft: boolean;
  openedAt: string;
}

/** Lists a repo's open PRs (a test seam; the default reads them with `gh` or `glab`). */
export type OpenPrLister = (repo: ReviewRepo) => Promise<OpenPr[]>;

interface GhPullItem {
  number?: number;
  title?: string;
  user?: { login?: string } | null;
  draft?: boolean;
  created_at?: string;
  updated_at?: string;
  html_url?: string;
}

interface GlMrItem {
  iid?: number;
  title?: string;
  author?: { username?: string } | null;
  draft?: boolean;
  work_in_progress?: boolean;
  created_at?: string;
  updated_at?: string;
  web_url?: string;
}

/** The review id of PR `n` of `repo`, as the paste box would make it. */
function prId(repo: ReviewRepo, n: number): string {
  if (repo.platform === "gitlab") return `gitlab:${repo.host}/${repo.project}!${n}`;
  return repo.host === "github.com"
    ? `github:${repo.project}#${n}`
    : `github:${repo.key.slice(7)}#${n}`;
}

/** The newest-updated first, as both platforms are asked for. */
const byUpdated = (a: OpenPr, b: OpenPr) => b.updatedAt.localeCompare(a.updatedAt);

/** Open PRs with `gh api` / `glab api` (GET only, ADR 0007), newest-updated first. */
export function cliOpenPrLister(o: {
  ghCli: string;
  glabCli: string;
  timeoutMs?: number;
}): OpenPrLister {
  return async (repo) => {
    const opts = { cwd: scratchDir(), timeoutMs: o.timeoutMs };
    if (repo.platform === "github") {
      let items: GhPullItem[];
      try {
        items = await ghJson<GhPullItem[]>(
          o.ghCli,
          [
            "api",
            "--hostname",
            repo.host,
            `repos/${repo.project}/pulls?state=open&sort=updated&direction=desc&per_page=${OPEN_PRS_MAX}`,
          ],
          opts,
        );
      } catch (e) {
        if (e instanceof GhError) throw new ReviewPlatformError(e.kind, e.message);
        throw e;
      }
      return (Array.isArray(items) ? items : [])
        .filter((p) => typeof p.number === "number")
        .map((p) => ({
          id: prId(repo, p.number as number),
          number: p.number as number,
          title: p.title ?? "",
          author: p.user?.login ?? "",
          draft: p.draft === true,
          createdAt: p.created_at ?? "",
          updatedAt: p.updated_at ?? p.created_at ?? "",
          url: p.html_url ?? "",
        }))
        .sort(byUpdated);
    }
    const out = await runGlab(
      o.glabCli,
      [
        "api",
        "--hostname",
        repo.host,
        `projects/${encodeURIComponent(repo.project)}/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=${OPEN_PRS_MAX}`,
      ],
      opts,
    );
    return parseGlabJson<GlMrItem>(out)
      .flat()
      .filter((m) => typeof m.iid === "number")
      .map((m) => ({
        id: prId(repo, m.iid as number),
        number: m.iid as number,
        title: m.title ?? "",
        author: m.author?.username ?? "",
        draft: m.draft === true || m.work_in_progress === true,
        createdAt: m.created_at ?? "",
        updatedAt: m.updated_at ?? m.created_at ?? "",
        url: m.web_url ?? "",
      }))
      .sort(byUpdated);
  };
}

interface RepoRow {
  repo: string;
  added_at: string;
  used_at: string;
}

interface RecentRow {
  pr_id: string;
  repo: string;
  title: string;
  author: string;
  state: string;
  draft: number;
  opened_at: string;
}

function row(r: RepoRow): ReviewRepoRow | null {
  const repo = parseReviewRepo(r.repo);
  return repo
    ? { ...repo, label: reviewRepoLabel(repo), addedAt: r.added_at, usedAt: r.used_at }
    : null;
}

/**
 * The Review page's repo list and Recent tab (spec 10, Repos and Recent). Opening a PR adds its
 * repo and puts the PR on top of Recent; the owner may also add a repo by hand and remove one.
 */
export class ReviewRepos {
  constructor(private readonly o: { db: DatabaseSync; now: () => Date; listOpen: OpenPrLister }) {}

  /** Most recently used first. */
  list(): ReviewRepoRow[] {
    return (
      this.o.db
        .prepare("SELECT repo, added_at, used_at FROM review_repo ORDER BY used_at DESC, repo")
        .all() as unknown as RepoRow[]
    )
      .map(row)
      .filter((r): r is ReviewRepoRow => r !== null);
  }

  private upsert(repo: ReviewRepo, at: string): void {
    this.o.db
      .prepare(
        `INSERT INTO review_repo (repo, added_at, used_at) VALUES (?, ?, ?)
         ON CONFLICT (repo) DO UPDATE SET used_at = excluded.used_at`,
      )
      .run(repo.key, at, at);
  }

  /** Adds what the owner typed (see `parseReviewRepo`); a 400 when it is not a repo. */
  add(input: string): ReviewRepoRow {
    const repo = parseReviewRepo(input);
    if (!repo) {
      throw new AxiomError("validation", "not a repo: use owner/repo, or a repo, PR or MR link");
    }
    this.upsert(repo, this.o.now().toISOString());
    return this.list().find((r) => r.key === repo.key) as ReviewRepoRow;
  }

  /** Removes a repo from the list (its PRs stay in Recent). 404 when it is not there. */
  remove(key: string): void {
    const n = Number(this.o.db.prepare("DELETE FROM review_repo WHERE repo = ?").run(key).changes);
    if (n === 0) throw new AxiomError("not-found", `${key} is not in the list`);
  }

  /** The owner opened a PR: its repo joins the list (or moves up) and the PR tops Recent. */
  opened(pr: PrDetails): void {
    const t = parseReviewTarget(pr.id);
    if (!t || t.platform === "local") return;
    const repo = reviewRepoOf(t);
    const at = this.o.now().toISOString();
    this.upsert(repo, at);
    this.o.db
      .prepare(
        `INSERT INTO review_recent (pr_id, repo, title, author, state, draft, opened_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (pr_id) DO UPDATE SET title = excluded.title, author = excluded.author,
           state = excluded.state, draft = excluded.draft, opened_at = excluded.opened_at`,
      )
      .run(pr.id, repo.key, pr.title, pr.author, pr.state, pr.draft ? 1 : 0, at);
    this.o.db
      .prepare(
        `DELETE FROM review_recent WHERE pr_id NOT IN
           (SELECT pr_id FROM review_recent ORDER BY opened_at DESC, pr_id LIMIT ?)`,
      )
      .run(RECENT_KEEP);
  }

  /** The PRs the owner opened, newest first. */
  recent(): RecentPr[] {
    return (
      this.o.db
        .prepare("SELECT * FROM review_recent ORDER BY opened_at DESC, pr_id")
        .all() as unknown as RecentRow[]
    ).flatMap((r) => {
      const t = parseReviewTarget(r.pr_id);
      const repo = parseReviewRepo(r.repo);
      if (!t || t.platform === "local" || !repo) return [];
      return [
        {
          id: r.pr_id,
          repo: r.repo,
          repoLabel: reviewRepoLabel(repo),
          number: t.number,
          title: r.title,
          author: r.author,
          state: r.state,
          draft: r.draft === 1,
          openedAt: r.opened_at,
        },
      ];
    });
  }

  /** A repo's open PRs; the repo need not be in the list. 400 for a key that is not a repo. */
  async openPrs(key: string): Promise<{ repo: ReviewRepoRow | ReviewRepo; prs: OpenPr[] }> {
    const repo = parseReviewRepo(key);
    if (!repo) throw new AxiomError("validation", "not a repo");
    let prs: OpenPr[];
    try {
      prs = await this.o.listOpen(repo);
    } catch (e) {
      if (e instanceof ReviewPlatformError && e.kind === "not-found") {
        const cli = repo.platform === "github" ? "gh" : "glab";
        throw new ReviewPlatformError(
          e.kind,
          `Axiom can't list the open PRs of ${reviewRepoLabel(repo)}: no such repo, or your ${cli} login has no access to it`,
        );
      }
      throw e;
    }
    return { repo: this.list().find((r) => r.key === repo.key) ?? repo, prs };
  }
}
