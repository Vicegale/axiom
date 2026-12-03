import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { expectAccessible } from "../test/axe";
import { FakeServer } from "../test/fakeApi";
import { seedTracker } from "../test/seed";
import { file } from "./list/fixtures";
import { clearContentCache } from "./pane/content";
import type { LocalRepo, LocalReviewData, ReviewFile } from "./types";

const REPO = "/home/ada/proj/app";
const WORKTREE = "/home/ada/wt/feature";
const ID = `local:${REPO}:feature/x...main`;
const URL_ID = encodeURIComponent(ID);
const SHORT = `local:${WORKTREE}`;
const TIP = "a".repeat(40);
const SNAP = "d".repeat(40);

let server: FakeServer;
let review: LocalReviewData;
let repo: LocalRepo;
let repoError: string | null;
let token: string;
let calls: string[];
let nativeFetch: typeof fetch;

function local(files: ReviewFile[], over: Partial<LocalReviewData["pr"]> = {}): LocalReviewData {
  return {
    pr: {
      id: ID,
      platform: "local",
      repo: REPO,
      repoName: "app",
      branch: "feature/x",
      base: "main",
      defaultBase: "main",
      worktree: WORKTREE,
      headSha: TIP,
      tipSha: TIP,
      baseSha: "b".repeat(40),
      headToken: TIP,
      uncommitted: { available: true, on: false, hasChanges: false },
      ...over,
    },
    diff: {
      prId: over.id ?? ID,
      platform: "local",
      headSha: over.headSha ?? TIP,
      baseSha: "b".repeat(40),
      files,
      truncated: false,
      fetchedAt: "2026-12-03T10:00:00Z",
      view: "real",
      effectiveBase: null,
      note: null,
    },
  };
}

const FILES = () => [
  file("src/parser.ts", "application", { additions: 40, deletions: 10 }),
  file("src/lexer.ts", "application", {
    previousPath: "src/old-lexer.ts",
    status: "renamed",
  }),
  file("README.md", "documentation"),
];

