import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CHECKOUT_PRUNE_MS, CheckoutError, RepoCheckouts } from "./checkouts.js";
import { buildSnapshot } from "./local.js";
import {
  assertCopyPath,
  fingerprintTree,
  LOCAL_COPIES_DIR,
  LocalCopies,
  repoHash,
} from "./local-copies.js";
import {
  dirtyWorktree,
  fingerprint,
  git,
  type LocalFixture,
  makeLocalFixture,
} from "./local-fixture.js";

let root: string;
let dir: string;
let fx: LocalFixture;
let repos: string;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]) saved[k] = process.env[k];
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  root = realpathSync(mkdtempSync(join(tmpdir(), "axiom-copies-")));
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
  repos = join(dir, "review", "repos");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const tip = () => git(fx.repo, "rev-parse", "feat");
const read = (p: string) => readFileSync(p, "utf8");
const names = (p: string) => readdirSync(p).sort();

describe("LocalCopies.ensure", () => {
  it("exports the commit under local/<hash of the repo path>/<sha>, without .git or ignored files", async () => {
    const c = new LocalCopies({ root: repos });
    const sha = tip();
    const copy = await c.ensure(fx.repo, sha);
    expect(copy).toBe(join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo), sha));
    expect(read(join(copy, "src/a.ts"))).toContain("feat line 3");
    expect(existsSync(join(copy, ".git"))).toBe(false);
    expect(existsSync(join(copy, "keep.txt"))).toBe(false); // deleted on feat
    expect(existsSync(join(copy, "logo.bin"))).toBe(true);
    // Nothing half-made is left beside it.
    expect(
      names(join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo))).filter((n) => n.startsWith(".tmp-")),
    ).toEqual([]);
  });

  it("exports a snapshot commit: the uncommitted files are in the copy", async () => {
    dirtyWorktree(fx.wt);
    const snap = await buildSnapshot(fx.wt, tip());
    expect(snap.hasChanges).toBe(true);
    const copy = await new LocalCopies({ root: repos }).ensure(fx.repo, snap.sha);
    expect(read(join(copy, "src/a.ts"))).toContain("unstaged line 15");
    expect(read(join(copy, "staged.txt"))).toBe("staged\n");
    expect(read(join(copy, "untracked/new.txt"))).toBe("untracked\n");
    expect(existsSync(join(copy, "ignored.log"))).toBe(false);
  });

  it("makes a copy once per sha and reuses it (also for concurrent callers)", async () => {
    const c = new LocalCopies({ root: repos });
    const sha = tip();
    const [a, b] = await Promise.all([c.ensure(fx.repo, sha), c.ensure(fx.repo, sha)]);
    expect(a).toBe(b);
    // A marker the copy does not have in git: if the copy were exported again it would be gone.
    writeFileSync(join(a, "marker.txt"), "x");
    expect(await c.ensure(fx.repo, sha)).toBe(a);
    expect(existsSync(join(a, "marker.txt"))).toBe(true);
    // Another sha gets its own folder next to it.
    const other = await c.ensure(fx.repo, git(fx.repo, "rev-parse", "main"));
    expect(other).not.toBe(a);
    expect(
      names(join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo))).filter((n) =>
        /^[0-9a-f]{40}$/.test(n),
      ),
    ).toHaveLength(2);
  });

  it("fails cleanly, leaving no copy and no temporary folder, for a commit that is not there", async () => {
    const c = new LocalCopies({ root: repos });
    await expect(c.ensure(fx.repo, "0".repeat(40))).rejects.toBeInstanceOf(CheckoutError);
    const holder = join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo));
    expect(existsSync(holder) ? names(holder) : []).toEqual([]);
    expect(() => c.ensure(fx.repo, "../../etc")).toThrow(CheckoutError);
    await expect(c.ensure(join(dir, "nowhere"), tip())).rejects.toBeInstanceOf(CheckoutError);
  });

  it("never changes the owner's repo, worktrees, index or refs", async () => {
    dirtyWorktree(fx.wt);
    const before = fingerprint(fx.repo, [fx.wt]);
    const snap = await buildSnapshot(fx.wt, tip());
    // The snapshot adds only objects, which the fingerprint leaves out.
    const mid = fingerprint(fx.repo, [fx.wt]);
    expect(mid).toEqual(before);
    const c = new LocalCopies({ root: repos });
    await c.ensure(fx.repo, snap.sha);
    await c.ensure(fx.repo, tip());
    expect(fingerprint(fx.repo, [fx.wt])).toEqual(before);
  });
});

