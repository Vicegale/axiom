import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Axiom, openDatabase } from "@axiom/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../index.js";
import { fakeGh, fakeGlab, type GhRoute } from "../steward/test-fakes.js";
import { countApprovals } from "./github.js";
import { parseGlabJson } from "./glab.js";
import { contentKey } from "./keys.js";
import { pruneReview, ReviewPruner } from "./prune.js";

// biome-ignore lint/suspicious/noExplicitAny: test code reads untyped JSON
type Any = any;

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const MBASE = "c".repeat(40);
const NEWHEAD = "d".repeat(40);

let dir: string;
let cli: Axiom;
let server: RunningServer;

async function boot(opts: { gh?: string; glab?: string } = {}) {
  const dbPath = join(dir, "axiom.db");
  cli = openDatabase(dbPath);
  server = await startServer({
    dbPath,
    port: 0,
    webDist: join(dir, "no-web"),
    t3Dir: join(dir, "no-t3"),
    claudeCli: "/nonexistent/claude",
    t3Cli: "/nonexistent/t3",
    ghCli: opts.gh ?? "/nonexistent/gh",
    glabCli: opts.glab ?? "/nonexistent/glab",
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "axiom-review-"));
});
afterEach(async () => {
  await server?.close();
  server = undefined as unknown as RunningServer;
  cli?.close();
  cli = undefined as unknown as Axiom;
  rmSync(dir, { recursive: true, force: true });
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
  return { status: res.status, body, type: res.headers.get("content-type") ?? "" };
}

// ---- GitHub ---------------------------------------------------------------

const ghPull = (over: Record<string, unknown> = {}) => ({
  title: "Add the thing",
  user: { login: "me" },
  head: { sha: HEAD, ref: "feat/x" },
  base: { sha: BASE, ref: "main" },
  state: "open",
  merged: false,
  draft: false,
  changed_files: 5,
  html_url: "https://github.com/acme/app/pull/12",
  merge_commit_sha: "e".repeat(40),
  mergeable: true,
  ...over,
});

const PATCH = "@@ -1,2 +1,3 @@\n a\n+b\n c\n";

function ghRoutes(over: { pull?: Record<string, unknown>; files?: unknown } = {}): GhRoute[] {
  return [
    {
      match: "pulls/12/files",
      stdout: over.files ?? [
        [
          { filename: "src/a.ts", status: "modified", additions: 1, deletions: 0, patch: PATCH },
          {
            filename: "migrations/001.sql",
            status: "added",
            additions: 3,
            deletions: 0,
            patch: "@@ -0,0 +1,3 @@\n+x\n+y\n+z\n",
          },
          { filename: "logo.png", status: "added", additions: 0, deletions: 0 },
        ],
        [
          {
            filename: "src/new-name.ts",
            previous_filename: "src/old-name.ts",
            status: "renamed",
            additions: 0,
            deletions: 0,
          },
          {
            filename: "gone.ts",
            status: "removed",
            additions: 0,
            deletions: 4,
            patch: "@@ -1,4 +0,0 @@\n-a\n-b\n-c\n-d\n",
          },
        ],
      ],
    },
    {
      match: "pulls/12/reviews",
      stdout: [
        [
          { user: { login: "bob" }, state: "CHANGES_REQUESTED" },
          { user: { login: "ann" }, state: "APPROVED" },
        ],
        [
          { user: { login: "bob" }, state: "APPROVED" },
          { user: { login: "ann" }, state: "COMMENTED" },
        ],
      ],
    },
    { match: "compare/", stdout: { merge_base_commit: { sha: MBASE } } },
    { match: "contents/src/a.ts?ref=" + HEAD, stdout: "const a = 1;\n" },
    { match: "contents/big.txt", stdout: "x".repeat(1_000_001) },
    { match: "pulls/12", stdout: ghPull(over.pull) },
  ];
}

describe("GitHub through gh", () => {
  it("reads details and the real diff, flattening pages, and stores it", async () => {
    const gh = fakeGh(dir, ghRoutes({ pull: { changed_files: 5 } }));
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312?view=real");
    expect(r.status).toBe(200);
    const { pr, diff } = r.body;
    expect(pr).toMatchObject({
      id: "github:acme/app#12",
      title: "Add the thing",
      author: "me",
      headBranch: "feat/x",
      baseBranch: "main",
      headSha: HEAD,
      state: "open",
      draft: false,
      approvals: 2,
      changedFiles: 5,
      webUrl: "https://github.com/acme/app/pull/12",
    });
    expect(diff).toMatchObject({
      prId: "github:acme/app#12",
      platform: "github",
      headSha: HEAD,
      baseSha: MBASE,
      truncated: false,
      view: "real",
      note: null,
    });
    expect(diff.fetchedAt).toMatch(/^\d{4}-/);
    // Five files from two pages, in reading order: database, application, other, ...
    expect(diff.files.map((f: Any) => [f.path, f.role, f.family])).toEqual([
      ["migrations/001.sql", "database", "Database changes"],
      ["gone.ts", "application", "Application code"],
      ["src/a.ts", "application", "Application code"],
      ["src/new-name.ts", "application", "Application code"],
      ["logo.png", "other", "Other changes"],
    ]);
    const byPath = Object.fromEntries(diff.files.map((f: Any) => [f.path, f]));
    expect(byPath["src/new-name.ts"]).toMatchObject({
      status: "renamed",
      previousPath: "src/old-name.ts",
      patch: null,
    });
    expect(byPath["gone.ts"]).toMatchObject({ status: "deleted", deletions: 4 });
    expect(byPath["logo.png"]).toMatchObject({ status: "added", patch: null, previousPath: null });
    expect(byPath["src/a.ts"].contentKey).toBe(
      contentKey({
        patch: PATCH,
        status: "modified",
        previousPath: null,
        additions: 1,
        deletions: 0,
      }),
    );

    const argv = gh.calls();
    expect(argv.every((a) => a.startsWith("api --hostname github.com "))).toBe(true);
    expect(
      argv.some(
        (a) => a.includes("--paginate --slurp") && a.includes("pulls/12/files?per_page=100"),
      ),
    ).toBe(true);
    expect(argv.some((a) => a.includes("compare/" + BASE + "..." + HEAD))).toBe(true);

    // The second read of the same head comes from storage: details again, no files or compare.
    const before = gh.calls().length;
    const again = await api("/api/review/github%3Aacme%2Fapp%2312?view=real");
    expect(again.body.diff.fetchedAt).toBe(diff.fetchedAt);
    const added = gh.calls().slice(before).join("\n");
    expect(added).not.toContain("/files");
    expect(added).not.toContain("compare/");
    const row = cli.db.prepare("SELECT view, effective_base, head_sha FROM review_diff").all();
    expect(row).toEqual([{ view: "real", effective_base: "", head_sha: HEAD }]);

    // A new push reads the diff again under the new head.
    gh.set(ghRoutes({ pull: { head: { sha: NEWHEAD, ref: "feat/x" }, changed_files: 5 } }));
    const next = await api("/api/review/github%3Aacme%2Fapp%2312?view=real");
    expect(next.body.diff.headSha).toBe(NEWHEAD);
    expect(cli.db.prepare("SELECT COUNT(*) AS n FROM review_diff").get()).toEqual({ n: 2 });
  });

  it("marks the list truncated when GitHub reports more changed files than it listed", async () => {
    const gh = fakeGh(
      dir,
      ghRoutes({
        pull: { changed_files: 3100 },
        files: [
          [
            {
              filename: "a.ts",
              status: "added",
              additions: 1,
              deletions: 0,
              patch: "@@ -0,0 +1 @@\n+a\n",
            },
          ],
        ],
      }),
    );
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312?view=real");
    expect(r.body.diff.truncated).toBe(true);
    expect(r.body.diff.note).toBe("GitHub listed 1 of this PR's files; the rest are on GitHub.");
  });

  it("defaults to effective, and rejects an unknown view", async () => {
    const gh = fakeGh(dir, [...ghEff(), ...ghRoutes()]);
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312");
    expect(r.body.diff.view).toBe("effective");
    expect((await api("/api/review/github%3Aacme%2Fapp%2312?view=other")).status).toBe(400);
  });

  it("passes the host of a GitHub Enterprise id", async () => {
    const gh = fakeGh(dir, ghRoutes());
    await boot({ gh: gh.path });
    await api("/api/review/github%3Aghe.example.com%2Facme%2Fapp%2312?view=real");
    expect(gh.calls()[0]).toMatch(/^api --hostname ghe\.example\.com repos\/acme\/app\/pulls\/12$/);
  });

  it("reads file text, caches it, and answers 404, 400 and too-large", async () => {
    const gh = fakeGh(dir, ghRoutes());
    await boot({ gh: gh.path });
    const url = `/api/review/github%3Aacme%2Fapp%2312/content?path=src%2Fa.ts&sha=${HEAD}`;
    const r = await api(url);
    expect(r.status).toBe(200);
    expect(r.type).toContain("text/plain");
    expect(r.body).toBe("const a = 1;\n");
    expect(gh.calls().at(-1)).toBe(
      `api --hostname github.com -H Accept: application/vnd.github.raw repos/acme/app/contents/src/a.ts?ref=${HEAD}`,
    );
    const n = gh.calls().length;
    expect((await api(url)).body).toBe("const a = 1;\n");
    expect(gh.calls().length).toBe(n);
    expect(cli.db.prepare("SELECT repo, commit_sha, path FROM review_content").all()).toEqual([
      { repo: "github:github.com/acme/app", commit_sha: HEAD, path: "src/a.ts" },
    ]);

    const missing = await api(
      `/api/review/github%3Aacme%2Fapp%2312/content?path=nope.ts&sha=${HEAD}`,
    );
    expect(missing.status).toBe(404);
    const bad = await api("/api/review/github%3Aacme%2Fapp%2312/content?path=src%2Fa.ts&sha=main");
    expect(bad.status).toBe(400);
    expect((await api("/api/review/github%3Aacme%2Fapp%2312/content?sha=" + HEAD)).status).toBe(
      400,
    );
    const big = await api(`/api/review/github%3Aacme%2Fapp%2312/content?path=big.txt&sha=${HEAD}`);
    expect(big.status).toBe(413);
    expect(cli.db.prepare("SELECT COUNT(*) AS n FROM review_content").get()).toEqual({ n: 1 });
  });

  it("answers the head with one details call", async () => {
    const gh = fakeGh(dir, ghRoutes());
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312/head");
    expect(r.body).toEqual({ headSha: HEAD });
    expect(gh.calls()).toEqual(["api --hostname github.com repos/acme/app/pulls/12"]);
  });

  it("turns a 404 into the can't-read message, 502", async () => {
    const gh = fakeGh(dir, []);
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2399");
    expect(r.status).toBe(502);
    expect(r.body.error.message).toBe(
      "Axiom can't read github:acme/app#99: no such PR, or your gh login has no access to the repo",
    );
  });

  it("treats a 403 that is not a rate limit like a 404", async () => {
    const gh = fakeGh(dir, [
      { match: "pulls/12", stderr: "gh: Resource not accessible (HTTP 403)", exit: 1 },
    ]);
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312");
    expect(r.status).toBe(502);
    expect(r.body.error.message).toMatch(/^Axiom can't read/);
  });

  it("passes other gh messages through as 502", async () => {
    const gh = fakeGh(dir, [
      {
        match: "pulls/12",
        stderr: "gh: To get started with GitHub CLI, please run: gh auth login",
        exit: 1,
      },
    ]);
    await boot({ gh: gh.path });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312");
    expect(r.status).toBe(502);
    expect(r.body.error.message).toMatch(/gh auth login/);
  });

  it("reports a missing gh", async () => {
    await boot({ gh: join(dir, "no-such-gh") });
    const r = await api("/api/review/github%3Aacme%2Fapp%2312");
    expect(r.status).toBe(502);
    expect(r.body.error.message).toMatch(/^gh is not installed or cannot be run/);
  });

  it("rejects an id that is not a review id", async () => {
    await boot();
    expect((await api("/api/review/hello")).status).toBe(400);
    expect((await api("/api/review/https%3A%2F%2Fgithub.com%2Fa%2Fb%2Fpull%2F1")).status).toBe(400);
  });

  it("counts approvals from each user's latest decisive review", () => {
    expect(
      countApprovals([
        { user: { login: "a" }, state: "APPROVED" },
        { user: { login: "a" }, state: "COMMENTED" },
        { user: { login: "b" }, state: "APPROVED" },
        { user: { login: "b" }, state: "DISMISSED" },
        { user: { login: "c" }, state: "CHANGES_REQUESTED" },
        { user: null, state: "APPROVED" },
      ]),
    ).toBe(1);
  });
});

// ---- viewed ---------------------------------------------------------------

describe("viewed marks", () => {
  it("saves, lists and removes ticks, per PR", async () => {
    await boot();
    const id = "github%3Aacme%2Fapp%2312";
    const key = "0123456789abcdef0123";
    expect((await api(`/api/review/${id}/viewed`)).body).toEqual([]);
    const put = await api(`/api/review/${id}/viewed`, {
      method: "PUT",
      body: {
        viewed: true,
        files: [
          { path: "src/a.ts", contentKey: key },
          { path: "b.ts", contentKey: key },
        ],
      },
    });
    expect(put.status).toBe(200);
    const list = (await api(`/api/review/${id}/viewed`)).body;
    expect(list.map((m: Any) => [m.path, m.contentKey])).toEqual([
      ["b.ts", key],
      ["src/a.ts", key],
    ]);
    expect(list[0].at).toMatch(/^\d{4}-/);

    // A new key replaces the old one; other PRs are untouched.
    const key2 = "fedcba9876543210fedc";
    await api(`/api/review/${id}/viewed`, {
      method: "PUT",
      body: { viewed: true, files: [{ path: "b.ts", contentKey: key2 }] },
    });
    await api("/api/review/github%3Aacme%2Fapp%2313/viewed", {
      method: "PUT",
      body: { viewed: true, files: [{ path: "b.ts", contentKey: key }] },
    });
    expect(
      (await api(`/api/review/${id}/viewed`)).body.find((m: Any) => m.path === "b.ts").contentKey,
    ).toBe(key2);

    await api(`/api/review/${id}/viewed`, {
      method: "PUT",
      body: { viewed: false, files: [{ path: "b.ts", contentKey: key2 }] },
    });
    expect((await api(`/api/review/${id}/viewed`)).body.map((m: Any) => m.path)).toEqual([
      "src/a.ts",
    ]);
    expect((await api("/api/review/github%3Aacme%2Fapp%2313/viewed")).body).toHaveLength(1);
  });

  it("rejects a bad body", async () => {
    await boot();
    const id = "github%3Aacme%2Fapp%2312";
    for (const body of [
      {},
      { viewed: true },
      { viewed: true, files: [{ path: "a", contentKey: "short" }] },
      { viewed: true, files: [], extra: 1 },
    ]) {
      expect((await api(`/api/review/${id}/viewed`, { method: "PUT", body })).status).toBe(400);
    }
  });
});

// ---- Effective diff (R5) --------------------------------------------------

const MERGE = "e".repeat(40);
const EFF_BASE = "f".repeat(40);
const GHID = "/api/review/github%3Aacme%2Fapp%2312";
const EFF_PATCH = "@@ -1 +1,2 @@\n a\n+merged\n";

function ghEff(
  over: { parents?: unknown; files?: unknown; commit?: GhRoute; compare?: GhRoute } = {},
): GhRoute[] {
  return [
    over.commit ?? {
      match: `commits/${MERGE}`,
      stdout: { parents: over.parents ?? [{ sha: EFF_BASE }, { sha: HEAD }] },
    },
    over.compare ?? {
      match: `compare/${EFF_BASE}...${MERGE}`,
      stdout: over.files ?? [
        {
          files: [
            {
              filename: "src/a.ts",
              status: "modified",
              additions: 1,
              deletions: 0,
              patch: EFF_PATCH,
            },
          ],
        },
        {
          files: [{ filename: "src/b.ts", status: "added", additions: 0, deletions: 0 }],
        },
      ],
    },
  ];
}

describe("effective diff, GitHub", () => {
  it("serves the test merge's compare, stored by effective base, and refetches it every read", async () => {
    const gh = fakeGh(dir, [...ghEff(), ...ghRoutes()]);
    await boot({ gh: gh.path });
    const r = await api(`${GHID}?view=effective`);
    expect(r.status).toBe(200);
    const d = r.body.diff;
    expect(d).toMatchObject({
      view: "effective",
      baseSha: EFF_BASE,
      effectiveBase: EFF_BASE,
      headSha: HEAD,
      truncated: false,
      note: null,
    });
    expect(d.files.map((f: Any) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(
      gh
        .calls()
        .some(
          (c) =>
            c.includes("--paginate --slurp") &&
            c.includes(`compare/${EFF_BASE}...${MERGE}?per_page=100`),
        ),
    ).toBe(true);
    expect(cli.db.prepare("SELECT view, effective_base FROM review_diff").all()).toEqual([
      { view: "effective", effective_base: EFF_BASE },
    ]);
    // Head unchanged: the compare is read again.
    const n = () => gh.calls().filter((c) => c.includes("compare/" + EFF_BASE)).length;
    const before = n();
    await api(`${GHID}?view=effective`);
    expect(n()).toBe(before + 1);
    // The real view still works from its own row.
    const real = await api(`${GHID}?view=real`);
    expect(real.body.diff).toMatchObject({ view: "real", effectiveBase: null, note: null });
    expect(real.body.diff.files).toHaveLength(5);
  });

  const reasons: Array<[string, GhRoute[], string]> = [
    [
      "not open",
      ghRoutes({ pull: { state: "closed", merged: true } }),
      "only an open PR has a test merge",
    ],
    ["conflicts", ghRoutes({ pull: { mergeable: false } }), "the PR has conflicts"],
    [
      "no test merge yet",
      ghRoutes({ pull: { merge_commit_sha: null } }),
      "GitHub hasn't made a test merge yet",
    ],
    [
      "mergeable unknown",
      ghRoutes({ pull: { mergeable: null } }),
      "GitHub hasn't made a test merge yet",
    ],
  ];
  for (const [name, routes, reason] of reasons) {
    it(`falls back to the real diff: ${name}`, async () => {
      const gh = fakeGh(dir, [...ghEff(), ...routes]);
      await boot({ gh: gh.path });
      const r = await api(`${GHID}?view=effective`);
      expect(r.body.diff).toMatchObject({ view: "real", note: reason, effectiveBase: null });
      expect(r.body.diff.files).toHaveLength(5);
    });
  }

  it("falls back when the test merge is from before the latest push", async () => {
    const gh = fakeGh(dir, [
      ...ghEff({ parents: [{ sha: EFF_BASE }, { sha: NEWHEAD }] }),
      ...ghRoutes(),
    ]);
    await boot({ gh: gh.path });
    const r = await api(`${GHID}?view=effective`);
    expect(r.body.diff).toMatchObject({
      view: "real",
      note: "the test merge is from before the latest push",
    });
  });

  it("says the test merge couldn't be read when nothing is stored", async () => {
    const gh = fakeGh(dir, ghRoutes());
    await boot({ gh: gh.path });
    const r = await api(`${GHID}?view=effective`);
    expect(r.body.diff).toMatchObject({ view: "real", note: "the test merge couldn't be read" });
  });

  it("stands in the last stored effective diff when the platform can't be read", async () => {
    const gh = fakeGh(dir, [...ghEff(), ...ghRoutes()]);
    await boot({ gh: gh.path });
    const first = await api(`${GHID}?view=effective`);
    gh.set([
      { match: `commits/${MERGE}`, stderr: "gh: server error (HTTP 500)", exit: 1 },
      ...ghRoutes(),
    ]);
    const r = await api(`${GHID}?view=effective`);
    expect(r.body.diff.view).toBe("effective");
    expect(r.body.diff.effectiveBase).toBe(EFF_BASE);
    expect(r.body.diff.fetchedAt).toBe(first.body.diff.fetchedAt);
    expect(r.body.diff.note).toMatch(
      /^the test merge couldn't be read; showing the last effective diff/,
    );
    expect(r.body.diff.files.map((f: Any) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("marks truncation at the 300-file cap", async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({
      filename: `f${i}.ts`,
      status: "added",
      additions: 1,
      deletions: 0,
      patch: "@@ -0,0 +1 @@\n+x\n",
    }));
    const gh = fakeGh(dir, [
      ...ghEff({ files: [{ files: many.slice(0, 100) }, { files: many.slice(100, 300) }] }),
      ...ghRoutes({ pull: { changed_files: 350 } }),
    ]);
    await boot({ gh: gh.path });
    const r = await api(`${GHID}?view=effective`);
    expect(r.body.diff.files).toHaveLength(300);
    expect(r.body.diff.truncated).toBe(true);
    expect(r.body.diff.note).toBe("GitHub listed 300 of this PR's files; the rest are on GitHub.");
  });

  it("lets viewed ticks follow whichever diff is shown", async () => {
    const gh = fakeGh(dir, [...ghEff(), ...ghRoutes()]);
    await boot({ gh: gh.path });
    const r = await api(`${GHID}?view=effective`);
    const f = r.body.diff.files[0];
    const put = await api(`${GHID}/viewed`, {
      method: "PUT",
      body: { viewed: true, files: [{ path: f.path, contentKey: f.contentKey }] },
    });
    expect(put.body).toHaveLength(1);
    const real = await api(`${GHID}?view=real`);
    const same = real.body.diff.files.find((x: Any) => x.path === f.path);
    expect(same.contentKey).not.toBe(f.contentKey);
  });
});

// ---- GitLab ---------------------------------------------------------------

const GLID = "gitlab%3Agitlab.example.com%2Fgroup%2Fsub%2Fproj%2134";
const GLP = "projects/group%2Fsub%2Fproj";

const glMr = (over: Record<string, unknown> = {}) => ({
  title: "Fix it",
  author: { username: "zed" },
  source_branch: "fix",
  target_branch: "main",
  sha: HEAD,
  diff_refs: { base_sha: MBASE, start_sha: BASE, head_sha: HEAD },
  state: "opened",
  draft: true,
  has_conflicts: false,
  changes_count: "4",
  web_url: "https://gitlab.example.com/group/sub/proj/-/merge_requests/34",
  ...over,
});

const glDiffs = [
  {
    old_path: "src/a.ts",
    new_path: "src/a.ts",
    new_file: false,
    renamed_file: false,
    deleted_file: false,
    diff: "@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d\n e\n",
    collapsed: false,
    too_large: false,
  },
  {
    old_path: "old.ts",
    new_path: "new.ts",
    new_file: false,
    renamed_file: true,
    deleted_file: false,
    diff: "",
    collapsed: false,
    too_large: false,
  },
  {
    old_path: "big.ts",
    new_path: "big.ts",
    new_file: false,
    renamed_file: false,
    deleted_file: false,
    diff: "",
    collapsed: false,
    too_large: true,
  },
  {
    old_path: "gen.ts",
    new_path: "gen.ts",
    new_file: true,
    renamed_file: false,
    deleted_file: false,
    diff: "@@ -0,0 +1 @@\n+x\n",
    collapsed: true,
    too_large: false,
  },
];

function glRoutes(
  over: { mr?: Record<string, unknown>; diffs?: unknown; approvals?: GhRoute } = {},
): GhRoute[] {
  return [
    {
      match: "repository/files/src%2Fa.ts?ref=" + HEAD,
      stdout: {
        content: Buffer.from("let a = 1;\n").toString("base64"),
        size: 11,
        encoding: "base64",
      },
    },
    {
      match: "repository/files/huge.txt",
      stdout: { content: "", size: 2_000_000, encoding: "base64" },
    },
    { match: "merge_requests/34/diffs", stdout: over.diffs ?? glDiffs },
    over.approvals ?? {
      match: "merge_requests/34/approvals",
      stdout: { approved_by: [{ user: {} }, { user: {} }] },
    },
    { match: "merge_requests/34", stdout: glMr(over.mr) },
  ];
}

describe("GitLab through glab", () => {
  it("reads the MR and diff: counts from patches, no-patch files, renames", async () => {
    const glab = fakeGlab(dir, glRoutes());
    await boot({ glab: glab.path });
    const r = await api(`/api/review/${GLID}?view=real`);
    expect(r.status).toBe(200);
    expect(r.body.pr).toMatchObject({
      id: "gitlab:gitlab.example.com/group/sub/proj!34",
      title: "Fix it",
      author: "zed",
      headBranch: "fix",
      baseBranch: "main",
      headSha: HEAD,
      baseSha: MBASE,
      state: "open",
      draft: true,
      approvals: 2,
      changedFiles: 4,
      webUrl: "https://gitlab.example.com/group/sub/proj/-/merge_requests/34",
    });
    const d = r.body.diff;
    expect(d).toMatchObject({
      platform: "gitlab",
      headSha: HEAD,
      baseSha: MBASE,
      truncated: false,
      view: "real",
    });
    const f = Object.fromEntries(d.files.map((x: Any) => [x.path, x]));
    expect(f["src/a.ts"]).toMatchObject({
      status: "modified",
      additions: 2,
      deletions: 1,
      role: "application",
    });
    expect(f["new.ts"]).toMatchObject({
      status: "renamed",
      previousPath: "old.ts",
      patch: null,
      additions: 0,
    });
    expect(f["big.ts"]).toMatchObject({ patch: null, status: "modified" });
    expect(f["gen.ts"]).toMatchObject({ patch: null, status: "added" });
    expect(f["gen.ts"].contentKey).toMatch(/^[0-9a-f]{20}$/);

    const calls = glab.calls();
    expect(calls).toContain(`api --hostname gitlab.example.com ${GLP}/merge_requests/34`);
    expect(calls).toContain(`api --hostname gitlab.example.com ${GLP}/merge_requests/34/approvals`);
    expect(calls).toContain(
      `api --hostname gitlab.example.com --paginate ${GLP}/merge_requests/34/diffs?per_page=100`,
    );
    expect(calls.join(" ")).not.toMatch(/ -[fFX] /);
    for (const e of glab.envs()) {
      expect(e.prompt).toBe("1");
      expect(e.color).toBe("1");
      expect(realpathSync(e.cwd)).toBe(realpathSync(join(tmpdir(), "axiom-review-scratch")));
    }
  });

  it("marks truncation from changes_count, including 1000+", async () => {
    let glab = fakeGlab(dir, glRoutes({ mr: { changes_count: "1000+" } }));
    await boot({ glab: glab.path });
    let r = await api(`/api/review/${GLID}?view=real`);
    expect(r.body.pr.changedFiles).toBe(1000);
    expect(r.body.pr.changedFilesCapped).toBe(true);
    expect(r.body.diff.truncated).toBe(true);
    expect(r.body.diff.note).toBe("GitLab listed 4 of this MR's files; the rest are on GitLab.");
    glab = fakeGlab(dir, glRoutes({ mr: { changes_count: "9" } }));
    glab.set(
      glRoutes({
        mr: { changes_count: "9", sha: NEWHEAD, diff_refs: { base_sha: MBASE, head_sha: NEWHEAD } },
      }),
    );
    r = await api(`/api/review/${GLID}?view=real`);
    expect(r.body.diff.truncated).toBe(true);
  });

  it("merges --paginate output printed as several arrays", () => {
    const a = [{ n: 1 }, { n: 2 }];
    const b = [{ n: 3 }];
    expect(parseGlabJson(JSON.stringify(a) + JSON.stringify(b))).toEqual([...a, ...b]);
    expect(parseGlabJson(JSON.stringify(a) + "\n" + JSON.stringify(b) + "\n")).toEqual([
      ...a,
      ...b,
    ]);
    expect(parseGlabJson(JSON.stringify([...a, ...b]))).toEqual([...a, ...b]);
    expect(parseGlabJson('[{"s":"a]b[\\"c"}][{"s":"}"}]')).toEqual([{ s: 'a]b["c' }, { s: "}" }]);
    expect(parseGlabJson("[]")).toEqual([]);
    expect(() => parseGlabJson("not json")).toThrow(/did not return JSON/);
    expect(() => parseGlabJson("[{")).toThrow(/did not return JSON/);
  });

  it("reads a diff printed as concatenated pages", async () => {
    const glab = fakeGlab(
      dir,
      glRoutes({ diffs: JSON.stringify(glDiffs.slice(0, 2)) + JSON.stringify(glDiffs.slice(2)) }),
    );
    await boot({ glab: glab.path });
    const r = await api(`/api/review/${GLID}?view=real`);
    expect(r.body.diff.files).toHaveLength(4);
  });

  it("counts a project without approvals as zero", async () => {
    const glab = fakeGlab(
      dir,
      glRoutes({ approvals: { match: "approvals", stderr: "glab: 403 Forbidden", exit: 1 } }),
    );
    await boot({ glab: glab.path });
    const r = await api(`/api/review/${GLID}?view=real`);
    expect(r.status).toBe(200);
    expect(r.body.pr.approvals).toBe(0);
  });

  it("reads file text from the JSON files endpoint (base64), 404 and too-large included", async () => {
    const glab = fakeGlab(dir, glRoutes());
    await boot({ glab: glab.path });
    const base = `/api/review/${GLID}/content?sha=${HEAD}&path=`;
    const ok = await api(base + "src%2Fa.ts");
    expect(ok.status).toBe(200);
    expect(ok.body).toBe("let a = 1;\n");
    expect(glab.calls().at(-1)).toBe(
      `api --hostname gitlab.example.com ${GLP}/repository/files/src%2Fa.ts?ref=${HEAD}`,
    );
    expect((await api(base + "missing.ts")).status).toBe(404);
    expect((await api(base + "huge.txt")).status).toBe(413);
    expect(cli.db.prepare("SELECT repo FROM review_content").all()).toEqual([
      { repo: "gitlab:gitlab.example.com/group/sub/proj" },
    ]);
  });

  it("answers the head from the MR's sha", async () => {
    const glab = fakeGlab(dir, glRoutes());
    await boot({ glab: glab.path });
    expect((await api(`/api/review/${GLID}/head`)).body).toEqual({ headSha: HEAD });
  });

  it("sorts glab's errors", async () => {
    await boot({ glab: fakeGlab(dir, []).path });
    let r = await api(`/api/review/${GLID}`);
    expect(r.status).toBe(502);
    expect(r.body.error.message).toBe(
      "Axiom can't read gitlab:gitlab.example.com/group/sub/proj!34: no such PR, or your glab login has no access to the repo",
    );
    for (const [stderr, expected] of [
      ["glab: 401 Unauthorized", /401 Unauthorized/],
      ["glab: 429 Too Many Requests", /429/],
      ["glab: 403 Forbidden", /^Axiom can't read/],
    ] as const) {
      fakeGlab(dir, [{ match: "merge_requests/34", stderr, exit: 1 }]);
      r = await api(`/api/review/${GLID}`);
      expect(r.status).toBe(502);
      expect(r.body.error.message).toMatch(expected);
    }
  });

  it("reports a missing glab", async () => {
    await boot({ glab: join(dir, "no-such-glab") });
    const r = await api(`/api/review/${GLID}`);
    expect(r.status).toBe(502);
    expect(r.body.error.message).toMatch(/^glab is not installed or cannot be run/);
  });
});

// ---- keys and prune ---------------------------------------------------------

const GL_MERGE = "9".repeat(40);

function glEff(
  over: { merge?: GhRoute; commit?: GhRoute; compare?: GhRoute; parents?: string[] } = {},
): GhRoute[] {
  return [
    over.merge ?? { match: "merge_requests/34/merge_ref", stdout: { commit_id: GL_MERGE } },
    over.commit ?? {
      match: `repository/commits/${GL_MERGE}`,
      stdout: { parent_ids: over.parents ?? [EFF_BASE, HEAD] },
    },
    over.compare ?? {
      match: `repository/compare?from=${EFF_BASE}&to=${GL_MERGE}&straight=true`,
      stdout: { compare_timeout: false, diffs: glDiffs },
    },
  ];
}

describe("effective diff, GitLab", () => {
  it("serves the merge ref's compare with counts from patches", async () => {
    const glab = fakeGlab(dir, [...glEff(), ...glRoutes()]);
    await boot({ glab: glab.path });
    const r = await api(`/api/review/${GLID}?view=effective`);
    expect(r.body.diff).toMatchObject({
      view: "effective",
      effectiveBase: EFF_BASE,
      baseSha: EFF_BASE,
      truncated: false,
      note: null,
    });
    const f = Object.fromEntries(r.body.diff.files.map((x: Any) => [x.path, x]));
    expect(f["src/a.ts"]).toMatchObject({ additions: 2, deletions: 1 });
    expect(f["big.ts"].patch).toBeNull();
    const n = () => glab.calls().filter((c) => c.includes("repository/compare")).length;
    const before = n();
    await api(`/api/review/${GLID}?view=effective`);
    expect(n()).toBe(before + 1);
  });

  it("marks compare_timeout as truncated", async () => {
    const glab = fakeGlab(dir, [
      ...glEff({
        compare: {
          match: "repository/compare?from=",
          stdout: { compare_timeout: true, diffs: glDiffs },
        },
      }),
      ...glRoutes(),
    ]);
    await boot({ glab: glab.path });
    const r = await api(`/api/review/${GLID}?view=effective`);
    expect(r.body.diff.truncated).toBe(true);
    expect(r.body.diff.view).toBe("effective");
  });

  const cases: Array<[string, GhRoute[], string]> = [
    ["not open", glRoutes({ mr: { state: "merged" } }), "only an open MR has a test merge"],
    [
      "conflicts",
      [
        {
          match: "merge_requests/34/merge_ref",
          stderr: 'glab: 400 Bad request - {"message":"Merge request is not mergeable"}',
          exit: 1,
        },
        ...glRoutes(),
      ],
      "the MR has conflicts",
    ],
    [
      "other 400",
      [
        { match: "merge_requests/34/merge_ref", stderr: "glab: 400 Bad request - boom", exit: 1 },
        ...glRoutes(),
      ],
      "the test merge couldn't be read",
    ],
    ["no merge ref", glRoutes(), "the test merge couldn't be read"],
  ];
  for (const [name, routes, reason] of cases) {
    it(`falls back to the real diff: ${name}`, async () => {
      const glab = fakeGlab(dir, routes);
      await boot({ glab: glab.path });
      const r = await api(`/api/review/${GLID}?view=effective`);
      expect(r.body.diff).toMatchObject({ view: "real", note: reason });
      expect(r.body.diff.files).toHaveLength(4);
    });
  }

  it("falls back when the merge ref is from before the latest push", async () => {
    const glab = fakeGlab(dir, [...glEff({ parents: [EFF_BASE, NEWHEAD] }), ...glRoutes()]);
    await boot({ glab: glab.path });
    const r = await api(`/api/review/${GLID}?view=effective`);
    expect(r.body.diff).toMatchObject({
      view: "real",
      note: "the test merge is from before the latest push",
    });
  });

  it("stands in the stored effective diff when the platform can't be read", async () => {
    const glab = fakeGlab(dir, [...glEff(), ...glRoutes()]);
    await boot({ glab: glab.path });
    await api(`/api/review/${GLID}?view=effective`);
    glab.set([
      { match: "repository/commits/", stderr: "glab: 500 Server Error", exit: 1 },
      ...glEff(),
      ...glRoutes(),
    ]);
    const r = await api(`/api/review/${GLID}?view=effective`);
    expect(r.body.diff.view).toBe("effective");
    expect(r.body.diff.note).toMatch(/showing the last effective diff/);
  });
});

describe("contentKey", () => {
  const f = {
    patch: PATCH,
    status: "modified" as const,
    previousPath: null,
    additions: 1,
    deletions: 0,
  };
  it("is 20 hex chars of the patch, or of status, previous path and counts without one", () => {
    expect(contentKey(f)).toMatch(/^[0-9a-f]{20}$/);
    expect(contentKey({ ...f, patch: PATCH + "+z\n" })).not.toBe(contentKey(f));
    expect(contentKey({ ...f, additions: 9 })).toBe(contentKey(f));
    const none = { ...f, patch: null };
    expect(contentKey(none)).not.toBe(contentKey(f));
    expect(contentKey({ ...none, previousPath: "x" })).not.toBe(contentKey(none));
    expect(contentKey({ ...none, additions: 2 })).not.toBe(contentKey(none));
    expect(contentKey({ ...none, status: "renamed" })).not.toBe(contentKey(none));
    expect(contentKey(none)).toBe(contentKey({ ...none }));
  });
});

describe("daily prune", () => {
  it("deletes cached rows past 30 days and never viewed marks", () => {
    cli = openDatabase(join(dir, "p.db"));
    const db = cli.db;
    const old = "2026-01-01T00:00:00.000Z";
    const fresh = "2026-02-10T00:00:00.000Z";
    const now = new Date("2026-02-15T00:00:00.000Z");
    for (const at of [old, fresh]) {
      db.prepare(
        "INSERT INTO review_diff (pr_id, head_sha, view, base_sha, files, fetched_at) VALUES ('p', ?, 'real', 'b', '[]', ?)",
      ).run(at, at);
      db.prepare(
        "INSERT INTO review_content (repo, commit_sha, path, content, fetched_at) VALUES ('r', 'c', ?, 't', ?)",
      ).run(at, at);
      db.prepare(
        "INSERT INTO review_plan (pr_id, head_sha, status, created_at) VALUES ('p', ?, 'ready', ?)",
      ).run(at, at);
      db.prepare(
        "INSERT INTO review_question (id, pr_id, head_sha, path, side, start_line, end_line, thread_id, question, status, created_at) VALUES (?, 'p', 'h', 'f', 'new', 1, 2, 't', 'q', 'done', ?)",
      ).run(at, at);
      db.prepare(
        "INSERT INTO review_viewed (pr_id, path, content_key, at) VALUES ('p', ?, 'k', ?)",
      ).run(at, at);
    }
    expect(pruneReview(db, now)).toBe(4);
    for (const t of ["review_diff", "review_content", "review_plan", "review_question"]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 1 });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM review_viewed").get()).toEqual({ n: 2 });
  });

  it("runs at most once a day", () => {
    cli = openDatabase(join(dir, "p.db"));
    let t = new Date("2026-02-15T00:00:00.000Z");
    const pruner = new ReviewPruner(cli.db, () => t);
    const insert = () =>
      cli.db
        .prepare(
          "INSERT INTO review_content (repo, commit_sha, path, content, fetched_at) VALUES ('r', 'c', ?, 't', '2026-01-01T00:00:00.000Z')",
        )
        .run(String(Math.random()));
    insert();
    expect(pruner.runIfDue()).toBe(1);
    insert();
    t = new Date(t.getTime() + 3600_000);
    expect(pruner.runIfDue()).toBe(0);
    t = new Date(t.getTime() + 24 * 3600_000);
    expect(pruner.runIfDue()).toBe(1);
  });
});
