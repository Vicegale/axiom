import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildSnapshot,
  LocalPlatform,
  parseNumstat,
  parseRaw,
  parseStatusPaths,
  readBlobText,
  splitPatches,
  statusToken,
} from "./local.js";
import {
  dirtyWorktree,
  fingerprint,
  git,
  type LocalFixture,
  makeLocalFixture,
  put,
} from "./local-fixture.js";
import {
  defaultBase,
  type FullLocalTarget,
  listBranches,
  NOT_A_REPO,
  parseWorktrees,
  pathInfo,
  repoInfo,
  resolveLocalTarget,
  worktreesOf,
} from "./local-repo.js";

let root: string;
let dir: string;
let fx: LocalFixture;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  // The machine's own git config must not shape the fixtures or the output Axiom parses.
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]) saved[k] = process.env[k];
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  root = realpathSync(mkdtempSync(join(tmpdir(), "axiom-local-")));
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "t-"));
  fx = makeLocalFixture(dir);
});

async function target(path: string, branch: string | null, base: string | null) {
  return resolveLocalTarget({ id: "", platform: "local", repo: path, branch, base });
}
async function platform(branch: string, base = "main", uncommitted = false, repo = fx.repo) {
  return new LocalPlatform((await target(repo, branch, base)) as FullLocalTarget, { uncommitted });
}

describe("parsers", () => {
  it("reads raw, numstat and patches with renames and binaries", () => {
    expect(
      parseRaw(
        ":100644 100644 a b M\0x.ts\0:100644 100644 a b R097\0old.ts\0new.ts\0:000000 100644 0 b A\0n\0",
      ),
    ).toEqual([
      { status: "modified", path: "x.ts", previousPath: null },
      { status: "renamed", path: "new.ts", previousPath: "old.ts" },
      { status: "added", path: "n", previousPath: null },
    ]);
    expect(parseNumstat("3\t1\tx.ts\0-\t-\tbin\0 0\t0\t\0old\0new\0".replace(" 0", "0"))).toEqual([
      { path: "x.ts", additions: 3, deletions: 1 },
      { path: "bin", additions: 0, deletions: 0 },
      { path: "new", additions: 0, deletions: 0 },
    ]);
    expect(
      splitPatches(
        "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/bin b/bin\nBinary files a/bin and b/bin differ\n",
      ),
    ).toEqual(["@@ -1 +1 @@\n-a\n+b", null]);
    expect(splitPatches("")).toEqual([]);
  });

  it("reads status paths, spaces included", () => {
    const out = [
      "1 .M N... 100644 100644 100644 aaa bbb src/with space.ts",
      "2 R. N... 100644 100644 100644 aaa bbb R100 new.ts",
      "old.ts",
      "u UU N... 1 2 3 4 aaa bbb ccc conflict.ts",
      "? untracked.txt",
      "",
    ].join("\0");
    expect(parseStatusPaths(out)).toEqual([
      "src/with space.ts",
      "new.ts",
      "conflict.ts",
      "untracked.txt",
    ]);
  });

  it("reads git's worktree list", () => {
    const out =
      "worktree /a\0HEAD abc\0branch refs/heads/main\0\0worktree /b\0HEAD def\0detached\0\0worktree /c\0prunable gone\0branch refs/heads/x\0\0";
    expect(parseWorktrees(out)).toEqual([
      { path: "/a", head: "abc", branch: "main", bare: false, prunable: false },
      { path: "/b", head: "def", branch: null, bare: false, prunable: false },
      { path: "/c", head: null, branch: "x", bare: false, prunable: true },
    ]);
  });
});