describe("LocalCopies.cleanCheck", () => {
  it("says false for an untouched copy and leaves it alone", async () => {
    const c = new LocalCopies({ root: repos });
    const copy = await c.ensure(fx.repo, tip());
    writeFileSync(join(copy, "..", "unrelated"), "x"); // beside the copy, not in it
    expect(await c.cleanCheck(copy)).toBe(false);
  });

  it.each([
    ["an edited file", (c: string) => writeFileSync(join(c, "src/a.ts"), "edited\n")],
    ["a new file", (c: string) => writeFileSync(join(c, "stray.txt"), "stray\n")],
    ["a new folder", (c: string) => mkdirSync(join(c, "newdir"))],
    ["a deleted file", (c: string) => rmSync(join(c, "README.md"))],
    ["a new .git", (c: string) => mkdirSync(join(c, ".git"))],
    ["a link", (c: string) => symlinkSync("/etc/hostname", join(c, "link"))],
    ["the whole copy gone", (c: string) => rmSync(c, { recursive: true, force: true })],
  ])("restores the copy after %s and says true", async (_what, damage) => {
    const c = new LocalCopies({ root: repos });
    const sha = tip();
    const copy = await c.ensure(fx.repo, sha);
    const clean = fingerprintTree(copy);
    damage(copy);
    expect(await c.cleanCheck(copy)).toBe(true);
    expect(fingerprintTree(copy)).toBe(clean);
    expect(await c.cleanCheck(copy)).toBe(false);
  });

  it("only ever deletes inside the copy: the owner's worktree is untouched by a dirty copy's reset", async () => {
    dirtyWorktree(fx.wt);
    const before = fingerprint(fx.repo, [fx.wt]);
    const c = new LocalCopies({ root: repos });
    const copy = await c.ensure(fx.repo, tip());
    writeFileSync(join(copy, "stray.txt"), "stray\n");
    await c.cleanCheck(copy);
    expect(fingerprint(fx.repo, [fx.wt])).toEqual(before);
  });
});

describe("assertCopyPath (the guard in front of every reset and delete)", () => {
  const sha = "a".repeat(40);
  const make = () => {
    const hash = repoHash(fx.repo);
    const copy = join(repos, LOCAL_COPIES_DIR, hash, sha);
    mkdirSync(copy, { recursive: true });
    return { hash, copy };
  };

  it("accepts exactly <root>/local/<hash>/<sha>", () => {
    const { hash, copy } = make();
    expect(assertCopyPath(repos, copy)).toEqual({ hash, sha });
    // A copy not made yet is still a valid place.
    expect(assertCopyPath(repos, join(repos, LOCAL_COPIES_DIR, hash, "b".repeat(40)))).toBeTruthy();
  });

  it("refuses the owner's worktree, repo and every other place outside review/repos/local/", () => {
    const { hash, copy } = make();
    for (const bad of [
      fx.wt,
      fx.repo,
      join(fx.wt, "src"),
      join(fx.repo, ".git"),
      dir,
      "/",
      repos,
      join(repos, LOCAL_COPIES_DIR),
      join(repos, LOCAL_COPIES_DIR, hash),
      join(copy, "src"),
      join(repos, "github-github.com-acme_app", sha), // a PR checkout
      join(repos, "github-github.com-acme_app", "repo.git"),
      join(repos, LOCAL_COPIES_DIR, "not-a-hash", sha),
      join(repos, LOCAL_COPIES_DIR, hash, "not-a-sha"),
      join(repos, LOCAL_COPIES_DIR, hash, sha, ".."),
      `${copy}/../../../../${fx.wt}`,
      join(repos, LOCAL_COPIES_DIR, "..", "x", sha),
      "",
      "relative/path",
      `${copy}\0`,
    ]) {
      expect(() => assertCopyPath(repos, bad), bad).toThrow(CheckoutError);
    }
  });

  it("refuses a copy folder that is a link (into the owner's worktree)", () => {
    const hash = repoHash(fx.repo);
    mkdirSync(join(repos, LOCAL_COPIES_DIR, hash), { recursive: true });
    const link = join(repos, LOCAL_COPIES_DIR, hash, sha);
    symlinkSync(fx.wt, link);
    expect(() => assertCopyPath(repos, link)).toThrow(/link/);
    // And a holder that is a link.
    const other = "c".repeat(16);
    symlinkSync(fx.repo, join(repos, LOCAL_COPIES_DIR, other));
    expect(() => assertCopyPath(repos, join(repos, LOCAL_COPIES_DIR, other, sha))).toThrow(/link/);
  });

  it("makes cleanCheck and discard refuse the owner's folders, deleting nothing", async () => {
    dirtyWorktree(fx.wt);
    const before = fingerprint(fx.repo, [fx.wt]);
    const c = new LocalCopies({ root: repos });
    for (const bad of [fx.wt, fx.repo, join(fx.wt, "src"), repos]) {
      await expect(c.cleanCheck(bad)).rejects.toBeInstanceOf(CheckoutError);
      expect(() => c.discard(bad)).toThrow(CheckoutError);
    }
    expect(fingerprint(fx.repo, [fx.wt])).toEqual(before);
    expect(existsSync(join(fx.wt, "staged.txt"))).toBe(true);
  });
});

