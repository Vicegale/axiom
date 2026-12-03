import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import type { RemoteReviewTarget } from "@axiom/core";

/**
 * Checkouts for line questions (spec 10, Ask about lines; Baton 9.2): one blob-less partial bare
 * clone per repo and one worktree per head commit, pruned after two days unused. All git settings
 * (hooks off, symlinks off, the credential helper) go through `GIT_CONFIG_*` environment
 * variables, so no config file ever holds them.
 */

export const CHECKOUT_PRUNE_MS = 2 * 24 * 60 * 60 * 1000;
export const GIT_TIMEOUT_MS = 10 * 60 * 1000;

export class CheckoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckoutError";
  }
}

export interface RepoCheckoutsOptions {
  /** The folder holding every clone and worktree (`<dir of the Axiom DB>/review/repos`). */
  root: string;
  /** `gh`, for the GitHub credential helper. */
  ghCli?: string;
  gitBin?: string;
  timeoutMs?: number;
  now?: () => Date;
  /** Test seam: the remote to clone from (default `https://<host>/<project>.git`). */
  remoteUrl?: (t: RemoteReviewTarget) => string;
}

/** A name for the repo that is safe as a folder name and cannot collide between hosts. */
export function repoSlug(t: RemoteReviewTarget): string {
  return `${t.platform}-${t.host}-${t.project}`.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export interface GitRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

export class RepoCheckouts {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly now: () => Date;
  private readonly git: string;
  private readonly timeoutMs: number;

  constructor(private readonly o: RepoCheckoutsOptions) {
    this.now = o.now ?? (() => new Date());
    this.git = o.gitBin ?? "git";
    this.timeoutMs = o.timeoutMs ?? GIT_TIMEOUT_MS;
  }

  get root(): string {
    return this.o.root;
  }

  private remote(t: RemoteReviewTarget): string {
    return this.o.remoteUrl ? this.o.remoteUrl(t) : `https://${t.host}/${t.project}.git`;
  }

  /** The environment of every git call: no prompts, no hooks, no symlinks, no LFS smudge, credentials from `gh` on GitHub. */
  gitEnv(t?: RemoteReviewTarget): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith("GIT_CONFIG_") || k === "GIT_ASKPASS" || k === "SSH_ASKPASS") continue;
      env[k] = v;
    }
    const config: Array<[string, string]> = [
      ["core.hooksPath", "/dev/null"],
      ["core.symlinks", "false"],
      ["protocol.ext.allow", "never"],
    ];
    if (t?.platform === "github") {
      const gh = this.o.ghCli ?? "gh";
      config.push([`credential.https://${t.host}.helper`, ""]);
      config.push([
        `credential.https://${t.host}.helper`,
        `!${/^[\w./-]+$/.test(gh) ? gh : `'${gh.replace(/'/g, "'\\''")}'`} auth git-credential`,
      ]);
    }
    env.GIT_CONFIG_COUNT = String(config.length);
    config.forEach(([k, v], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = k;
      env[`GIT_CONFIG_VALUE_${i}`] = v;
    });
    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_LFS_SKIP_SMUDGE = "1";
    return env;
  }

  private run(
    args: string[],
    cwd: string,
    t?: RemoteReviewTarget,
    extraEnv?: NodeJS.ProcessEnv,
  ): Promise<GitRun> {
    return new Promise((resolveRun, reject) => {
      const child = spawn(this.git, args, {
        cwd,
        env: { ...this.gitEnv(t), ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new CheckoutError(`git ${args[0]} timed out after ${this.timeoutMs / 1000} s`));
      }, this.timeoutMs);
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString();
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-4000);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new CheckoutError(`cannot run git: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolveRun({ code, stdout, stderr });
      });
    });
  }

  private async must(args: string[], cwd: string, t?: RemoteReviewTarget): Promise<string> {
    const r = await this.run(args, cwd, t);
    if (r.code !== 0) {
      throw new CheckoutError(
        `git ${args[0]} failed (${r.code}): ${r.stderr.trim().split("\n").slice(-3).join(" ")}`,
      );
    }
    return r.stdout;
  }

  /** One job at a time per repo (clone, fetch and worktree add all touch the same bare repo). */
  private locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return next;
  }

  /** The folder a head's worktree lives in. */
  worktreePath(t: RemoteReviewTarget, headSha: string): string {
    return join(this.o.root, repoSlug(t), headSha.toLowerCase());
  }

  private marker(t: RemoteReviewTarget, headSha: string): string {
    return join(this.o.root, repoSlug(t), `.used-${headSha.toLowerCase()}`);
  }

  /** The worktree of `headSha`, cloning the repo and fetching the commit first when needed. */
  ensure(t: RemoteReviewTarget, headSha: string): Promise<string> {
    const slug = repoSlug(t);
    return this.locked(slug, async () => {
      const sha = headSha.toLowerCase();
      const repoDir = join(this.o.root, slug);
      const bare = join(repoDir, "repo.git");
      const wt = join(repoDir, sha);
      mkdirSync(repoDir, { recursive: true });
      if (existsSync(join(wt, ".git"))) {
        this.touch(t, sha);
        await this.prune();
        return wt;
      }
      try {
        if (!existsSync(join(bare, "HEAD"))) {
          rmSync(bare, { recursive: true, force: true });
          await this.must(
            [
              "clone",
              "--bare",
              "--filter=blob:none",
              "--depth",
              "1",
              "--no-tags",
              "--single-branch",
              this.remote(t),
              bare,
            ],
            repoDir,
            t,
          );
        }
        if (!(await this.hasCommit(bare, sha))) await this.fetchHead(t, bare, sha);
        // A stale folder from a failed earlier attempt would make `worktree add` refuse.
        rmSync(wt, { recursive: true, force: true });
        await this.run(["worktree", "prune"], bare, t);
        await this.must(["worktree", "add", "--detach", wt, sha], bare, t);
      } catch (e) {
        throw this.explain(t, e);
      }
      this.touch(t, sha);
      await this.prune();
      return wt;
    });
  }

  private async hasCommit(bare: string, sha: string): Promise<boolean> {
    // No lazy fetch: "is it here" must not quietly fetch it from the remote.
    const r = await this.run(["cat-file", "-e", `${sha}^{commit}`], bare, undefined, {
      GIT_NO_LAZY_FETCH: "1",
    });
    return r.code === 0;
  }

  /** Depth 1 fetch of the commit by id; when the host refuses that, the PR's or MR's head ref. */
  private async fetchHead(t: RemoteReviewTarget, bare: string, sha: string): Promise<void> {
    const base = ["fetch", "--depth", "1", "--filter=blob:none", "--no-tags", "origin"];
    const byId = await this.run([...base, sha], bare, t);
    if (byId.code === 0 && (await this.hasCommit(bare, sha))) return;
    const ref =
      t.platform === "github"
        ? `refs/pull/${t.number}/head`
        : `refs/merge-requests/${t.number}/head`;
    const byRef = await this.run([...base, ref], bare, t);
    if (byRef.code === 0 && (await this.hasCommit(bare, sha))) return;
    const why = (byRef.stderr || byId.stderr).trim().split("\n").slice(-2).join(" ");
    throw new CheckoutError(
      `the commit ${sha.slice(0, 10)} could not be fetched by id or from ${ref}${why ? `: ${why}` : ""}`,
    );
  }

  /** A failed clone on GitLab names the command that sets up git's credentials. */
  private explain(t: RemoteReviewTarget, e: unknown): Error {
    const m = e instanceof Error ? e.message : String(e);
    if (t.platform === "gitlab" && /auth|credential|403|401|could not read|denied/i.test(m)) {
      return new CheckoutError(
        `${m}. Axiom uses your own git credentials for ${t.host}; set them up with: glab auth login --hostname ${t.host} --setup-git-credential-helper`,
      );
    }
    return e instanceof Error ? e : new CheckoutError(m);
  }

  private touch(t: RemoteReviewTarget, sha: string): void {
    const m = this.marker(t, sha);
    const when = this.now();
    try {
      writeFileSync(m, "");
      utimesSync(m, when, when);
    } catch {}
  }

  /** Removes worktrees not used for two days (the marker next to each worktree keeps the time). */
  async prune(): Promise<number> {
    let removed = 0;
    const cutoff = this.now().getTime() - CHECKOUT_PRUNE_MS;
    let repos: string[];
    try {
      repos = readdirSync(this.o.root);
    } catch {
      return 0;
    }
    for (const slug of repos) {
      // `local/` holds the throwaway copies of local reviews (local-copies.ts prunes those).
      if (slug === "local") continue;
      const repoDir = join(this.o.root, slug);
      let names: string[];
      try {
        names = readdirSync(repoDir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/^[0-9a-f]{7,64}$/.test(name)) continue;
        const wt = join(repoDir, name);
        const marker = join(repoDir, `.used-${name}`);
        let used: number;
        try {
          used = statSync(marker).mtimeMs;
        } catch {
          try {
            used = statSync(wt).mtimeMs;
          } catch {
            continue;
          }
        }
        if (used >= cutoff) continue;
        await this.locked(slug, async () => {
          const bare = join(repoDir, "repo.git");
          await this.run(["worktree", "remove", "--force", wt], bare).catch(() => null);
          rmSync(wt, { recursive: true, force: true });
          rmSync(marker, { force: true });
          await this.run(["worktree", "prune"], bare).catch(() => null);
        });
        removed++;
      }
    }
    return removed;
  }

  /**
   * After a T3 answer: true when the worktree was changed (and has been reset). Runs only inside
   * the worktree itself, never in a parent repository.
   */
  async cleanCheck(worktree: string): Promise<boolean> {
    const top = await this.run(["rev-parse", "--show-toplevel"], worktree);
    if (top.code !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(worktree)) {
      throw new CheckoutError("the checkout is not a git worktree of its own");
    }
    const status = await this.must(["status", "--porcelain", "--ignored"], worktree);
    if (status.trim() === "") return false;
    await this.run(["reset", "--hard", "-q"], worktree);
    await this.run(["clean", "-fdxq"], worktree);
    return true;
  }
}

/** True when `path` names a regular file inside `root` (not through a link, not in `.git`). */
export function isFileInside(root: string, path: string): boolean {
  if (!path || path.includes("\0") || path.startsWith("/")) return false;
  const full = resolve(root, path);
  const base = resolve(root);
  if (!full.startsWith(base + sep)) return false;
  const rel = full.slice(base.length + 1).split(sep);
  if (rel.includes("..") || rel[0] === ".git") return false;
  try {
    if (lstatSync(full).isSymbolicLink()) return false;
    if (!statSync(full).isFile()) return false;
    const real = realpathSync(full);
    return real.startsWith(realpathSync(base) + sep);
  } catch {
    return false;
  }
}
