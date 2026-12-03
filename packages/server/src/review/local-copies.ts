import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { CHECKOUT_PRUNE_MS, CheckoutError, GIT_TIMEOUT_MS } from "./checkouts.js";
import { gitEnv } from "./git.js";
import { scratchDir } from "./platform.js";

/**
 * Throwaway copies of a local review's commit, for questions (spec 10, Local reviews: AI; ADR
 * 0010, Question copies): `git archive <sha> | tar -x` into
 * `<review/repos>/local/<hash of repo path>/<sha>/`, made once per sha and pruned after two days
 * unused. A copy has no `.git`, so the T3 clean-check cannot be `git status`: a fingerprint of the
 * copy (every path with its type, mode, size and mtime) is taken after extracting, and a copy that
 * no longer matches is deleted and extracted again. The owner's repo and worktrees are only ever
 * read (by `git archive`); every delete goes through {@link assertCopyPath}.
 */

/** The folder under the checkouts root that holds the copies; the remote checkouts' prune skips it. */
export const LOCAL_COPIES_DIR = "local";
const SHA = /^[0-9a-f]{40,64}$/;
const HASH = /^[0-9a-f]{16}$/;
/** A half-made copy older than this is junk from a crash. */
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

/** A short, stable folder name for a repo path. */
export function repoHash(repo: string): string {
  return createHash("sha256").update(repo).digest("hex").slice(0, 16);
}

/**
 * The guard in front of every delete and reset of a copy: `path` must be exactly
 * `<root>/local/<hash>/<sha>`, written plainly (no `..`, no link on the way), and every folder on
 * the way down from `<root>/local` must be a real folder. It refuses the owner's worktree and repo,
 * the checkouts root, `local` itself and the remote checkouts. Returns the parts.
 */
export function assertCopyPath(root: string, path: string): { hash: string; sha: string } {
  const refuse = (why: string) =>
    new CheckoutError(
      `refusing to touch ${path}: ${why} (copies live in ${root}/local/<hash>/<sha>)`,
    );
  if (typeof path !== "string" || path === "" || path.includes("\0")) throw refuse("not a path");
  const base = resolve(root, LOCAL_COPIES_DIR);
  if (resolve(path) !== path) throw refuse("not a plain absolute path");
  const rel = relative(base, path);
  if (rel === "" || rel.startsWith("..") || resolve(base, rel) !== path) {
    throw refuse("outside the copies folder");
  }
  const parts = rel.split(sep);
  const [hash, sha] = parts;
  if (parts.length !== 2 || !hash || !sha || !HASH.test(hash) || !SHA.test(sha)) {
    throw refuse("not a copy folder");
  }
  for (const p of [base, join(base, hash), path]) {
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink() || !st.isDirectory()) throw refuse("a link or file on the way");
    } catch (e) {
      if (e instanceof CheckoutError) throw e;
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw refuse("unreadable");
    }
  }
  return { hash, sha };
}

/** Every path under `dir` with type, mode, size and mtime (and a link's target), hashed. */
export function fingerprintTree(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p, { bigint: true });
      const kind = st.isSymbolicLink() ? "l" : st.isDirectory() ? "d" : st.isFile() ? "f" : "o";
      const extra = kind === "l" ? readlinkSync(p) : "";
      h.update(
        `${relative(dir, p)}\0${kind}\0${st.mode}\0${kind === "f" ? st.size : 0}\0${st.mtimeNs}\0${extra}\n`,
      );
      if (kind === "d") walk(p);
    }
  };
  walk(dir);
  return h.digest("hex");
}

export interface LocalCopiesOptions {
  /** The checkouts root (`<dir of the Axiom DB>/review/repos`). */
  root: string;
  gitBin?: string;
  tarBin?: string;
  timeoutMs?: number;
  now?: () => Date;
}

interface Meta {
  repo: string;
  sha: string;
  fingerprint: string;
}

