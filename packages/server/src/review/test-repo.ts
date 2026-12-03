import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

export interface Fixture {
  /** The `file://` URL of the local bare "remote". */
  url: string;
  bare: string;
  /** The commit on `main`. */
  main: string;
  /** A commit reachable only from `refs/pull/12/head` (a PR head). */
  pr: string;
}

/** A local bare repo that stands in for the platform's remote: a `main` commit and a PR head ref. */
export function makeRemote(dir: string): Fixture {
  const work = join(dir, "work");
  const bare = join(dir, "remote.git");
  mkdirSync(join(work, "src"), { recursive: true });
  git(work, "init", "-q", "-b", "main");
  writeFileSync(join(work, "src", "a.ts"), "export const a = 1;\nexport const b = 2;\n");
  writeFileSync(join(work, "README.md"), "# Demo\n");
  git(work, "add", "-A");
  git(work, "commit", "-qm", "main");
  const main = git(work, "rev-parse", "HEAD");
  git(work, "checkout", "-qb", "pr");
  writeFileSync(
    join(work, "src", "a.ts"),
    "export const a = 1;\nexport const b = 3;\nexport const c = 4;\n",
  );
  git(work, "commit", "-qam", "pr change");
  const pr = git(work, "rev-parse", "HEAD");
  git(dir, "clone", "-q", "--bare", work, bare);
  git(bare, "update-ref", "refs/pull/12/head", pr);
  git(bare, "update-ref", "-d", "refs/heads/pr");
  git(bare, "symbolic-ref", "HEAD", "refs/heads/main");
  git(bare, "config", "uploadpack.allowFilter", "true");
  git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
  return { url: `file://${bare}`, bare, main, pr };
}

/**
 * A `git` wrapper that refuses to fetch a commit by id (the host does not allow it), so the
 * PR-head-ref fall-back is used; everything else goes to the real git.
 */
export function gitRefusingById(dir: string): string {
  const path = join(dir, "git-no-by-id");
  writeFileSync(
    path,
    `#!/bin/sh
if [ "$1" = fetch ]; then
  for a in "$@"; do case "$a" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) [ \${#a} -eq 40 ] && { echo "fatal: refusing by-id fetch" >&2; exit 128; };; esac; done
fi
exec git "$@"
`,
  );
  chmodSync(path, 0o755);
  return path;
}
