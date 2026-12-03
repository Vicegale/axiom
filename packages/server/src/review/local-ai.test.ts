import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Axiom, openDatabase } from "@axiom/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../index.js";
import { fakeClaude, fakeT3 } from "./fake-ai.js";
import { LOCAL_COPIES_DIR, repoHash } from "./local-copies.js";
import {
  dirtyWorktree,
  fingerprint,
  git,
  type LocalFixture,
  makeLocalFixture,
} from "./local-fixture.js";

// biome-ignore lint/suspicious/noExplicitAny: test code reads untyped JSON
type Any = any;

/**
 * The reading plan and line questions on local reviews (spec 10, Local reviews: AI; Decision 15),
 * with fake `claude` and `t3` binaries on real temp git repos.
 */

let root: string;
let dir: string;
let fx: LocalFixture;
let cli: Axiom;
let server: RunningServer;
let claude: ReturnType<typeof fakeClaude>;
let t3: ReturnType<typeof fakeT3>;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]) saved[k] = process.env[k];
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  root = realpathSync(mkdtempSync(join(tmpdir(), "axiom-local-ai-")));
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

const GOOD = { answer: "Line 15 is the uncommitted edit.", citations: [] as unknown[] };

beforeEach(async () => {
  dir = mkdtempSync(join(root, "t-"));
  fx = makeLocalFixture(dir);
  claude = fakeClaude(dir);
  claude.reply(GOOD);
  t3 = fakeT3(dir);
  t3.reply(GOOD);
  const dbPath = join(dir, "axiom.db");
  cli = openDatabase(dbPath);
  server = await startServer({
    dbPath,
    port: 0,
    webDist: join(dir, "no-web"),
    t3Dir: join(dir, "no-t3"),
    claudeCli: claude.path,
    t3Cli: t3.path,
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

async function until(fn: () => Promise<boolean> | boolean, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting");
}

const ID = () => `local:${fx.repo}:feat...main`;
const url = (rest = "", q = "") => `/api/review/${encodeURIComponent(ID())}${rest}${q}`;
/** The page's load: the diff the plan and the questions then use. */
const open = (uncommitted = false) => api(url("", `?uncommitted=${uncommitted ? 1 : 0}`));
const tip = () => git(fx.repo, "rev-parse", "feat");
const copiesDir = () => join(dir, "review", "repos", LOCAL_COPIES_DIR);
const copyOf = (sha: string) => join(copiesDir(), repoHash(fx.repo), sha);
const owner = () => fingerprint(fx.repo, [fx.wt]);

describe("reading plan on a local review", () => {
  const planUrl = (uncommitted: boolean) => url("/plan", uncommitted ? "?uncommitted=1" : "");
  const post = (uncommitted: boolean, force = false) =>
    api(`${planUrl(uncommitted)}${uncommitted ? "&" : "?"}force=${force}`, { method: "POST" });
  const settled = async (uncommitted: boolean) => {
    await until(async () => (await api(planUrl(uncommitted))).body.status !== "running");
    return (await api(planUrl(uncommitted))).body as Any;
  };
  const planFor = async (uncommitted: boolean) => {
    const files = (await open(uncommitted)).body.diff.files.map((f: Any) => f.path) as string[];
    claude.reply({ topics: [{ title: "The whole branch", paths: files }] });
  };
  const system = () => {
    const a = claude.argv();
    return a.slice(a.indexOf("--system-prompt") + 1).join("\n");
  };

  it("works for a local id, keyed by the full id and the branch tip, with a prompt about a branch", async () => {
    await planFor(false);
    expect((await api(planUrl(false))).body).toMatchObject({ status: "none", plan: null });
    const r = await post(false);
    expect(r.status).toBe(202);
    const done = await settled(false);
    expect(done).toMatchObject({ status: "ready", stale: false });
    expect(done.plan.headSha).toBe(tip());
    expect(done.plan.topics[0].title).toBe("The whole branch");
    expect(cli.db.prepare("SELECT pr_id, head_sha FROM review_plan").all() as unknown[]).toEqual([
      { pr_id: ID(), head_sha: tip() },
    ]);

    const prompt = claude.stdin();
    expect(prompt).toContain("Repository: app (a local git repository, not a pull request)");
    expect(prompt).toContain("Branch: feat, compared with main");
    expect(prompt).not.toMatch(/Number:|Title \(a hint/);
    expect(prompt).not.toContain("uncommitted");
    expect(system()).toMatch(/^You plan the reading order of a branch of a local git repository/);
    expect(system()).not.toMatch(/pull request/);

    // One plan per (id, head): asking again makes no second call.
    await post(false);
    await settled(false);
    expect(claude.log()).toEqual(["start", "end"]);
  });

  it("with uncommitted on plans the snapshot commit the page shows, apart from the plan of the tip", async () => {
    dirtyWorktree(fx.wt);
    const before = owner();
    await planFor(true);
    const page = (await open(true)).body;
    const snapshot = page.pr.headSha as string;
    expect(snapshot).not.toBe(tip());

    await post(true);
    const done = await settled(true);
    expect(done).toMatchObject({ status: "ready", stale: false });
    expect(done.plan.headSha).toBe(snapshot);
    const prompt = claude.stdin();
    expect(prompt).toContain("The branch's uncommitted changes are included.");
    expect(prompt).toContain("- staged.txt (added");
    expect(prompt).toContain("- untracked/new.txt (added");
    expect(prompt).toContain("unstaged line 15");

    // The page without the switch has no plan for its head (the tip), and a plan of its own is separate.
    await planFor(false);
    expect((await api(planUrl(false))).body).toMatchObject({ status: "ready", stale: true });
    await post(false);
    const tipPlan = await settled(false);
    expect(tipPlan.plan.headSha).toBe(tip());
    expect(tipPlan.stale).toBe(false);
    expect(claude.log()).toEqual(["start", "end", "start", "end"]);
    expect(
      (cli.db.prepare("SELECT head_sha FROM review_plan ORDER BY head_sha").all() as Any[]).map(
        (r) => r.head_sha,
      ),
    ).toEqual([snapshot, tip()].sort());
    expect(owner()).toEqual(before);
  });

  it("plans a local id that was never opened, and is 409 when nothing changed", async () => {
    claude.reply({ topics: [{ title: "All", paths: ["src/a.ts"] }] });
    const r = await post(false);
    expect(r.status).toBe(202);
    expect((await settled(false)).status).toBe("ready");
    // A branch identical to main has nothing to plan.
    git(fx.repo, "branch", "same", "main");
    const same = `/api/review/${encodeURIComponent(`local:${fx.repo}:same...main`)}/plan`;
    const none = await api(same, { method: "POST" });
    expect(none.status).toBe(409);
    expect(none.body.error.message).toBe("Nothing to plan");
  });
});

describe("questions on a local review", () => {
  const CC = { tool: "claude-code", model: "sonnet", effort: "medium" };
  const T3 = { tool: "t3", model: "claude-haiku-5-5", effort: "low" };
  const list = async () => (await api(url("/questions"))).body as Any[];
  const settled = async (id: string) => {
    await until(async () => (await list()).find((q) => q.id === id)?.status !== "running");
    return (await list()).find((q) => q.id === id) as Any;
  };
  const ask = (over: Record<string, unknown> = {}) =>
    api(url("/questions"), {
      method: "POST",
      body: { path: "src/a.ts", side: "new", start: 14, end: 16, question: "Why?", ...CC, ...over },
    });
  const cwd = () => realpathSync(claude.cwd());

  it("asks Claude Code in the owner's worktree, read-only, when uncommitted changes are shown", async () => {
    dirtyWorktree(fx.wt);
    const before = owner();
    await open(true);
    const r = await ask({ uncommitted: true });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ uncommitted: true, tool: "claude-code" });
    const q = await settled(r.body.id);
    expect(q).toMatchObject({ status: "done", answer: GOOD.answer });
    expect(cwd()).toBe(realpathSync(fx.wt));
    expect(claude.argv().join(" ")).toContain("--tools Read,Grep,Glob --permission-mode dontAsk");
    // The lines come from the snapshot's patch: the uncommitted edit.
    const prompt = claude.stdin();
    expect(prompt).toContain("15: unstaged line 15");
    expect(prompt).toContain("Local branch: feat of app, compared with main");
    expect(prompt).toContain("The branch's uncommitted changes are included.");
    expect(prompt).not.toMatch(/Pull request:/);
    const a = claude.argv();
    const system = a.slice(a.indexOf("--system-prompt") + 1).join("\n");
    expect(system).toMatch(/reviewer's own worktree/);
    expect(system).toMatch(/read-only/);
    // No copy was made, and the owner's repo, worktree and index are as they were.
    expect(existsSync(copiesDir())).toBe(false);
    expect(owner()).toEqual(before);
    expect(q.headSha).toBe((await open(true)).body.pr.headSha);
  });

  it("asks Claude Code in a copy of the commit when no uncommitted changes are shown, even if the worktree is dirty", async () => {
    dirtyWorktree(fx.wt);
    const before = owner();
    await open(false);
    const r = await ask({ start: 2, end: 4 });
    expect(r.body.uncommitted).toBe(false);
    expect((await settled(r.body.id)).status).toBe("done");
    expect(cwd()).toBe(copyOf(tip()));
    expect(cwd()).not.toBe(realpathSync(fx.wt));
    expect(readFileSync(join(copyOf(tip()), "src/a.ts"), "utf8")).toContain("feat line 3");
    expect(existsSync(join(copyOf(tip()), "staged.txt"))).toBe(false);
    expect(claude.stdin()).toMatch(/Local branch: feat of app, compared with main/);
    expect(claude.stdin()).not.toContain("uncommitted changes are included");
    expect(owner()).toEqual(before);
  });

  it("uses the copy when the switch is on but nothing is uncommitted, or the branch is checked out nowhere", async () => {
    await open(true);
    const a = await ask({ uncommitted: true, start: 2, end: 4 });
    expect(a.body.uncommitted).toBe(false); // the head is the tip: no snapshot
    await settled(a.body.id);
    expect(cwd()).toBe(copyOf(tip()));

    const idle = `local:${fx.repo}:idle...main`;
    const idleUrl = (rest: string) => `/api/review/${encodeURIComponent(idle)}${rest}`;
    await api(`${idleUrl("")}?uncommitted=1`);
    const b = await api(idleUrl("/questions"), {
      method: "POST",
      body: {
        path: "src/a.ts",
        side: "new",
        start: 2,
        end: 4,
        question: "Why?",
        uncommitted: true,
        ...CC,
      },
    });
    expect(b.status).toBe(202);
    await until(
      async () => ((await api(idleUrl("/questions"))).body as Any[])[0].status !== "running",
    );
    expect(cwd()).toBe(copyOf(git(fx.repo, "rev-parse", "idle")));
  });

  it("makes the copy once per sha, and a second question reuses it", async () => {
    await open(false);
    const a = await ask({ start: 2, end: 4 });
    await settled(a.body.id);
    const folder = copyOf(tip());
    const stat = readdirSync(join(copiesDir(), repoHash(fx.repo)));
    expect(stat.filter((n) => /^[0-9a-f]{40}$/.test(n))).toEqual([tip()]);
    // Something only a second export would erase.
    rmSync(join(folder, "README.md"));
    const b = await ask({ start: 2, end: 4, question: "And?" });
    await settled(b.body.id);
    expect(existsSync(join(folder, "README.md"))).toBe(false);
    expect(
      readdirSync(join(copiesDir(), repoHash(fx.repo))).filter((n) => /^[0-9a-f]{40}$/.test(n)),
    ).toEqual([tip()]);
  });

  it("asks T3 always in the copy, never the owner's worktree, even with uncommitted changes shown", async () => {
    dirtyWorktree(fx.wt);
    const before = owner();
    const snapshot = (await open(true)).body.pr.headSha as string;
    const r = await ask({ ...T3, uncommitted: true });
    expect(r.body.uncommitted).toBe(true);
    const q = await settled(r.body.id);
    expect(q).toMatchObject({ status: "done", tool: "t3", checkoutReset: false });
    const reposRoot = join(dir, "review", "repos");
    expect(t3.calls()[0]).toBe(`project add ${reposRoot} --title Axiom review checkouts`);
    expect(t3.calls()[1]).toContain(`thread start ${reposRoot} -`);
    const prompt = t3.stdin(2);
    expect(prompt).toContain(`${copyOf(snapshot)}`);
    expect(prompt).not.toContain(fx.wt);
    expect(prompt).toMatch(/not the reviewer's own folder; read only/);
    expect(prompt).toMatch(/branch of a local git repository/);
    expect(prompt).toContain("15: unstaged line 15");
    // The copy is the snapshot: it holds the uncommitted file, and the owner is untouched.
    expect(readFileSync(join(copyOf(snapshot), "staged.txt"), "utf8")).toBe("staged\n");
    expect(owner()).toEqual(before);
    // The T3 project's root holds the copies folder.
    expect(copiesDir().startsWith(`${reposRoot}/`)).toBe(true);
  });

  it("resets a copy the T3 agent changed, restoring it, and never touches the owner's worktree", async () => {
    dirtyWorktree(fx.wt);
    const before = owner();
    const snapshot = (await open(true)).body.pr.headSha as string;
    t3.dirty(true); // the fake "agent" edits src/a.ts and adds stray.txt in the checkout it is told about
    const r = await ask({ ...T3, uncommitted: true });
    const q = await settled(r.body.id);
    expect(q).toMatchObject({ status: "done", checkoutReset: true });
    const folder = copyOf(snapshot);
    expect(existsSync(join(folder, "stray.txt"))).toBe(false);
    expect(readFileSync(join(folder, "src/a.ts"), "utf8")).not.toContain("edited");
    expect(readFileSync(join(folder, "src/a.ts"), "utf8")).toContain("unstaged line 15");
    expect(owner()).toEqual(before);
    expect(existsSync(join(fx.wt, "stray.txt"))).toBe(false);

    // A failed T3 turn checks (and resets) the copy too.
    t3.exit(1);
    const f = await ask({ ...T3, uncommitted: true, question: "Again?" });
    const failed = await settled(f.body.id);
    expect(failed).toMatchObject({ status: "failed", checkoutReset: true });
    expect(existsSync(join(folder, "stray.txt"))).toBe(false);
    expect(owner()).toEqual(before);
  });

  it("keeps a thread's folder choice in follow-ups, and T3 follow-ups still use the copy", async () => {
    dirtyWorktree(fx.wt);
    const snapshot = (await open(true)).body.pr.headSha as string;
    const first = await ask({ uncommitted: true });
    await settled(first.body.id);
    expect(cwd()).toBe(realpathSync(fx.wt));

    // A follow-up carries no switch of its own: the thread's choice stands, whatever the body says.
    const f = await ask({ threadId: first.body.id, question: "And then?", uncommitted: false });
    expect(f.status).toBe(202);
    expect(f.body.uncommitted).toBe(true);
    await settled(f.body.id);
    expect(claude.log().length).toBe(4);
    expect(cwd()).toBe(realpathSync(fx.wt));
    expect(claude.stdin()).toContain("Question: And then?");

    const g = await ask({ threadId: first.body.id, question: "In T3?", ...T3 });
    await settled(g.body.id);
    expect(t3.stdin(2)).toContain(copyOf(snapshot));
    expect(existsSync(copyOf(snapshot))).toBe(true);

    // A thread asked without the switch stays in the copy, whatever a follow-up says.
    const plain = await ask({ start: 2, end: 4 });
    await settled(plain.body.id);
    const p2 = await ask({ threadId: plain.body.id, question: "More?", uncommitted: true });
    expect(p2.body.uncommitted).toBe(false);
    await settled(p2.body.id);
    expect(cwd()).toBe(copyOf(tip()));
  });

  it("rejects a file the branch does not change", async () => {
    await open(false);
    const nope = await ask({ path: "src/other.ts" });
    expect(nope.status).toBe(400);
    expect(nope.body.error.message).toMatch(/not a file this branch changes/);
    expect(await list()).toEqual([]);
  });

  it("fails the question with the reason when the commit cannot be exported", async () => {
    await open(false);
    const r = await ask({ start: 2, end: 4 });
    await settled(r.body.id);
    // A follow-up whose snapshot commit is gone (git gc) cannot be copied.
    cli.db
      .prepare("UPDATE review_question SET head_sha = ? WHERE id = ?")
      .run("1".repeat(40), r.body.id);
    const f = await ask({ threadId: r.body.id, question: "Again?" });
    const failed = await settled(f.body.id);
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/git archive failed/);
    expect(
      readdirSync(join(copiesDir(), repoHash(fx.repo))).filter((n) => n.startsWith(".tmp-")),
    ).toEqual([]);
  });

  it("marks a local question that was running when Axiom stopped as failed", async () => {
    await open(false);
    await server.close();
    cli.db
      .prepare(
        `INSERT INTO review_question (id, pr_id, head_sha, path, side, start_line, end_line, thread_id, question, status, runtime, model, effort, started_at, created_at)
         VALUES ('q-old', ?, ?, 'src/a.ts', 'new', 1, 1, 'q-old', 'Hm?', 'running', 'claude-code', 'sonnet', 'medium', 'x', '2026-12-03T10:00:00Z')`,
      )
      .run(ID(), tip());
    const dbPath = join(dir, "axiom.db");
    cli.close();
    cli = openDatabase(dbPath);
    server = await startServer({
      dbPath,
      port: 0,
      webDist: join(dir, "no-web"),
      t3Dir: join(dir, "no-t3"),
      claudeCli: claude.path,
      t3Cli: t3.path,
      ghCli: "/nonexistent/gh",
      glabCli: "/nonexistent/glab",
    });
    expect((await list()).find((x) => x.id === "q-old")).toMatchObject({
      status: "failed",
      error: "Axiom restarted before the answer came",
    });
  });
});
