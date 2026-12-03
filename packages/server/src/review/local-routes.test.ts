import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Actor, type Axiom, openDatabase } from "@axiom/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../index.js";
import {
  dirtyWorktree,
  fingerprint,
  git,
  type LocalFixture,
  makeLocalFixture,
  put,
} from "./local-fixture.js";

// biome-ignore lint/suspicious/noExplicitAny: test code reads untyped JSON
type Any = any;
const owner: Actor = { kind: "owner" };

let root: string;
let dir: string;
let fx: LocalFixture;
let cli: Axiom;
let server: RunningServer;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]) saved[k] = process.env[k];
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  root = realpathSync(mkdtempSync(join(tmpdir(), "axiom-local-routes-")));
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  dir = mkdtempSync(join(root, "t-"));
  fx = makeLocalFixture(dir);
  const dbPath = join(dir, "axiom.db");
  cli = openDatabase(dbPath);
  server = await startServer({
    dbPath,
    port: 0,
    webDist: join(dir, "no-web"),
    t3Dir: join(dir, "no-t3"),
    claudeCli: "/nonexistent/claude",
    t3Cli: "/nonexistent/t3",
    ghCli: "/nonexistent/gh",
    glabCli: "/nonexistent/glab",
  });
});
afterEach(async () => {
  await server.close();
  cli.close();
});

async function api(path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(server.url + path, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: Any = text;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, body };
}

const url = (id: string, rest = "") => `/api/review/${encodeURIComponent(id)}${rest}`;
const full = (branch: string, base = "main") => `local:${fx.repo}:${branch}...${base}`;
const stored = () =>
  cli.db
    .prepare(
      "SELECT (SELECT count(*) FROM review_diff) AS d, (SELECT count(*) FROM review_content) AS c",
    )
    .get() as Any;

