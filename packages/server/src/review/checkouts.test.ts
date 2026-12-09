import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReviewTarget } from "@axiom/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHECKOUT_PRUNE_MS, cliGitProtocol, isFileInside, RepoCheckouts } from "./checkouts.js";
import { checkAnswer } from "./question-check.js";
import { type Fixture, git, gitRefusingById, makeRemote } from "./test-repo.js";

const target = (id = "github:acme/app#12") => {
  const t = parseReviewTarget(id);
  if (!t) throw new Error("bad id");
  return t;
};

let dir: string;
let remote: Fixture;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "axiom-checkouts-"));
  remote = makeRemote(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const make = (o: Partial<ConstructorParameters<typeof RepoCheckouts>[0]> = {}) =>
  new RepoCheckouts({ root: join(dir, "repos"), remoteUrl: () => remote.url, ...o });

/** Every file in the folder, for checking that no config holds what the environment carries. */
function configs(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "config" || e.name === "config.worktree") out.push(p);
    }
  };
  walk(root);
  return out;
}

describe("RepoCheckouts", () => {
  it("clones blob-less once, makes one worktree per head, and reuses both", async () => {
    const c = make();
    const a = await c.ensure(target(), remote.main);
    expect(readFileSync(join(a, "src/a.ts"), "utf8")).toContain("b = 2");
    const b = await c.ensure(target(), remote.pr);
    expect(readFileSync(join(b, "src/a.ts"), "utf8")).toContain("c = 4");
    expect(a).not.toBe(b);
    // One bare clone, two worktrees.
    const slug = readdirSync(join(dir, "repos"))[0] as string;
    expect(readdirSync(join(dir, "repos", slug)).filter((n) => /^[0-9a-f]{40}$/.test(n))).toEqual(
      [remote.main, remote.pr].sort(),
    );
    expect(
      git(join(dir, "repos", slug, "repo.git"), "config", "remote.origin.partialclonefilter"),
    ).toBe("blob:none");
    expect(await c.ensure(target(), remote.main)).toBe(a);
  });

  it("falls back to refs/pull/N/head when the commit cannot be fetched by id", async () => {
    const c = make({ gitBin: gitRefusingById(dir) });
    const wt = await c.ensure(target(), remote.pr);
    expect(readFileSync(join(wt, "src/a.ts"), "utf8")).toContain("c = 4");
  });

  it("uses refs/merge-requests/N/head on GitLab", async () => {
    git(remote.bare, "update-ref", "refs/merge-requests/7/head", remote.pr);
    const c = make({ gitBin: gitRefusingById(dir) });
    const wt = await c.ensure(target("gitlab:gitlab.com/g/p!7"), remote.pr);
    expect(readFileSync(join(wt, "src/a.ts"), "utf8")).toContain("c = 4");
  });

  it("fails with a clear message when neither the id nor the ref works", async () => {
    const c = make({ gitBin: gitRefusingById(dir) });
    await expect(c.ensure(target("github:acme/app#99"), remote.pr)).rejects.toThrow(
      /could not be fetched by id or from refs\/pull\/99\/head/,
    );
  });

  it("names the credential command when a GitLab clone fails", async () => {
    const c = make({ remoteUrl: () => `file://${join(dir, "missing.git")}` });
    await expect(c.ensure(target("gitlab:git.example.com/g/p!1"), remote.main)).rejects.toThrow(
      /Repository not found|does not exist|could not read|failed/,
    );
    const denied = make({
      gitBin: (() => {
        const p = join(dir, "git-denied");
        writeFileSync(p, '#!/bin/sh\necho "fatal: Authentication failed for x" >&2\nexit 128\n');
        execFileSync("chmod", ["+x", p]);
        return p;
      })(),
    });
    await expect(
      denied.ensure(target("gitlab:git.example.com/g/p!1"), remote.main),
    ).rejects.toThrow("glab auth login --hostname git.example.com --setup-git-credential-helper");
  });

  it("passes hooks, symlinks, prompts, LFS and the GitHub credential helper through the environment only", async () => {
    const c = make({ ghCli: "/opt/my tools/gh" });
    const env = c.gitEnv(target());
    const pairs = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [
      env[`GIT_CONFIG_KEY_${i}`],
      env[`GIT_CONFIG_VALUE_${i}`],
    ]);
    expect(pairs).toContainEqual(["core.hooksPath", "/dev/null"]);
    expect(pairs).toContainEqual(["core.symlinks", "false"]);
    expect(pairs).toContainEqual([
      "credential.https://github.com.helper",
      "!'/opt/my tools/gh' auth git-credential",
    ]);
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.SSH_ASKPASS_REQUIRE).toBe("never");
    expect(env.GIT_LFS_SKIP_SMUDGE).toBe("1");
    // GitLab gets no helper of its own.
    const gl = c.gitEnv(target("gitlab:gitlab.com/g/p!1"));
    expect(Object.values(gl).some((v) => v?.includes("git-credential"))).toBe(false);

    await c.ensure(target(), remote.main);
    for (const f of configs(join(dir, "repos"))) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toMatch(/hooksPath|credential|symlinks/);
    }
  });

  it("clones over the owner's protocol first: SSH unless gh or glab says https", async () => {
    const order = (proto: "ssh" | "https" | null) =>
      new RepoCheckouts({ root: join(dir, "repos"), gitProtocol: async () => proto }).remotes(
        target("github:acme/app#12"),
      );
    expect(await order("ssh")).toEqual([
      "git@github.com:acme/app.git",
      "https://github.com/acme/app.git",
    ]);
    expect(await order(null)).toEqual([
      "git@github.com:acme/app.git",
      "https://github.com/acme/app.git",
    ]);
    expect(await order("https")).toEqual([
      "https://github.com/acme/app.git",
      "git@github.com:acme/app.git",
    ]);
    const gl = await new RepoCheckouts({
      root: join(dir, "repos"),
      gitProtocol: async () => "ssh",
    }).remotes(target("gitlab:git.example.com/g/sub/p!1"));
    expect(gl[0]).toBe("git@git.example.com:g/sub/p.git");
  });

  it("reads git_protocol for the host from gh or glab", async () => {
    const fake = (name: string, out: string) => {
      const p = join(dir, name);
      writeFileSync(p, `#!/bin/sh\necho "$*" > ${join(dir, `${name}.args`)}\necho ${out}\n`);
      execFileSync("chmod", ["+x", p]);
      return p;
    };
    const gh = fake("gh", "ssh");
    expect(await cliGitProtocol(target("github:acme/app#12"), { gh })).toBe("ssh");
    expect(readFileSync(join(dir, "gh.args"), "utf8").trim()).toBe(
      "config get git_protocol -h github.com",
    );
    const glab = fake("glab", "HTTPS");
    expect(await cliGitProtocol(target("gitlab:git.example.com/g/p!1"), { glab })).toBe("https");
    expect(await cliGitProtocol(target("github:acme/app#12"), { gh: fake("gh2", "weird") })).toBe(
      null,
    );
    expect(
      await cliGitProtocol(target("github:acme/app#12"), { gh: join(dir, "missing-gh") }),
    ).toBe(null);
  });

  it("falls back to the next remote when the first cannot be cloned", async () => {
    const c = make({
      remoteUrl: undefined,
      remoteUrls: () => [`file://${join(dir, "missing.git")}`, remote.url],
    });
    const wt = await c.ensure(target(), remote.main);
    expect(readFileSync(join(wt, "src/a.ts"), "utf8")).toContain("b = 2");
    const slug = readdirSync(join(dir, "repos"))[0] as string;
    expect(git(join(dir, "repos", slug, "repo.git"), "remote", "get-url", "origin")).toBe(
      remote.url,
    );
  });

  it("names every remote it tried when none can be cloned", async () => {
    const c = make({
      remoteUrl: undefined,
      remoteUrls: () => [`file://${join(dir, "a.git")}`, `file://${join(dir, "b.git")}`],
    });
    await expect(c.ensure(target(), remote.main)).rejects.toThrow(/a\.git: .*; .*b\.git: /);
  });

  it("moves an older clone's origin to a remote that works", async () => {
    const urls = [remote.url];
    const c = make({ remoteUrl: undefined, remoteUrls: () => urls });
    await c.ensure(target(), remote.main);
    const slug = readdirSync(join(dir, "repos"))[0] as string;
    const bare = join(dir, "repos", slug, "repo.git");
    // As if cloned earlier over a protocol the owner cannot use.
    const broken = `file://${join(dir, "gone.git")}`;
    git(bare, "remote", "set-url", "origin", broken);
    urls.unshift(broken);
    const wt = await c.ensure(target(), remote.pr);
    expect(readFileSync(join(wt, "src/a.ts"), "utf8")).toContain("c = 4");
    expect(git(bare, "remote", "get-url", "origin")).toBe(remote.url);
  });

  it("runs no hooks and writes no symlinks in the worktree", async () => {
    // A remote with a symlink and a post-checkout hook in the clone's template is not needed:
    // the environment sets both off, which the previous test pins. Here the symlink is checked.
    const work = join(dir, "work");
    symlinkSync("README.md", join(work, "link"));
    git(work, "add", "-A");
    git(work, "commit", "-qm", "link");
    git(work, "push", "-q", remote.url.replace("file://", ""), "HEAD:refs/heads/main");
    const head = git(work, "rev-parse", "HEAD");
    const wt = await make().ensure(target(), head);
    expect(statSync(join(wt, "link")).isFile()).toBe(true);
    expect(isFileInside(wt, "link")).toBe(true); // a plain file with the link's text, not a link
    expect(readFileSync(join(wt, "link"), "utf8")).toBe("README.md");
  });

  it("prunes worktrees unused for two days and keeps the rest", async () => {
    let now = new Date("2026-12-03T10:00:00Z");
    const c = make({ now: () => now });
    const old = await c.ensure(target(), remote.main);
    now = new Date(now.getTime() + CHECKOUT_PRUNE_MS - 60_000);
    const fresh = await c.ensure(target(), remote.pr); // ensure also prunes: the first is not yet two days old
    expect(existsSync(old)).toBe(true);
    now = new Date(now.getTime() + 120_000);
    // The first worktree is now over two days old; the second was just made.
    const marker = join(dir, "repos", readdirSync(join(dir, "repos"))[0] as string);
    utimesSync(
      join(marker, `.used-${remote.main}`),
      new Date("2026-12-03T10:00:00Z"),
      new Date("2026-12-03T10:00:00Z"),
    );
    expect(await c.prune()).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it("reports and resets a changed worktree, and leaves a clean one alone", async () => {
    const c = make();
    const wt = await c.ensure(target(), remote.main);
    expect(await c.cleanCheck(wt)).toBe(false);
    writeFileSync(join(wt, "src/a.ts"), "edited\n");
    writeFileSync(join(wt, "new.txt"), "x\n");
    expect(await c.cleanCheck(wt)).toBe(true);
    expect(readFileSync(join(wt, "src/a.ts"), "utf8")).toContain("b = 2");
    expect(existsSync(join(wt, "new.txt"))).toBe(false);
    expect(await c.cleanCheck(wt)).toBe(false);
  });

  it("refuses to clean a folder that is not a worktree of its own", async () => {
    const c = make();
    const wt = await c.ensure(target(), remote.main);
    mkdirSync(join(wt, "sub"));
    await expect(c.cleanCheck(join(wt, "sub"))).rejects.toThrow(/not a git worktree/);
  });
});

