import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { git } from "./test-repo.js";

/** Git without the machine's own config, like the other review test repos. */
export { git };

const lines = (n: number, tag: string) =>
  `${Array.from({ length: n }, (_, i) => `${tag} line ${i + 1}`).join("\n")}\n`;

export function put(dir: string, path: string, text: string | Buffer): void {
  const file = join(dir, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

export interface LocalFixture {
  /** The main worktree, on `main`. */
  repo: string;
  /** A linked worktree with `feat` checked out. */
  wt: string;
  /** Where the bare "origin" is. */
  origin: string;
}

/**
 * A repo with: `main` (moved on after `feat` left it), `feat` (an edit, a rename, a copy, a
 * deletion, a binary, and a README edit that `main` also made), `clash` (conflicts with `main`)
 * and `idle` (checked out nowhere). `feat` is checked out in the linked worktree `wt`.
 */
export function makeLocalFixture(dir: string): LocalFixture {
  const repo = join(dir, "app");
  const wt = join(dir, "wt-feat");
  const origin = join(dir, "origin.git");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  put(repo, ".gitignore", "ignored.log\n");
  put(repo, "README.md", "# App\nintro\nend\n");
  put(repo, "src/a.ts", lines(20, "a"));
  put(repo, "src/old.ts", lines(12, "old"));
  put(repo, "keep.txt", "keep\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  const original = readFileSync(join(repo, "src/a.ts"), "utf8");

  git(repo, "checkout", "-qb", "feat");
  put(
    repo,
    "src/a.ts",
    original.replace("a line 3\n", "feat line 3\n").replace("a line 12\n", "feat line 12\n"),
  );
  put(repo, "README.md", "# App\nintro changed\nend\n");
  git(repo, "mv", "src/old.ts", "src/new.ts");
  put(repo, "src/new.ts", lines(12, "old").replace("old line 6\n", "renamed line 6\n"));
  put(repo, "src/a-copy.ts", original);
  put(repo, "logo.bin", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0, 255]));
  git(repo, "rm", "-q", "keep.txt");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "feat work");

  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-qb", "clash");
  put(repo, "src/a.ts", original.replace("a line 18\n", "clash line 18\n"));
  git(repo, "commit", "-qam", "clash work");
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "idle", "feat");
  put(repo, "src/a.ts", original.replace("a line 18\n", "main line 18\n"));
  put(repo, "README.md", "# App\nintro changed\nend\n");
  put(repo, "main-only.txt", "main moved on\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "main moves on");

  git(dir, "clone", "-q", "--bare", repo, origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "fetch", "-q", "origin");
  git(repo, "worktree", "add", "-q", wt, "feat");
  return { repo, wt, origin };
}

/** Staged, unstaged and untracked edits in `wt`, plus an ignored file. */
export function dirtyWorktree(wt: string): void {
  put(wt, "staged.txt", "staged\n");
  git(wt, "add", "staged.txt");
  const a = readFileSync(join(wt, "src/a.ts"), "utf8");
  put(wt, "src/a.ts", a.replace("a line 15\n", "unstaged line 15\n"));
  put(wt, "untracked/new.txt", "untracked\n");
  put(wt, "ignored.log", "noise\n");
}

function walk(dir: string, skip: (rel: string) => boolean, root = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const rel = relative(root, p);
    if (skip(rel)) continue;
    const st = statSync(p, { bigint: true });
    if (st.isDirectory()) out.push(...walk(p, skip, root));
    else {
      const body = createHash("sha1").update(readFileSync(p)).digest("hex");
      out.push(`${rel} ${st.size} ${st.mtimeNs} ${body}`);
    }
  }
  return out;
}

const sha = (s: string) => createHash("sha1").update(s).digest("hex");

/**
 * Everything the owner would notice: each worktree's files (content and mtime), each index file's
 * bytes, `git status`, every ref and HEAD, the stash, and every file of the git dir except the
 * object store (names, sizes, mtimes). Equal before and after means nothing was changed.
 */
export function fingerprint(repo: string, worktrees: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const noLocks = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  const g = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: noLocks, encoding: "utf8" });
  for (const d of [repo, ...worktrees]) {
    const index = g(d, "rev-parse", "--path-format=absolute", "--git-path", "index").trim();
    let bytes = "none";
    try {
      bytes = sha(readFileSync(index).toString("latin1"));
    } catch {}
    out[`index ${d}`] = bytes;
    out[`status ${d}`] = g(
      d,
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=all",
      "--branch",
    );
    out[`head ${d}`] = g(d, "rev-parse", "HEAD");
    out[`files ${d}`] = walk(d, (rel) => rel === ".git" || rel.startsWith(".git/")).join("\n");
  }
  out.refs = g(repo, "for-each-ref", "--format=%(refname) %(objectname)");
  out.stash = g(repo, "stash", "list");
  const common = g(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  out.gitdir = walk(common, (rel) => rel === "objects" || rel.startsWith("objects/")).join("\n");
  return out;
}