describe("GET /api/review/{local id}", () => {
  it("reads a branch live and stores no diff or file text", async () => {
    const id = full("feat");
    const r = await api(url(id));
    expect(r.status).toBe(200);
    expect(r.body.pr).toMatchObject({
      id,
      platform: "local",
      repo: fx.repo,
      repoName: "app",
      branch: "feat",
      base: "main",
      defaultBase: "main",
      worktree: fx.wt,
      uncommitted: { available: true, on: false, hasChanges: false },
    });
    expect(r.body.pr.headSha).toBe(r.body.pr.tipSha);
    expect(r.body.diff).toMatchObject({
      prId: id,
      platform: "local",
      view: "effective",
      headSha: r.body.pr.headSha,
    });
    const files = r.body.diff.files;
    expect(files.map((f: Any) => f.path)).not.toContain("README.md");
    expect(files.find((f: Any) => f.path === "src/a.ts")).toMatchObject({
      role: expect.any(String),
      family: expect.any(String),
      contentKey: expect.stringMatching(/^[0-9a-f]{20}$/),
    });

    const real = await api(url(id, "?view=real"));
    expect(real.body.diff.view).toBe("real");
    expect(real.body.diff.files.map((f: Any) => f.path)).toContain("README.md");
    expect(real.body.diff.baseSha).toBe(git(fx.repo, "merge-base", "main", "feat"));

    const text = await api(url(id, `/content?path=src/new.ts&sha=${r.body.pr.headSha}`));
    expect(text.status).toBe(200);
    expect(text.body).toContain("renamed line 6");
    expect(stored()).toEqual({ d: 0, c: 0 });
  });

  it("falls back to the real diff with the reason when the branch conflicts", async () => {
    const r = await api(url(full("clash")));
    expect(r.status).toBe(200);
    expect(r.body.diff).toMatchObject({ view: "real", note: "the branch conflicts with main" });
  });

  it("resolves short ids and answers with the full one", async () => {
    const a = await api(url(`local:${fx.wt}`));
    expect(a.status).toBe(200);
    expect(a.body.pr.id).toBe(full("feat"));
    expect(a.body.diff.prId).toBe(full("feat"));
    const b = await api(url(`local:${fx.repo}/src:idle`));
    expect(b.body.pr.id).toBe(full("idle"));
    expect(b.body.pr.worktree).toBeNull();
    expect(b.body.pr.uncommitted.available).toBe(false);
    const c = await api(url(`local:${fx.wt}:feat...main`));
    expect(c.body.pr.id).toBe(full("feat"));
  });

  it("adds uncommitted changes on request, as a snapshot every route can read", async () => {
    dirtyWorktree(fx.wt);
    const id = full("feat");
    const off = await api(url(id));
    expect(off.body.pr.uncommitted).toEqual({ available: true, on: false, hasChanges: false });
    expect(off.body.diff.files.map((f: Any) => f.path)).not.toContain("staged.txt");

    const on = await api(url(id, "?uncommitted=1"));
    expect(on.status).toBe(200);
    expect(on.body.pr.uncommitted).toEqual({ available: true, on: true, hasChanges: true });
    expect(on.body.pr.headSha).not.toBe(on.body.pr.tipSha);
    const by = Object.fromEntries(on.body.diff.files.map((f: Any) => [f.path, f]));
    expect(by["staged.txt"].uncommitted).toBe(true);
    expect(by["src/new.ts"].uncommitted).toBe(false);

    const sha = on.body.pr.headSha;
    const text = await api(url(id, `/content?path=untracked/new.txt&sha=${sha}&uncommitted=1`));
    expect(text.status).toBe(200);
    expect(text.body).toBe("untracked\n");
    expect(
      (await api(url(id, `/content?path=untracked/new.txt&sha=${on.body.pr.tipSha}`))).status,
    ).toBe(404);

    const head = await api(url(id, "/head?uncommitted=1"));
    expect(head.body).toEqual({ headSha: on.body.pr.tipSha, token: on.body.pr.headToken });
    expect((await api(url(id, "/head"))).body).toEqual({
      headSha: on.body.pr.tipSha,
      token: on.body.pr.tipSha,
    });
    put(fx.wt, "untracked/new.txt", "edited later\n");
    expect((await api(url(id, "/head?uncommitted=1"))).body.token).not.toBe(on.body.pr.headToken);
    expect(stored()).toEqual({ d: 0, c: 0 });
  });

  it("says why a branch checked out nowhere has no uncommitted changes", async () => {
    const r = await api(url(full("idle"), "?uncommitted=1"));
    expect(r.body.pr.uncommitted).toEqual({ available: false, on: false, hasChanges: false });
  });

  it("does not change the owner's repo", async () => {
    dirtyWorktree(fx.wt);
    const before = fingerprint(fx.repo, [fx.wt]);
    for (const q of ["", "?uncommitted=1", "?view=real&uncommitted=1"]) {
      await api(url(full("feat"), q));
      await api(url(full("feat"), `/head${q.replace(/view=real&?/, "")}`));
    }
    await api(`/api/review/local/repo?path=${encodeURIComponent(fx.wt)}`);
    expect(fingerprint(fx.repo, [fx.wt])).toEqual(before);
  });

  it("answers 404 for a path that is not a repo, an unknown branch and an unknown base", async () => {
    mkdirSync(join(dir, "plain"));
    for (const id of [
      `local:${join(dir, "plain")}:x...main`,
      `local:${join(dir, "plain")}`,
      `local:${join(dir, "missing")}:x`,
    ]) {
      const r = await api(url(id));
      expect(r.status, id).toBe(404);
      expect(r.body.error.message).toBe("Not a git repo on this machine.");
    }
    const b = await api(url(full("nope")));
    expect(b.status).toBe(404);
    expect(b.body.error.message).toBe("No branch named nope in app.");
    const c = await api(url(full("feat", "nope")));
    expect(c.status).toBe(404);
    expect((await api(url("local:relative:x...y"))).status).toBe(400);
  });

  it("keeps viewed marks by the full id, whichever form saved them", async () => {
    const files = [{ path: "src/a.ts", contentKey: "0123456789abcdef0123" }];
    const put1 = await api(url(`local:${fx.wt}`, "/viewed"), {
      method: "PUT",
      body: { viewed: true, files },
    });
    expect(put1.status).toBe(200);
    const got = await api(url(full("feat"), "/viewed"));
    expect(got.body).toMatchObject([{ path: "src/a.ts", contentKey: "0123456789abcdef0123" }]);
    expect((await api(url(full("idle"), "/viewed"))).body).toEqual([]);
    const row = cli.db.prepare("SELECT pr_id FROM review_viewed").all() as Any[];
    expect(row.map((r) => r.pr_id)).toEqual([full("feat")]);
  });

  it("does not run the reading plan or questions on local reviews yet, and does not crash", async () => {
    const id = full("feat");
    expect((await api(url(id, "/plan"))).body).toMatchObject({ status: "none", plan: null });
    const plan = await api(url(id, "/plan"), { method: "POST" });
    expect(plan.status).toBe(409);
    expect(plan.body.error.message).toBe("Not yet available for local reviews.");
    const ask = await api(url(id, "/questions"), {
      method: "POST",
      body: { question: "why?", tool: "claude-code", model: "sonnet", effort: "low" },
    });
    expect(ask.status).toBe(409);
    expect(ask.body.error.message).toBe("Not yet available for local reviews.");
    expect((await api(url(id, "/questions"))).body).toEqual([]);
  });
});