describe("isFileInside and checkAnswer", () => {
  it("accepts regular files inside the checkout only", async () => {
    const wt = await make().ensure(target(), remote.main);
    expect(isFileInside(wt, "src/a.ts")).toBe(true);
    expect(isFileInside(wt, "src")).toBe(false);
    expect(isFileInside(wt, "nope.ts")).toBe(false);
    expect(isFileInside(wt, "../remote.git/HEAD")).toBe(false);
    expect(isFileInside(wt, "/etc/passwd")).toBe(false);
    expect(isFileInside(wt, ".git")).toBe(false);
  });

  it("keeps each citation once, at most 8, real files only, spans of at most 400 lines", async () => {
    const wt = await make().ensure(target(), remote.main);
    const many = Array.from({ length: 12 }, (_, i) => ({
      path: "src/a.ts",
      start: i + 1,
      end: i + 1,
    }));
    const r = checkAnswer(
      {
        answer: "ok",
        citations: [
          { path: "src/a.ts", start: 1, end: 2 },
          { path: "src/a.ts", start: 1, end: 2 },
          { path: "missing.ts", start: 1, end: 2 },
          { path: "README.md", start: 1, end: 900 },
          { path: "src/a.ts", start: 5, end: 3 },
          ...many,
        ],
      },
      wt,
    );
    expect(r.citations).toHaveLength(8);
    expect(r.citations[0]).toEqual({ path: "src/a.ts", start: 1, end: 2 });
    expect(r.citations[1]).toEqual({ path: "README.md", start: 1, end: 400 });
    expect(r.citations.some((c) => c.path === "missing.ts")).toBe(false);
    expect(r.dropped).toBeGreaterThan(0);
  });

  it("rejects an empty, missing or over-long answer", async () => {
    const wt = await make().ensure(target(), remote.main);
    expect(() => checkAnswer({ answer: "  ", citations: [] }, wt)).toThrow(/no answer/);
    expect(() => checkAnswer("x", wt)).toThrow(/not a JSON object/);
    expect(() => checkAnswer({ answer: "x".repeat(12_001), citations: [] }, wt)).toThrow(
      /over 12,000/,
    );
    expect(checkAnswer({ answer: "x".repeat(12_000) }, wt).citations).toEqual([]);
  });
});