describe("finding the repo", () => {
  it("takes any folder of the repo or of a worktree to the main worktree", async () => {
    mkdirSync(join(fx.wt, "src"), { recursive: true });
    for (const p of [fx.repo, join(fx.repo, "src"), fx.wt, join(fx.wt, "src")]) {
      expect((await worktreesOf(p))[0]?.path, p).toBe(fx.repo);
    }
  });

  it("says Not a git repo on this machine for anything else", async () => {
    mkdirSync(join(dir, "plain"));
    for (const p of [join(dir, "plain"), join(dir, "missing"), "relative/path"]) {
      await expect(worktreesOf(p), p).rejects.toThrow(NOT_A_REPO);
    }
  });

  it("lists branches newest first with tips and the worktrees that have them", async () => {
    const info = await repoInfo(fx.wt);
    expect(info.repo).toBe(fx.repo);
    expect(info.name).toBe("app");
    expect(info.branches.map((b) => b.name).sort()).toEqual(["clash", "feat", "idle", "main"]);
    const by = Object.fromEntries(info.branches.map((b) => [b.name, b]));
    expect(by.main?.worktree).toBe(fx.repo);
    expect(by.feat?.worktree).toBe(fx.wt);
    expect(by.idle?.worktree).toBeNull();
    expect(by.clash?.worktree).toBeNull();
    expect(by.feat?.tip).toBe(git(fx.repo, "rev-parse", "feat"));
    expect(by.main?.tip).toBe(git(fx.repo, "rev-parse", "main"));
    expect(by.main?.committedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
  });

  it("sorts by the newest commit first", async () => {
    const at = (branch: string, date: string) => {
      git(fx.repo, "checkout", "-q", "-b", branch, "main");
      execFileSync("git", ["commit", "--allow-empty", "-qm", branch], {
        cwd: fx.repo,
        env: {
          ...process.env,
          GIT_COMMITTER_DATE: date,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
      });
      git(fx.repo, "checkout", "-q", "main");
    };
    at("newest", "2099-01-01T00:00:00Z");
    at("oldest", "2001-01-01T00:00:00Z");
    const names = (await repoInfo(fx.repo)).branches.map((b) => b.name);
    expect(names[0]).toBe("newest");
    expect(names.at(-1)).toBe("oldest");
  });

  it("follows a branch to the worktree that has it now", async () => {
    git(fx.wt, "checkout", "-q", "--detach");
    const wt2 = join(dir, "wt-two");
    git(fx.repo, "worktree", "add", "-q", wt2, "feat");
    const branches = await listBranches(fx.repo, await worktreesOf(fx.repo));
    expect(branches.find((b) => b.name === "feat")?.worktree).toBe(wt2);
    git(fx.repo, "worktree", "remove", "--force", wt2);
    const after = await listBranches(fx.repo, await worktreesOf(fx.repo));
    expect(after.find((b) => b.name === "feat")?.worktree).toBeNull();
  });
});

describe("default base", () => {
  it("is origin/HEAD when there is one", async () => {
    git(fx.repo, "branch", "develop", "main");
    git(fx.repo, "push", "-q", "origin", "develop");
    git(fx.repo, "remote", "set-head", "origin", "develop");
    expect((await repoInfo(fx.repo)).defaultBase).toBe("develop");
  });

  it("is the remote's HEAD branch even with no local copy of it", async () => {
    git(fx.repo, "branch", "develop", "main");
    git(fx.repo, "push", "-q", "origin", "develop");
    git(fx.repo, "remote", "set-head", "origin", "develop");
    git(fx.repo, "branch", "-q", "-D", "develop");
    expect((await repoInfo(fx.repo)).defaultBase).toBe("develop");
    expect((await target(fx.repo, "feat", null)).base).toBe("develop");
  });

  it("falls back to main, then master, then the main worktree's branch", async () => {
    expect(await defaultBase(fx.repo, await worktreesOf(fx.repo))).toBe("main");
    const other = join(dir, "other");
    mkdirSync(other);
    git(other, "init", "-q", "-b", "master");
    put(other, "x", "x\n");
    git(other, "add", "-A");
    git(other, "commit", "-qm", "x");
    expect((await repoInfo(other)).defaultBase).toBe("master");
    git(other, "branch", "-m", "trunk");
    expect((await repoInfo(other)).defaultBase).toBe("trunk");
  });

  it("is null for a repo with no commits", async () => {
    const empty = join(dir, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q", "-b", "main");
    const info = await repoInfo(empty);
    expect(info.defaultBase).toBeNull();
    expect(info.branches).toEqual([]);
  });
});

describe("ids", () => {
  it("resolves short forms to the full id", async () => {
    const a = await target(join(fx.repo, "src"), "feat", null);
    expect(a.id).toBe(`local:${fx.repo}:feat...main`);
    const b = await target(fx.wt, null, null);
    expect(b).toMatchObject({ repo: fx.repo, branch: "feat", base: "main" });
    const c = await target(fx.repo, null, null);
    expect(c.id).toBe(`local:${fx.repo}:main...main`);
    const d = await target(fx.wt, "idle", "clash");
    expect(d.id).toBe(`local:${fx.repo}:idle...clash`);
  });

  it("rejects a path with no branch checked out and a non-repo", async () => {
    git(fx.wt, "checkout", "-q", "--detach");
    await expect(target(fx.wt, null, null)).rejects.toThrow(/No branch is checked out/);
    await expect(target(join(dir, "nowhere"), null, null)).rejects.toThrow(NOT_A_REPO);
  });

  it("describes paths for the tracker's links", async () => {
    expect(await pathInfo(fx.repo)).toEqual({
      path: fx.repo,
      repo: fx.repo,
      worktree: fx.repo,
      linked: false,
      branch: "main",
    });
    expect(await pathInfo(fx.wt)).toEqual({
      path: fx.wt,
      repo: fx.repo,
      worktree: fx.wt,
      linked: true,
      branch: "feat",
    });
    expect(await pathInfo(join(dir, "missing"))).toEqual({
      path: join(dir, "missing"),
      repo: null,
      worktree: null,
      linked: false,
      branch: null,
    });
    git(fx.wt, "checkout", "-q", "--detach");
    expect((await pathInfo(fx.wt)).branch).toBeNull();
  });
});

describe("the real and effective diff", () => {
  it("lists what a PR would, with statuses, counts, renames, copies and binaries", async () => {
    const p = await platform("feat");
    const d = await p.details();
    expect(d).toMatchObject({
      id: `local:${fx.repo}:feat...main`,
      platform: "local",
      repo: fx.repo,
      repoName: "app",
      branch: "feat",
      base: "main",
      defaultBase: "main",
      worktree: fx.wt,
      tipSha: git(fx.repo, "rev-parse", "feat"),
      headSha: git(fx.repo, "rev-parse", "feat"),
      baseSha: git(fx.repo, "rev-parse", "main"),
      uncommitted: { available: true, on: false, hasChanges: false },
    });
    const real = await p.realDiff(d);
    expect(real.baseSha).toBe(git(fx.repo, "merge-base", "main", "feat"));
    const by = Object.fromEntries(real.files.map((f) => [f.path, f]));
    expect(Object.keys(by).sort()).toEqual([
      "README.md",
      "keep.txt",
      "logo.bin",
      "src/a-copy.ts",
      "src/a.ts",
      "src/new.ts",
    ]);
    expect(by["src/a.ts"]).toMatchObject({ status: "modified", additions: 2, deletions: 2 });
    expect(by["src/a.ts"]?.patch).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@/);
    expect(by["src/a.ts"]?.patch).toContain("+feat line 3");
    expect(by["src/a.ts"]?.patch).not.toMatch(/\n$/);
    expect(by["src/new.ts"]).toMatchObject({
      status: "renamed",
      previousPath: "src/old.ts",
      additions: 1,
      deletions: 1,
    });
    expect(by["keep.txt"]).toMatchObject({ status: "deleted", additions: 0, deletions: 1 });
    expect(by["logo.bin"]).toMatchObject({
      status: "added",
      additions: 0,
      deletions: 0,
      patch: null,
    });
    expect(by["src/a-copy.ts"]).toMatchObject({ status: "copied", previousPath: "src/a.ts" });
    expect(real.truncated).toBe(false);
    expect(by["README.md"]?.uncommitted).toBeUndefined();
  });

  it("shows the test merge: what main already has drops out", async () => {
    const p = await platform("feat");
    const d = await p.details();
    const eff = await p.effectiveDiff(d);
    expect(eff.ok).toBe(true);
    if (!eff.ok) return;
    expect(eff.effectiveBase).toBe(d.baseSha);
    expect(eff.diff.baseSha).toBe(d.baseSha);
    const paths = eff.diff.files.map((f) => f.path).sort();
    // main made the same README edit, so the merge changes nothing there.
    expect(paths).not.toContain("README.md");
    expect(paths).toContain("src/a.ts");
    // main's own change to a.ts is context in neither file list nor counts.
    const a = eff.diff.files.find((f) => f.path === "src/a.ts");
    expect(a?.patch).not.toContain("main line 18");
  });

  it("falls back with the reason when the branch conflicts with the base", async () => {
    const p = await platform("clash");
    const d = await p.details();
    expect(await p.effectiveDiff(d)).toEqual({
      ok: false,
      reason: "the branch conflicts with main",
    });
    const real = await p.realDiff(d);
    expect(real.files.map((f) => f.path)).toEqual(["src/a.ts"]);
  });

  it("compares with another base", async () => {
    const p = await platform("feat", "clash");
    const d = await p.details();
    expect(d.base).toBe("clash");
    expect(d.baseSha).toBe(git(fx.repo, "rev-parse", "clash"));
    expect((await p.realDiff(d)).files.length).toBeGreaterThan(0);
  });

  it("explains an unknown branch and an unknown base", async () => {
    const t = await target(fx.repo, "feat", "main");
    await expect(new LocalPlatform({ ...t, branch: "nope" }).details()).rejects.toThrow(
      /No branch named nope in app/,
    );
    await expect(new LocalPlatform({ ...t, base: "nope" }).details()).rejects.toThrow(
      /No branch named nope in app/,
    );
  });

  it("says when the branch shares no history with the base", async () => {
    git(fx.repo, "checkout", "-q", "--orphan", "lonely");
    git(fx.repo, "rm", "-rfq", ".");
    put(fx.repo, "z.txt", "z\n");
    git(fx.repo, "add", "-A");
    git(fx.repo, "commit", "-qm", "lonely");
    git(fx.repo, "checkout", "-q", "main");
    const p = await platform("lonely");
    const d = await p.details();
    expect(await p.effectiveDiff(d)).toEqual({
      ok: false,
      reason: "the branch shares no history with main",
    });
    await expect(p.realDiff(d)).rejects.toThrow(/shares no history/);
  });

  it("reads a branch checked out nowhere, with no uncommitted changes to offer", async () => {
    const p = await platform("idle", "main", true);
    const d = await p.details();
    expect(d.worktree).toBeNull();
    expect(d.uncommitted).toEqual({ available: false, on: false, hasChanges: false });
    expect(d.headSha).toBe(d.tipSha);
    expect((await p.head()).token).toBe(d.tipSha);
  });
});

describe("file text", () => {
  it("reads a file at a commit, with null for what is not there", async () => {
    const p = await platform("feat");
    const feat = git(fx.repo, "rev-parse", "feat");
    expect(await p.fileText("src/new.ts", feat)).toContain("renamed line 6");
    expect(await p.fileText("src/old.ts", feat)).toBeNull();
    expect(await p.fileText("src/old.ts", git(fx.repo, "rev-parse", "main"))).toContain(
      "old line 6",
    );
    expect(await p.fileText("src", feat)).toBeNull();
    expect(await p.fileText("../README.md", feat)).toBeNull();
    expect(await p.fileText("./README.md", feat)).toBeNull();
    expect(await p.fileText("nope/x.ts", feat)).toBeNull();
    expect(await p.fileText("a\nb", feat)).toBeNull();
    expect(await p.fileText("README.md", "f".repeat(40))).toBeNull();
    await expect(p.fileText("README.md", "--help")).rejects.toThrow(/commit id/);
  });

  it("refuses a file over 1,000,000 characters", async () => {
    put(fx.repo, "big.txt", "x".repeat(1_000_001));
    git(fx.repo, "add", "big.txt");
    git(fx.repo, "commit", "-qm", "big");
    put(fx.repo, "ok.txt", "x".repeat(1_000_000));
    git(fx.repo, "add", "ok.txt");
    git(fx.repo, "commit", "-qm", "ok");
    const sha = git(fx.repo, "rev-parse", "HEAD");
    await expect(readBlobText(fx.repo, "big.txt", sha)).rejects.toMatchObject({
      kind: "too-large",
    });
    expect((await readBlobText(fx.repo, "ok.txt", sha))?.length).toBe(1_000_000);
  });
});

describe("uncommitted changes", () => {
  it("builds a snapshot commit of staged, unstaged and untracked files, never the ignored", async () => {
    dirtyWorktree(fx.wt);
    const p = await platform("feat", "main", true);
    const d = await p.details();
    expect(d.uncommitted).toEqual({ available: true, on: true, hasChanges: true });
    expect(d.headSha).not.toBe(d.tipSha);
    expect(git(fx.repo, "rev-parse", `${d.headSha}^`)).toBe(d.tipSha);
    expect(git(fx.repo, "cat-file", "-t", d.headSha)).toBe("commit");
    const names = git(fx.repo, "ls-tree", "-r", "--name-only", d.headSha).split("\n");
    expect(names).toContain("staged.txt");
    expect(names).toContain("untracked/new.txt");
    expect(names).not.toContain("ignored.log");
    expect(await p.fileText("untracked/new.txt", d.headSha)).toBe("untracked\n");
    expect(await p.fileText("src/a.ts", d.headSha)).toContain("unstaged line 15");
    // Not a branch, not a stash.
    expect(git(fx.repo, "branch", "--contains", d.headSha)).toBe("");
    expect(git(fx.repo, "stash", "list")).toBe("");

    const real = await p.realDiff(d);
    const by = Object.fromEntries(real.files.map((f) => [f.path, f]));
    expect(by["staged.txt"]).toMatchObject({ status: "added", uncommitted: true });
    expect(by["untracked/new.txt"]).toMatchObject({ status: "added", uncommitted: true });
    expect(by["src/a.ts"]).toMatchObject({ uncommitted: true });
    expect(by["src/a.ts"]?.patch).toContain("+unstaged line 15");
    expect(by["src/new.ts"]).toMatchObject({ uncommitted: false });
    expect(by["README.md"]).toMatchObject({ uncommitted: false });
    expect(by["logo.bin"]).toMatchObject({ uncommitted: false });

    const eff = await p.effectiveDiff(d);
    expect(eff.ok).toBe(true);
    if (eff.ok) {
      const e = Object.fromEntries(eff.diff.files.map((f) => [f.path, f]));
      expect(e["staged.txt"]?.uncommitted).toBe(true);
      expect(e["src/new.ts"]?.uncommitted).toBe(false);
    }
  });

  it("marks an uncommitted deletion and an uncommitted rename", async () => {
    rmSync(join(fx.wt, "src/a-copy.ts"));
    git(fx.wt, "mv", "src/new.ts", "src/newer.ts");
    const p = await platform("feat", "main", true);
    const d = await p.details();
    const by = Object.fromEntries((await p.realDiff(d)).files.map((f) => [f.path, f]));
    expect(by["src/a-copy.ts"]).toBeUndefined();
    expect(by["src/newer.ts"]).toMatchObject({
      status: "renamed",
      previousPath: "src/old.ts",
      uncommitted: true,
    });
    expect(by["src/new.ts"]).toBeUndefined();
  });

  it("gives the same snapshot for the same worktree, and a new one when it changes", async () => {
    dirtyWorktree(fx.wt);
    const p = await platform("feat", "main", true);
    const one = await p.details();
    const two = await p.details();
    expect(two.headSha).toBe(one.headSha);
    expect(two.headToken).toBe(one.headToken);
    put(fx.wt, "untracked/new.txt", "changed\n");
    const three = await p.details();
    expect(three.headSha).not.toBe(one.headSha);
  });

  it("is the tip itself when the worktree is clean", async () => {
    const p = await platform("feat", "main", true);
    const d = await p.details();
    expect(d.uncommitted).toEqual({ available: true, on: true, hasChanges: false });
    expect(d.headSha).toBe(d.tipSha);
    const files = (await p.realDiff(d)).files;
    expect(files.every((f) => f.uncommitted === false)).toBe(true);
  });

  it("follows the branch when it moves to another worktree", async () => {
    git(fx.wt, "checkout", "-q", "--detach");
    const wt2 = join(dir, "wt-two");
    git(fx.repo, "worktree", "add", "-q", wt2, "feat");
    put(wt2, "only-in-two.txt", "two\n");
    const d = await (await platform("feat", "main", true)).details();
    expect(d.worktree).toBe(wt2);
    expect(d.uncommitted.hasChanges).toBe(true);
    const names = git(fx.repo, "ls-tree", "-r", "--name-only", d.headSha).split("\n");
    expect(names).toContain("only-in-two.txt");
  });

  it("builds no snapshot for the head check, and its token moves with the worktree", async () => {
    const p = await platform("feat", "main", true);
    const before = await p.head();
    const objects = () => git(fx.repo, "count-objects", "-v");
    const count = objects();
    expect((await p.head()).token).toBe(before.token);
    expect(objects()).toBe(count);
    expect(before.headSha).toBe(git(fx.repo, "rev-parse", "feat"));
    expect(before.token).toMatch(/^[0-9a-f]{40}\+[0-9a-f]{16}$/);
    put(fx.wt, "new.txt", "1\n");
    const added = (await p.head()).token;
    expect(added).not.toBe(before.token);
    // Editing a file that is already modified changes no status line, but still moves the token.
    put(fx.wt, "new.txt", "22\n");
    expect((await p.head()).token).not.toBe(added);
    // With the switch off the token is the tip.
    const off = await platform("feat", "main", false);
    expect((await off.head()).token).toBe(before.headSha);
    git(fx.repo, "branch", "-f", "idle", "main");
    expect((await (await platform("idle", "main", true)).head()).token).toBe(
      git(fx.repo, "rev-parse", "idle"),
    );
  });

  it("matches the details' token while nothing changes", async () => {
    dirtyWorktree(fx.wt);
    const p = await platform("feat", "main", true);
    expect((await p.details()).headToken).toBe((await p.head()).token);
  });

  it("deletes its temporary index", async () => {
    dirtyWorktree(fx.wt);
    const tmp = join(dir, "tmp-root");
    mkdirSync(tmp);
    const tip = git(fx.repo, "rev-parse", "feat");
    const snap = await buildSnapshot(fx.wt, tip, { tmpRoot: tmp });
    expect(snap.hasChanges).toBe(true);
    expect(readdirSync(tmp)).toEqual([]);
    await expect(buildSnapshot(fx.wt, "f".repeat(40), { tmpRoot: tmp })).rejects.toThrow();
    expect(readdirSync(tmp)).toEqual([]);
    expect(await statusToken(fx.wt)).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("the owner's repo is never changed", () => {
  it("notices when something does change (the check itself works)", () => {
    dirtyWorktree(fx.wt);
    const base = fingerprint(fx.repo, [fx.wt]);
    const differs = (what: string) => expect(fingerprint(fx.repo, [fx.wt]), what).not.toEqual(base);
    git(fx.wt, "add", "untracked/new.txt");
    differs("index");
    git(fx.wt, "reset", "-q", "untracked/new.txt");
    expect(fingerprint(fx.repo, [fx.wt])).not.toEqual(base);
  });

  it("leaves index, files, status, refs, stash and the git dir as they were, after every kind of read", async () => {
    dirtyWorktree(fx.wt);
    put(fx.repo, "scratch.txt", "main worktree edit\n");
    const before = fingerprint(fx.repo, [fx.wt]);
    const same = (what: string) => expect(fingerprint(fx.repo, [fx.wt]), what).toEqual(before);

    await repoInfo(fx.wt);
    same("repo info");
    await pathInfo(fx.wt);
    same("path info");
    for (const [branch, base, unc] of [
      ["feat", "main", false],
      ["feat", "main", true],
      ["clash", "main", true],
      ["idle", "main", true],
      ["main", "main", true],
    ] as const) {
      const p = await platform(branch, base, unc);
      const d = await p.details();
      same(`${branch} details uncommitted=${unc}`);
      await p.realDiff(d);
      same(`${branch} real diff`);
      await p.effectiveDiff(d);
      same(`${branch} effective diff`);
      await p.fileText("src/a.ts", d.headSha);
      same(`${branch} file text`);
      await p.head();
      same(`${branch} head`);
    }
  });
});