export class LocalCopies {
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly now: () => Date;
  private readonly timeoutMs: number;

  constructor(private readonly o: LocalCopiesOptions) {
    this.now = o.now ?? (() => new Date());
    this.timeoutMs = o.timeoutMs ?? GIT_TIMEOUT_MS;
  }

  get root(): string {
    return this.o.root;
  }

  /** Where the copy of `sha` in `repo` lives (or would). */
  copyPath(repo: string, sha: string): string {
    return join(this.o.root, LOCAL_COPIES_DIR, repoHash(repo), sha.toLowerCase());
  }

  private marker(copy: string): string {
    return join(dirname(copy), `.used-${copy.split(sep).pop()}`);
  }

  private metaFile(copy: string): string {
    return join(dirname(copy), `.meta-${copy.split(sep).pop()}.json`);
  }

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

  /** The copy of `sha` (a commit, a snapshot commit too), exported once and then reused. */
  ensure(repo: string, sha: string): Promise<string> {
    if (!SHA.test(sha.toLowerCase())) throw new CheckoutError("not a commit id");
    const copy = this.copyPath(repo, sha);
    return this.locked(copy, async () => {
      const made = await this.ensureLocked(repo, sha.toLowerCase(), copy);
      await this.prune();
      return made;
    });
  }

  private async ensureLocked(repo: string, sha: string, copy: string): Promise<string> {
    const holder = dirname(copy);
    mkdirSync(holder, { recursive: true });
    if (existsSync(copy) && this.readMeta(copy)) {
      this.touch(copy);
      return copy;
    }
    // A copy without its meta file is a crash between the two steps: start again.
    this.remove(copy);
    const tmp = mkdtempSync(join(holder, ".tmp-"));
    try {
      await this.extract(repo, sha, tmp);
      renameSync(tmp, copy);
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      throw e instanceof CheckoutError
        ? e
        : new CheckoutError(`cannot copy ${sha.slice(0, 10)}: ${(e as Error).message}`);
    }
    const meta: Meta = { repo, sha, fingerprint: fingerprintTree(copy) };
    const file = this.metaFile(copy);
    writeFileSync(`${file}.tmp`, JSON.stringify(meta));
    renameSync(`${file}.tmp`, file);
    this.touch(copy);
    return copy;
  }