describe("pruning", () => {
  const age = (p: string, ms: number) => {
    const t = new Date(Date.now() - ms);
    utimesSync(p, t, t);
  };

  it("removes copies unused for two days, keeps the others, and leaves the PR checkouts' prune out of local/", async () => {
    const c = new LocalCopies({ root: repos });
    const oldSha = git(fx.repo, "rev-parse", "main");
    const old = await c.ensure(fx.repo, oldSha);
    const fresh = await c.ensure(fx.repo, tip());
    const holder = join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo));
    age(join(holder, `.used-${oldSha}`), CHECKOUT_PRUNE_MS + 60_000);
    age(join(holder, `.used-${tip()}`), CHECKOUT_PRUNE_MS - 60_000);

    // The PR checkouts' prune must not treat local/<hash> as a worktree.
    const pr = new RepoCheckouts({ root: repos });
    expect(await pr.prune()).toBe(0);
    expect(existsSync(old)).toBe(true);

    expect(await c.prune()).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(holder, `.used-${oldSha}`))).toBe(false);
    expect(existsSync(join(holder, `.meta-${oldSha}.json`))).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    // A used copy is re-exported on the next question.
    expect(read(join(await c.ensure(fx.repo, oldSha), "src/a.ts"))).toContain("a line 3");
  });

  it("is hooked into ensure, and clears an old half-made export", async () => {
    const c = new LocalCopies({ root: repos });
    const oldSha = git(fx.repo, "rev-parse", "main");
    const old = await c.ensure(fx.repo, oldSha);
    const holder = join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo));
    age(join(holder, `.used-${oldSha}`), CHECKOUT_PRUNE_MS + 60_000);
    mkdirSync(join(holder, ".tmp-crashed"));
    age(join(holder, ".tmp-crashed"), 3 * 60 * 60 * 1000);
    await c.ensure(fx.repo, tip());
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(holder, ".tmp-crashed"))).toBe(false);
  });

  it("does not touch anything that is not a copy folder", async () => {
    const c = new LocalCopies({ root: repos });
    const stray = join(repos, LOCAL_COPIES_DIR, "notes");
    mkdirSync(stray, { recursive: true });
    age(stray, CHECKOUT_PRUNE_MS * 5);
    const holder = join(repos, LOCAL_COPIES_DIR, repoHash(fx.repo));
    mkdirSync(join(holder, "keep-me"), { recursive: true });
    age(join(holder, "keep-me"), CHECKOUT_PRUNE_MS * 5);
    expect(await c.prune()).toBe(0);
    expect(existsSync(stray)).toBe(true);
    expect(existsSync(join(holder, "keep-me"))).toBe(true);
  });
});