beforeEach(() => {
  clearContentCache();
  window.localStorage.clear();
  document.title = "";
  server = new FakeServer();
  seedTracker(server);
  server.install();
  nativeFetch = globalThis.fetch;
  review = local(FILES());
  repoError = null;
  token = TIP;
  calls = [];
  repo = {
    repo: REPO,
    name: "app",
    defaultBase: "main",
    branches: [
      { name: "feature/x", tip: TIP, committedAt: "2026-12-03T09:00:00Z", worktree: WORKTREE },
      { name: "wip", tip: "c".repeat(40), committedAt: "2026-12-02T09:00:00Z", worktree: null },
      { name: "main", tip: "b".repeat(40), committedAt: "2026-12-01T09:00:00Z", worktree: REPO },
      { name: "develop", tip: "e".repeat(40), committedAt: "2026-11-01T09:00:00Z", worktree: null },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const [path = "", query = ""] = input.split("?");
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (path.startsWith("/api/review/local/repo")) {
        calls.push(`GET ${input}`);
        const asked = new URLSearchParams(query).get("path");
        if (repoError) return json({ error: { message: repoError } }, 404);
        return asked === REPO || asked === WORKTREE
          ? json(repo)
          : json({ error: { message: "Not a git repo on this machine." } }, 404);
      }
      if (path === "/api/review/settings") {
        return json({ ai: true, plan: { model: "sonnet", effort: "medium" }, timeoutMs: 300_000 });
      }
      if (path === "/api/review/local/suggestions") {
        return json({ repos: [{ repo: REPO, name: "app" }] });
      }
      const m = /^\/api\/review\/([^/]+)(\/[a-z]+)?$/.exec(path);
      if (m && decodeURIComponent(m[1] as string).startsWith("local:")) {
        const id = decodeURIComponent(m[1] as string);
        const sub = m[2] ?? "";
        calls.push(`${init?.method ?? "GET"} ${id}${sub}${query ? `?${query}` : ""}`);
        if (sub === "") return json(review);
        if (sub === "/head") return json({ headSha: TIP, token });
        if (sub === "/content") return new Response("", { status: 404 });
        if (sub === "/viewed") return json([]);
        if (sub === "/questions") return json([]);
        if (sub === "/plan" && init?.method !== "POST") {
          return json({
            status: "none",
            plan: null,
            stale: false,
            error: null,
            startedAt: null,
            model: null,
            enabled: true,
          });
        }
        if (sub === "/plan" && init?.method === "POST") {
          return json({ error: { message: "Nothing to plan" } }, 409);
        }
      }
      return nativeFetch(input, init);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start(path = `/review/${URL_ID}`) {
  const loc = memoryLocation({ path, record: true });
  render(<App router={{ hook: loc.hook, searchHook: loc.searchHook }} />);
  return loc;
}

describe("the start page, Local repo mode", () => {
  it("offers the two modes, remembers the one chosen, and is accessible", async () => {
    const { unmount } = render(<App router={{ hook: memoryLocation({ path: "/review" }).hook }} />);
    expect(await screen.findByLabelText("Paste a GitHub PR or GitLab MR link")).toBeTruthy();
    expect((screen.getByRole("radio", { name: "PR or MR link" }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Local repo" }));
    expect(await screen.findByLabelText("Repo path")).toBeTruthy();
    await expectAccessible();
    unmount();
    render(<App router={{ hook: memoryLocation({ path: "/review" }).hook }} />);
    expect(await screen.findByLabelText("Repo path")).toBeTruthy();
  });

  it("suggests repos, fills the pickers (newest first, worktrees shown) and opens the full id", async () => {
    window.localStorage.setItem("axiom-review-mode", "local");
    const loc = start("/review");
    const path = await screen.findByLabelText("Repo path");
    await waitFor(() =>
      expect(document.querySelector("datalist option")?.getAttribute("value")).toBe(REPO),
    );
    fireEvent.change(path, { target: { value: REPO } });
    const branch = (await screen.findByLabelText("Branch")) as HTMLSelectElement;
    expect([...branch.options].map((o) => o.textContent)).toEqual([
      `feature/x — ${WORKTREE}`,
      "wip",
      `main — ${REPO}`,
      "develop",
    ]);
    // The newest branch that is not the base is chosen; the base starts at the default branch.
    expect(branch.value).toBe("feature/x");
    expect((screen.getByLabelText("Compared with") as HTMLSelectElement).value).toBe("main");
    fireEvent.change(branch, { target: { value: "wip" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() =>
      expect(loc.history?.at(-1)).toBe(`/review/${encodeURIComponent(`local:${REPO}:wip...main`)}`),
    );
  });

  it("remembers the Compared with choice per repo", async () => {
    window.localStorage.setItem("axiom-review-mode", "local");
    const loc = start("/review");
    fireEvent.change(await screen.findByLabelText("Repo path"), { target: { value: REPO } });
    await screen.findByLabelText("Branch");
    fireEvent.change(screen.getByLabelText("Compared with"), { target: { value: "develop" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(loc.history?.at(-1)).toContain("develop"));
    // A later visit starts from it, not from the default branch.
    const second = render(<App router={{ hook: memoryLocation({ path: "/review" }).hook }} />);
    const field = await second.findAllByLabelText("Repo path");
    fireEvent.change(field.at(-1) as HTMLElement, { target: { value: REPO } });
    await waitFor(() =>
      expect((screen.getAllByLabelText("Compared with").at(-1) as HTMLSelectElement).value).toBe(
        "develop",
      ),
    );
  });

  it("shows the server's message inline when the path is not a repo", async () => {
    window.localStorage.setItem("axiom-review-mode", "local");
    start("/review");
    fireEvent.change(await screen.findByLabelText("Repo path"), { target: { value: "/tmp/nope" } });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Not a git repo on this machine."),
    );
    expect(screen.queryByLabelText("Branch")).toBeNull();
  });

  it("opens a raw local: id pasted into the link box", async () => {
    const loc = start("/review");
    fireEvent.change(await screen.findByLabelText("Paste a GitHub PR or GitLab MR link"), {
      target: { value: SHORT },
    });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(loc.history?.at(-1)).toBe(`/review/${encodeURIComponent(SHORT)}`));
  });
});

describe("the local review page", () => {
  it("shows the repo, the branch, Compared with, the worktree and the head, and nothing of a PR", async () => {
    start();
    const head = (await screen.findByRole("region", { name: "app: feature/x" })) as HTMLElement;
    expect(within(head).getByText("app").getAttribute("title")).toBe(REPO);
    expect(head.textContent).toContain("feature/x");
    expect((within(head).getByLabelText("Compared with") as HTMLSelectElement).value).toBe("main");
    expect(head.textContent).toContain(WORKTREE);
    expect(head.textContent).toContain("aaaaaaa");
    expect(head.textContent).toContain("3 files");
    const meta = head.querySelector(".rv-head-text")?.textContent ?? "";
    expect(meta).not.toMatch(/ by |approval|uncommitted|open|merged/);
    expect(screen.queryByRole("link", { name: /Comment or approve/ })).toBeNull();
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(document.title).toContain("app: feature/x");
  });

  it("says not checked out, and offers the repo's other branches as Compared with", async () => {
    review = local(FILES(), {
      worktree: null,
      uncommitted: { available: false, on: false, hasChanges: false },
    });
    start();
    const head = (await screen.findByRole("region", { name: "app: feature/x" })) as HTMLElement;
    expect(head.textContent).toContain("not checked out");
    const base = within(head).getByLabelText("Compared with") as HTMLSelectElement;
    await waitFor(() =>
      expect([...base.options].map((o) => o.value)).toEqual(["main", "wip", "develop"]),
    );
  });

  it("routes to the new id and remembers it when Compared with changes", async () => {
    const loc = start();
    const base = await screen.findByLabelText("Compared with");
    await waitFor(() => expect((base as HTMLSelectElement).options.length).toBeGreaterThan(1));
    fireEvent.change(base, { target: { value: "develop" } });
    await waitFor(() =>
      expect(loc.history?.at(-1)).toBe(
        `/review/${encodeURIComponent(`local:${REPO}:feature/x...develop`)}`,
      ),
    );
    expect(window.localStorage.getItem("axiom-review-local-bases")).toContain("develop");
  });

  it("replaces a short id by the full one, keeping ?file=, and reads the review once", async () => {
    const loc = start(
      `/review/${encodeURIComponent(SHORT)}?file=${encodeURIComponent("src/lexer.ts")}`,
    );
    await screen.findByRole("region", { name: "Diff of src/lexer.ts" });
    await waitFor(() =>
      expect(loc.history?.at(-1)).toBe(
        `/review/${URL_ID}?file=${encodeURIComponent("src/lexer.ts")}`,
      ),
    );
    expect(calls.filter((c) => c.startsWith(`GET ${SHORT}?`))).toHaveLength(1);
    // Later calls name the full id.
    await waitFor(() => expect(calls.some((c) => c.startsWith(`GET ${ID}/viewed`))).toBe(true));
    // Picking another file keeps the full id in the address.
    fireEvent.click(
      within(screen.getByRole("complementary", { name: "Files" })).getByText("README.md"),
    );
    await waitFor(() =>
      expect(loc.history?.at(-1)).toBe(`/review/${URL_ID}?file=${encodeURIComponent("README.md")}`),
    );
    await screen.findByRole("region", { name: "Diff of README.md" });
  });

  it("shows no link out in the diff header, and viewed ticks save under the full id", async () => {
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/parser.ts")}`);
    const pane = await screen.findByRole("region", { name: "Diff of src/parser.ts" });
    expect(within(pane).queryByText(/Open on/)).toBeNull();
    fireEvent.click(within(pane).getByRole("checkbox", { name: /Viewed/ }));
    await waitFor(() => expect(calls).toContain(`PUT ${ID}/viewed`));
  });

  it("shows the server's message when there is no repo", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      if (String(input).startsWith(`/api/review/${URL_ID}`) || String(input).includes("/viewed")) {
        return new Response(
          JSON.stringify({ error: { message: "Not a git repo on this machine." } }),
          {
            status: 404,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response("{}", { status: 404 });
    });
    start();
    expect(
      (await screen.findAllByRole("alert")).some((a) =>
        a.textContent?.includes("Not a git repo on this machine."),
      ),
    ).toBe(true);
  });

  it("answers a plan request with the server's message", async () => {
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    fireEvent.click(await screen.findByRole("button", { name: /Suggest/ }));
    expect(await screen.findByText(/Nothing to plan/)).toBeTruthy();
  });
});

describe("Include uncommitted changes", () => {
  it("is in the View menu under Diff, off by default and not asked for", async () => {
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    const box = screen.getByRole("checkbox", {
      name: /Include uncommitted changes/,
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(false);
    expect(calls.find((c) => c.startsWith(`GET ${ID}?`))).toBe(`GET ${ID}?view=effective`);
  });

  it("asks for uncommitted=1 on all three calls, marks the files and shows the chip", async () => {
    window.localStorage.setItem("axiom-review-view", JSON.stringify({ uncommitted: true }));
    const files = FILES();
    (files[0] as ReviewFile).uncommitted = true;
    (files[1] as ReviewFile).uncommitted = false;
    review = local(files, {
      headSha: SNAP,
      headToken: `${TIP}:x`,
      uncommitted: { available: true, on: true, hasChanges: true },
    });
    token = `${TIP}:x`;
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/parser.ts")}`);
    const head = (await screen.findByRole("region", { name: "app: feature/x" })) as HTMLElement;
    expect(within(head).getByText("+ uncommitted")).toBeTruthy();
    const list = screen.getByRole("complementary", { name: "Files" });
    const rows = [...list.querySelectorAll(".rv-row")];
    // A compact dot with an accessible name in list rows; the full chip stays in the diff header.
    const marked = rows.filter((r) => r.querySelector('[aria-label="uncommitted"]'));
    expect(marked).toHaveLength(1);
    expect(list.querySelectorAll(".rv-uncommitted")).toHaveLength(0);
    expect(marked[0]?.textContent).toContain("parser.ts");
    const pane = await screen.findByRole("region", { name: "Diff of src/parser.ts" });
    expect(within(pane).getByText("uncommitted")).toBeTruthy();
    expect(calls).toContain(`GET ${ID}?view=effective&uncommitted=1`);
    await waitFor(() =>
      expect(
        calls.some((c) => c.startsWith(`GET ${ID}/content?`) && c.includes("uncommitted=1")),
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "View · 1" }));
    expect(
      (screen.getByRole("checkbox", { name: /Include uncommitted changes/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it("sends the switch to the reading plan calls, so the plan is about the snapshot the page shows", async () => {
    window.localStorage.setItem("axiom-review-view", JSON.stringify({ uncommitted: true }));
    review = local(FILES(), {
      headSha: SNAP,
      headToken: `${TIP}:x`,
      uncommitted: { available: true, on: true, hasChanges: true },
    });
    token = `${TIP}:x`;
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    fireEvent.click(await screen.findByRole("button", { name: /Suggest/ }));
    await waitFor(() => expect(calls).toContain(`POST ${ID}/plan?uncommitted=1`));
    expect(calls).toContain(`GET ${ID}/plan?uncommitted=1`);
  });

  it("does not add the switch to the plan calls when it is off", async () => {
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    fireEvent.click(await screen.findByRole("button", { name: /Suggest/ }));
    await waitFor(() => expect(calls).toContain(`POST ${ID}/plan`));
    expect(calls.filter((c) => c.includes("/plan?"))).toEqual([]);
  });

  it("is saved in axiom-review-view and reloads the review", async () => {
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Include uncommitted changes/ }));
    expect(JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}").uncommitted).toBe(
      true,
    );
    await waitFor(() => expect(calls).toContain(`GET ${ID}?view=effective&uncommitted=1`));
  });

  it("is disabled with its hint when the branch is checked out nowhere", async () => {
    window.localStorage.setItem("axiom-review-view", JSON.stringify({ uncommitted: true }));
    review = local(FILES(), {
      worktree: null,
      uncommitted: { available: false, on: false, hasChanges: false },
    });
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    const box = screen.getByRole("checkbox", {
      name: /Include uncommitted changes/,
    }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(screen.getByText(/Not checked out in any worktree/)).toBeTruthy();
    expect(screen.queryByText("+ uncommitted")).toBeNull();
  });
});

describe("staying current", () => {
  it("checks every 5 s, says the branch changed, and reloads on request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(screen.queryByText("The branch changed since you opened this.")).toBeNull();
    expect(calls.filter((c) => c === `GET ${ID}/head`).length).toBeGreaterThanOrEqual(2);
    token = "f".repeat(40);
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText("The branch changed since you opened this.")).toBeTruthy();
    expect(screen.queryByText(/New commits were pushed/)).toBeNull();
    // Nothing redraws on its own; Reload reads it again and the banner goes.
    review = local(FILES(), { headToken: token, headSha: token, tipSha: token });
    const before = calls.filter((c) => c === `GET ${ID}?view=effective`).length;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(calls.filter((c) => c === `GET ${ID}?view=effective`).length).toBe(before + 1),
    );
    await waitFor(() =>
      expect(screen.queryByText("The branch changed since you opened this.")).toBeNull(),
    );
  });

  it("asks with uncommitted=1 when the switch is on, and does not check while the tab is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    review = local(FILES(), { uncommitted: { available: true, on: true, hasChanges: true } });
    window.localStorage.setItem("axiom-review-view", JSON.stringify({ uncommitted: true }));
    start();
    await screen.findByRole("region", { name: "app: feature/x" });
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(calls.filter((c) => c.includes("/head"))).toHaveLength(0);
    hidden.mockReturnValue("visible");
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(calls.filter((c) => c === `GET ${ID}/head?uncommitted=1`)).toHaveLength(1);
    hidden.mockRestore();
  });
});
