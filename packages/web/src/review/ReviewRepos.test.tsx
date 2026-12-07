import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { expectAccessible } from "../test/axe";
import { FakeServer } from "../test/fakeApi";
import { seedTracker } from "../test/seed";
import type { OpenPrItem, RecentPrItem, ReviewRepoItem } from "./types";

const repo = (project: string, platform: "github" | "gitlab" = "github"): ReviewRepoItem => {
  const host = platform === "github" ? "github.com" : "gl.io";
  return {
    key: `${platform}:${host}/${project}`,
    platform,
    host,
    project,
    label: platform === "github" ? project : `${host}/${project}`,
    addedAt: "2026-12-01T00:00:00Z",
    usedAt: "2026-12-01T00:00:00Z",
  };
};

let repos: ReviewRepoItem[];
let prs: Record<string, OpenPrItem[]>;
let recent: RecentPrItem[];
let calls: string[];
let nativeFetch: typeof fetch;

beforeEach(() => {
  window.localStorage.clear();
  const server = new FakeServer();
  seedTracker(server);
  server.install();
  nativeFetch = globalThis.fetch;
  calls = [];
  repos = [repo("acme/app"), repo("g/p", "gitlab")];
  prs = {
    "github:github.com/acme/app": [
      {
        id: "github:acme/app#9",
        number: 9,
        title: "Speed up the parser",
        author: "ann",
        draft: false,
        createdAt: "2026-12-03T00:00:00Z",
        updatedAt: "2026-12-05T00:00:00Z",
        url: "https://github.com/acme/app/pull/9",
      },
      {
        id: "github:acme/app#7",
        number: 7,
        title: "Try a new lexer",
        author: "bob",
        draft: true,
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-02T00:00:00Z",
        url: "https://github.com/acme/app/pull/7",
      },
    ],
    "gitlab:gl.io/g/p": [],
  };
  recent = [
    {
      id: "github:acme/app#12",
      repo: "github:github.com/acme/app",
      repoLabel: "acme/app",
      number: 12,
      title: "Add the export",
      author: "me",
      state: "merged",
      draft: false,
      openedAt: "2026-12-06T00:00:00Z",
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const [path = "", query = ""] = input.split("?");
      const q = new URLSearchParams(query);
      const method = init?.method ?? "GET";
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (path === "/api/review/repos") {
        calls.push(`${method} repos${query ? `?${q.get("repo")}` : ""}`);
        if (method === "GET") return json({ repos });
        if (method === "POST") {
          const body = JSON.parse(String(init?.body)) as { repo: string };
          if (body.repo !== "acme/web") return json({ error: { message: "not a repo" } }, 400);
          const r = repo("acme/web");
          repos = [r, ...repos];
          prs[r.key] = [];
          return json({ repo: r }, 201);
        }
        if (method === "DELETE") {
          repos = repos.filter((r) => r.key !== q.get("repo"));
          return json({ removed: true });
        }
      }
      if (path === "/api/review/repos/prs") {
        const key = q.get("repo") ?? "";
        calls.push(`prs ${key}`);
        return json({ repo: repos.find((r) => r.key === key), prs: prs[key] ?? [] });
      }
      if (path === "/api/review/recent") return json({ recent });
      return nativeFetch(input, init);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function start() {
  render(<App router={{ hook: memoryLocation({ path: "/review" }).hook }} />);
}

describe("the start page, Repos and Recent", () => {
  it("lists the repos, shows the picked one's open PRs with authors, and links each to its review", async () => {
    start();
    fireEvent.click(await screen.findByRole("radio", { name: "Repos" }));
    const list = await screen.findByRole("region", { name: "Open PRs of acme/app" });
    const rows = await within(list).findAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/#9 Speed up the parser.*ann/),
      expect.stringMatching(/#7 Try a new lexer.*draft.*bob/),
    ]);
    expect(
      within(list)
        .getByRole("link", { name: /Speed up the parser/ })
        .getAttribute("href"),
    ).toBe(`/review/${encodeURIComponent("github:acme/app#9")}`);
    // Picking another repo shows its list, and is remembered.
    fireEvent.click(screen.getByRole("button", { name: "gl.io/g/p" }));
    const gl = await screen.findByRole("region", { name: "Open MRs of gl.io/g/p" });
    expect(await within(gl).findByText("No open MRs.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "gl.io/g/p" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(window.localStorage.getItem("axiom-review-repo")).toBe("gitlab:gl.io/g/p");
    await expectAccessible();
  });

  it("adds a typed repo and picks it; refuses what is not one; removes one", async () => {
    start();
    fireEvent.click(await screen.findByRole("radio", { name: "Repos" }));
    const field = await screen.findByLabelText("Add a repo");
    fireEvent.change(field, { target: { value: "nonsense" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("not a repo")).toBeTruthy();
    fireEvent.change(field, { target: { value: "acme/web" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("region", { name: "Open PRs of acme/web" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove acme/app from the list" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "acme/app" })).toBeNull());
    expect(calls).toContain("DELETE repos?github:github.com/acme/app");
  });

  it("Recent lists the PRs opened here, newest first, with repo, author and state", async () => {
    start();
    fireEvent.click(await screen.findByRole("radio", { name: "Recent" }));
    const box = await screen.findByRole("region", { name: "Recently opened" });
    const link = await within(box).findByRole("link", { name: "Add the export" });
    expect(link.getAttribute("href")).toBe(`/review/${encodeURIComponent("github:acme/app#12")}`);
    const row = link.closest("li") as HTMLElement;
    expect(row.textContent).toMatch(/acme\/app #12.*merged.*me/);
    await expectAccessible();
  });
});