describe("GET /api/review/local/repo", () => {
  it("lists the repo from any of its folders", async () => {
    const r = await api(`/api/review/local/repo?path=${encodeURIComponent(fx.wt)}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ repo: fx.repo, name: "app", defaultBase: "main" });
    expect(r.body.branches).toHaveLength(4);
    const feat = r.body.branches.find((b: Any) => b.name === "feat");
    expect(feat).toEqual({
      name: "feat",
      tip: git(fx.repo, "rev-parse", "feat"),
      committedAt: expect.stringMatching(/Z$/),
      worktree: fx.wt,
    });
    expect(r.body.branches.find((b: Any) => b.name === "idle").worktree).toBeNull();
  });

  it("answers 404 for a non-repo and 400 without a path", async () => {
    const r = await api(`/api/review/local/repo?path=${encodeURIComponent(join(dir, "missing"))}`);
    expect(r.status).toBe(404);
    expect(r.body.error.message).toBe("Not a git repo on this machine.");
    expect((await api("/api/review/local/repo")).status).toBe(400);
  });
});

describe("GET /api/review/local/suggestions", () => {
  it("is the main repos of the repository and worktree links that exist here, once each", async () => {
    cli.createTopic({ slug: "t1", title: "One" }, owner);
    cli.createTopic({ slug: "t2", title: "Two" }, owner);
    const other = join(dir, "other");
    mkdirSync(other);
    git(other, "init", "-q", "-b", "main");
    put(other, "x", "x\n");
    git(other, "add", "-A");
    git(other, "commit", "-qm", "x");
    cli.addLink("t1", { kind: "repository", target: fx.repo }, owner);
    cli.addLink("t1", { kind: "worktree", target: fx.wt }, owner);
    cli.addLink("t2", { kind: "worktree", target: join(fx.wt, "src") }, owner);
    cli.addLink("t2", { kind: "repository", target: join(dir, "gone") }, owner);
    cli.addLink("t2", { kind: "repository", target: dir }, owner);
    cli.addLink("t2", { kind: "repository", target: "relative/dir" }, owner);
    cli.addLink("t2", { kind: "pr", target: "https://github.com/a/b/pull/1" }, owner);
    cli.addLink("t2", { kind: "repository", target: other }, owner);
    const r = await api("/api/review/local/suggestions");
    expect(r.status).toBe(200);
    const repos = r.body.repos.map((x: Any) => x.repo);
    expect([...repos].sort()).toEqual([fx.repo, other].sort());
    expect(r.body.repos.find((x: Any) => x.repo === fx.repo).name).toBe("app");
  });

  it("is empty without links", async () => {
    expect((await api("/api/review/local/suggestions")).body).toEqual({ repos: [] });
  });
});

describe("POST /api/review/local/paths", () => {
  it("says which paths are repos or worktrees here, in order", async () => {
    mkdirSync(join(dir, "plain"));
    const paths = [
      fx.repo,
      fx.wt,
      join(fx.wt, "src"),
      join(dir, "plain"),
      join(dir, "missing"),
      "relative",
      fx.repo,
    ];
    const r = await api("/api/review/local/paths", { method: "POST", body: { paths } });
    expect(r.status).toBe(200);
    expect(r.body.paths).toEqual([
      { path: fx.repo, repo: fx.repo, worktree: fx.repo, linked: false, branch: "main" },
      { path: fx.wt, repo: fx.repo, worktree: fx.wt, linked: true, branch: "feat" },
      { path: join(fx.wt, "src"), repo: fx.repo, worktree: fx.wt, linked: true, branch: "feat" },
      { path: join(dir, "plain"), repo: null, worktree: null, linked: false, branch: null },
      { path: join(dir, "missing"), repo: null, worktree: null, linked: false, branch: null },
      { path: "relative", repo: null, worktree: null, linked: false, branch: null },
      { path: fx.repo, repo: fx.repo, worktree: fx.repo, linked: false, branch: "main" },
    ]);
  });

  it("takes at most 200 paths and a list of strings", async () => {
    const many = Array.from({ length: 201 }, (_, i) => `/nowhere/${i}`);
    expect(
      (await api("/api/review/local/paths", { method: "POST", body: { paths: many } })).status,
    ).toBe(400);
    expect(
      (
        await api("/api/review/local/paths", {
          method: "POST",
          body: { paths: many.slice(0, 200) },
        })
      ).status,
    ).toBe(200);
    expect(
      (await api("/api/review/local/paths", { method: "POST", body: { paths: "x" } })).status,
    ).toBe(400);
    expect((await api("/api/review/local/paths", { method: "POST", body: {} })).status).toBe(400);
  });
});
