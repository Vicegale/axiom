import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../index.js";
import { fakeGh, fakeGlab, type GhRoute } from "../steward/test-fakes.js";

// biome-ignore lint/suspicious/noExplicitAny: JSON bodies in tests
type Any = any;

let dir: string;
let server: RunningServer;

async function boot(opts: { gh?: string; glab?: string } = {}) {
  server = await startServer({
    dbPath: join(dir, "axiom.db"),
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
  dir = mkdtempSync(join(tmpdir(), "axiom-review-repos-"));
});
afterEach(async () => {
  await server?.close();
  server = undefined as unknown as RunningServer;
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
  return { status: res.status, body };
}

const HEAD = "a".repeat(40);
const pull = (n: number, title: string, login: string) => ({
  title,
  user: { login },
  head: { sha: HEAD, ref: "feat/x" },
  base: { sha: "b".repeat(40), ref: "main" },
  state: "open",
  merged: false,
  draft: false,
  changed_files: 0,
  html_url: `https://github.com/acme/app/pull/${n}`,
  merge_commit_sha: null,
  mergeable: true,
});
const openRoute: GhRoute = {
  match: "repos/acme/app/pulls?state=open",
  stdout: [
    {
      number: 7,
      title: "Older",
      user: { login: "bob" },
      draft: true,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
      html_url: "https://github.com/acme/app/pull/7",
    },
    {
      number: 9,
      title: "Newer",
      user: { login: "ann" },
      draft: false,
      created_at: "2026-12-03T00:00:00Z",
      updated_at: "2026-12-05T00:00:00Z",
      html_url: "https://github.com/acme/app/pull/9",
    },
  ],
};
const prRoutes = (n: number, title: string, login: string): GhRoute[] => [
  { match: `pulls/${n}/files`, stdout: [[]] },
  { match: `pulls/${n}/reviews`, stdout: [[]] },
  { match: `pulls/${n}`, stdout: pull(n, title, login) },
];

describe("the Review page's repos and recent PRs", () => {
  it("adds, lists and removes repos, refusing what is not a repo", async () => {
    await boot();
    expect((await api("/api/review/repos")).body).toEqual({ repos: [] });
    const added = await api("/api/review/repos", {
      method: "POST",
      body: { repo: "https://github.com/acme/app/pull/3" },
    });
    expect(added.status).toBe(201);
    expect(added.body.repo).toMatchObject({
      key: "github:github.com/acme/app",
      label: "acme/app",
      platform: "github",
    });
    await api("/api/review/repos", { method: "POST", body: { repo: "gitlab:gl.io/g/p" } });
    const list = (await api("/api/review/repos")).body.repos.map((r: Any) => r.label);
    expect(list.sort()).toEqual(["acme/app", "gl.io/g/p"]);
    expect(
      (await api("/api/review/repos", { method: "POST", body: { repo: "nonsense" } })).status,
    ).toBe(400);
    const del = await api(`/api/review/repos?repo=${encodeURIComponent("gitlab:gl.io/g/p")}`, {
      method: "DELETE",
    });
    expect(del.status).toBe(200);
    expect((await api("/api/review/repos")).body.repos).toHaveLength(1);
    expect(
      (
        await api(`/api/review/repos?repo=${encodeURIComponent("gitlab:gl.io/g/p")}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(404);
  });

  it("opening a PR adds its repo and puts it on top of Recent", async () => {
    const gh = fakeGh(dir, [...prRoutes(12, "Add the thing", "me"), ...prRoutes(13, "Fix", "ann")]);
    await boot({ gh: gh.path });
    expect((await api("/api/review/github%3Aacme%2Fapp%2312?view=real")).status).toBe(200);
    expect((await api("/api/review/github%3Aacme%2Fapp%2313?view=real")).status).toBe(200);
    expect((await api("/api/review/repos")).body.repos.map((r: Any) => r.key)).toEqual([
      "github:github.com/acme/app",
    ]);
    const recent = (await api("/api/review/recent")).body.recent;
    expect(recent.map((r: Any) => [r.id, r.title, r.author, r.repoLabel, r.number])).toEqual([
      ["github:acme/app#13", "Fix", "ann", "acme/app", 13],
      ["github:acme/app#12", "Add the thing", "me", "acme/app", 12],
    ]);
    // Opening it again moves it back up, once.
    await api("/api/review/github%3Aacme%2Fapp%2312?view=real");
    expect((await api("/api/review/recent")).body.recent.map((r: Any) => r.id)).toEqual([
      "github:acme/app#12",
      "github:acme/app#13",
    ]);
  });

  it("lists a GitHub repo's open PRs with authors, newest-updated first", async () => {
    const gh = fakeGh(dir, [openRoute]);
    await boot({ gh: gh.path });
    const r = await api(`/api/review/repos/prs?repo=${encodeURIComponent("acme/app")}`);
    expect(r.status).toBe(200);
    expect(r.body.prs).toEqual([
      expect.objectContaining({
        id: "github:acme/app#9",
        title: "Newer",
        author: "ann",
        draft: false,
      }),
      expect.objectContaining({
        id: "github:acme/app#7",
        title: "Older",
        author: "bob",
        draft: true,
      }),
    ]);
    expect(gh.calls()[0]).toBe(
      "api --hostname github.com repos/acme/app/pulls?state=open&sort=updated&direction=desc&per_page=100",
    );
    expect((await api("/api/review/repos/prs?repo=nope")).status).toBe(400);
  });

  it("says plainly when the repo can't be read", async () => {
    const gh = fakeGh(dir, [
      { match: "pulls?state=open", stderr: "gh: Not Found (HTTP 404)", exit: 1 },
    ]);
    await boot({ gh: gh.path });
    const r = await api(`/api/review/repos/prs?repo=${encodeURIComponent("acme/gone")}`);
    expect(r.status).toBe(502);
    expect(r.body.error.message).toMatch(/can't list the open PRs of acme\/gone/);
  });

  it("lists a GitLab project's open MRs", async () => {
    const glab = fakeGlab(dir, [
      {
        match: "merge_requests?state=opened",
        stdout: [
          {
            iid: 4,
            title: "MR four",
            author: { username: "cat" },
            draft: false,
            work_in_progress: true,
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
            web_url: "https://gl.io/g/p/-/merge_requests/4",
          },
        ],
      },
    ]);
    await boot({ glab: glab.path });
    const r = await api(`/api/review/repos/prs?repo=${encodeURIComponent("gitlab:gl.io/g/sub/p")}`);
    expect(r.body.prs).toEqual([
      expect.objectContaining({ id: "gitlab:gl.io/g/sub/p!4", author: "cat", draft: true }),
    ]);
    expect(glab.calls()[0]).toContain("api --hostname gl.io projects/g%2Fsub%2Fp/merge_requests");
  });
});
