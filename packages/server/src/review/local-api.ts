import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { expandFolder } from "../newtopic.js";
import {
  type GitBase,
  type PathInfo,
  pathInfo,
  type RepoInfo,
  repoInfo,
  type Worktree,
  worktreesOf,
} from "./local-repo.js";

/** Most paths one `POST /api/review/local/paths` takes. */
export const MAX_PATHS = 200;
const SUGGESTION_LIMIT = 50;
const LINK_LIMIT = 200;
const CONCURRENCY = 8;
/** How long a path's answer is reused (a page asks once; several cards may ask together). */
export const PATH_CACHE_MS = 5_000;

export interface RepoSuggestion {
  /** The repo's main worktree. */
  repo: string;
  /** Its folder name. */
  name: string;
}

/** Runs `fn` over `items` with a few at a time, keeping the order. */
async function pool<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return out;
}

/** The endpoints that look at repos rather than at one review: `/api/review/local/*`. */
export class LocalApi {
  private readonly cache = new Map<string, { at: number; value: PathInfo }>();

  constructor(
    private readonly o: {
      db: DatabaseSync;
      now: () => Date;
      gitBin?: string;
      /** Test seam: how long an answer for a path is reused. */
      cacheMs?: number;
    },
  ) {}

  private get g(): GitBase {
    return { bin: this.o.gitBin };
  }

  /** `GET /local/repo?path=`. */
  repo(path: string): Promise<RepoInfo> {
    return repoInfo(path, this.g);
  }

  /** `GET /local/suggestions`: main repos of the tracker's repository and worktree links that exist here, newest link first. */
  async suggestions(): Promise<RepoSuggestion[]> {
    const rows = this.o.db
      .prepare(
        `SELECT target FROM link WHERE kind IN ('repository', 'worktree')
         GROUP BY target ORDER BY max(created_at) DESC, max(id) DESC LIMIT ${LINK_LIMIT}`,
      )
      .all() as { target: string }[];
    const mains = await pool(rows, async (r) => {
      try {
        const worktrees: Worktree[] = await worktreesOf(expandFolder(r.target), this.g);
        return (worktrees[0] as Worktree).path;
      } catch {
        return null;
      }
    });
    const seen = new Set<string>();
    const out: RepoSuggestion[] = [];
    for (const repo of mains) {
      if (repo === null || seen.has(repo)) continue;
      seen.add(repo);
      out.push({ repo, name: basename(repo) });
      if (out.length >= SUGGESTION_LIMIT) break;
    }
    return out;
  }

  /** `POST /local/paths`: for each path, whether it is a git repo or worktree here (spec 10, Links from the tracker). */
  async paths(paths: string[]): Promise<PathInfo[]> {
    const ttl = this.o.cacheMs ?? PATH_CACHE_MS;
    const now = this.o.now().getTime();
    const unique = [...new Set(paths)];
    const infos = await pool(unique, async (p) => {
      let abs: string;
      try {
        abs = expandFolder(p);
      } catch {
        return { path: p, repo: null, worktree: null, linked: false, branch: null } as PathInfo;
      }
      const hit = this.cache.get(abs);
      if (hit && now - hit.at < ttl) return { ...hit.value, path: p };
      const value = await pathInfo(abs, this.g);
      this.cache.set(abs, { at: now, value });
      return { ...value, path: p };
    });
    for (const [k, v] of this.cache) if (now - v.at >= Math.max(ttl, 1)) this.cache.delete(k);
    const byPath = new Map(infos.map((i) => [i.path, i]));
    return paths.map((p) => byPath.get(p) as PathInfo);
  }
}