  /** `git -C <repo> archive <sha> | tar -x -C <dir>`, two processes, no shell. */
  private extract(repo: string, sha: string, dir: string): Promise<void> {
    return new Promise((done, fail) => {
      const git = spawn(this.o.gitBin ?? "git", ["-C", repo, "archive", "--format=tar", sha], {
        cwd: scratchDir(),
        env: gitEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const tar = spawn(
        this.o.tarBin ?? "tar",
        ["-x", "-C", dir, "--no-same-owner", "--no-same-permissions"],
        { cwd: scratchDir(), stdio: ["pipe", "ignore", "pipe"] },
      );
      let gitErr = "";
      let tarErr = "";
      let gitCode: number | null | undefined;
      let tarCode: number | null | undefined;
      let settled = false;
      const finish = (e?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (e) {
          git.kill("SIGKILL");
          tar.kill("SIGKILL");
          fail(e);
        } else done();
      };
      const timer = setTimeout(
        () => finish(new CheckoutError(`git archive timed out after ${this.timeoutMs / 1000} s`)),
        this.timeoutMs,
      );
      const check = () => {
        if (gitCode === undefined || tarCode === undefined) return;
        if (gitCode !== 0) {
          finish(
            new CheckoutError(
              `git archive failed (${gitCode}): ${gitErr.trim().split("\n").slice(-3).join(" ")}`,
            ),
          );
        } else if (tarCode !== 0) {
          finish(
            new CheckoutError(
              `tar failed (${tarCode}): ${tarErr.trim().split("\n").slice(-3).join(" ")}`,
            ),
          );
        } else finish();
      };
      git.stderr.on("data", (d: Buffer) => {
        gitErr = (gitErr + d.toString()).slice(-4000);
      });
      tar.stderr.on("data", (d: Buffer) => {
        tarErr = (tarErr + d.toString()).slice(-4000);
      });
      git.on("error", (e) => finish(new CheckoutError(`cannot run git: ${e.message}`)));
      tar.on("error", (e) => finish(new CheckoutError(`cannot run tar: ${e.message}`)));
      tar.stdin.on("error", () => {});
      git.stdout.pipe(tar.stdin);
      git.on("close", (c) => {
        gitCode = c;
        check();
      });
      tar.on("close", (c) => {
        tarCode = c;
        check();
      });
    });
  }

  private readMeta(copy: string): Meta | null {
    try {
      const m = JSON.parse(readFileSync(this.metaFile(copy), "utf8")) as Meta;
      return typeof m.fingerprint === "string" && typeof m.repo === "string" && SHA.test(m.sha)
        ? m
        : null;
    } catch {
      return null;
    }
  }

  private touch(copy: string): void {
    const m = this.marker(copy);
    const when = this.now();
    try {
      writeFileSync(m, "");
      utimesSync(m, when, when);
    } catch {}
  }

  /** Deletes one copy and its two side files. Only through the guard. */
  private remove(copy: string): void {
    assertCopyPath(this.o.root, copy);
    rmSync(copy, { recursive: true, force: true });
    rmSync(this.marker(copy), { force: true });
    rmSync(this.metaFile(copy), { force: true });
  }

  /** Deletes a copy (tests, and the clean-check). Refuses anything that is not a copy folder. */
  discard(copy: string): void {
    this.remove(copy);
  }

  /**
   * After a T3 answer: true when the copy was changed (and has been replaced by a fresh export).
   * Never runs git in the copy, and only ever deletes inside `local/<hash>/<sha>`: the path goes
   * through {@link assertCopyPath} first, so the owner's worktree cannot be reset from here.
   */
  async cleanCheck(copy: string): Promise<boolean> {
    assertCopyPath(this.o.root, copy);
    return this.locked(copy, async () => {
      const meta = this.readMeta(copy);
      if (meta) {
        try {
          if (fingerprintTree(copy) === meta.fingerprint) return false;
        } catch {}
      }
      this.remove(copy);
      // Put the clean copy back so the thread's next turn finds it; if that fails, `ensure` retries.
      if (meta) await this.ensureLocked(meta.repo, meta.sha, copy).catch(() => {});
      return true;
    });
  }

  /** Removes copies not used for two days and the junk of crashed exports. */
  async prune(): Promise<number> {
    const base = join(this.o.root, LOCAL_COPIES_DIR);
    const cutoff = this.now().getTime() - CHECKOUT_PRUNE_MS;
    let removed = 0;
    let holders: string[];
    try {
      holders = readdirSync(base);
    } catch {
      return 0;
    }
    for (const hash of holders) {
      if (!HASH.test(hash)) continue;
      const holder = join(base, hash);
      let names: string[];
      try {
        if (!lstatSync(holder).isDirectory()) continue;
        names = readdirSync(holder);
      } catch {
        continue;
      }
      for (const name of names) {
        const p = join(holder, name);
        if (name.startsWith(".tmp-")) {
          try {
            if (this.now().getTime() - statSync(p).mtimeMs > TMP_MAX_AGE_MS) {
              rmSync(p, { recursive: true, force: true });
            }
          } catch {}
          continue;
        }
        if (!SHA.test(name)) continue;
        let used: number;
        try {
          used = statSync(this.marker(p)).mtimeMs;
        } catch {
          try {
            used = statSync(p).mtimeMs;
          } catch {
            continue;
          }
        }
        if (used >= cutoff) continue;
        await this.locked(p, async () => this.remove(p));
        removed++;
      }
    }
    return removed;
  }
}
