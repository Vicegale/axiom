import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { expectAccessible } from "../test/axe";
import { FakeServer } from "../test/fakeApi";
import { seedTracker } from "../test/seed";
import { file } from "./list/fixtures";
import { clearContentCache } from "./pane/content";
import type { ReviewData, ReviewFile, ViewedMark } from "./types";

const ID = "github:acme/web#42";
const URL_ID = encodeURIComponent(ID);

let server: FakeServer;
let review: ReviewData;
let marks: ViewedMark[];
let head: string;
let puts: { viewed: boolean; files: { path: string; contentKey: string }[] }[];
let failPut: string | null;
let failLoad: string | null;
let nativeFetch: typeof fetch;
let contentAsked: string[];

function data(files: ReviewFile[], over: Partial<ReviewData["diff"]> = {}): ReviewData {
  return {
    pr: {
      id: ID,
      platform: "github",
      host: "github.com",
      project: "acme/web",
      number: 42,
      title: "Add the parser",
      author: "ada",
      headBranch: "feature/parser",
      baseBranch: "main",
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      state: "open",
      draft: false,
      approvals: 2,
      webUrl: "https://github.com/acme/web/pull/42",
      changedFiles: files.length,
      changedFilesCapped: false,
    },
    diff: {
      prId: ID,
      platform: "github",
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      files,
      truncated: false,
      fetchedAt: "2026-12-03T10:00:00Z",
      view: "real",
      effectiveBase: null,
      note: null,
      ...over,
    },
  };
}

const FILES = () => [
  file("db/migrations/001.sql", "database", { status: "added", additions: 20, deletions: 0 }),
  file("src/parser.ts", "application", { additions: 40, deletions: 10 }),
  file("src/lexer.ts", "application", {
    additions: 5,
    deletions: 5,
    previousPath: "src/old-lexer.ts",
    status: "renamed",
  }),
  file("src/deep/er/util.ts", "application"),
  file("src/parser.test.ts", "test"),
  file("README.md", "documentation", { patch: null }),
  file("package-lock.json", "lock", { additions: 500, deletions: 400 }),
];

beforeEach(() => {
  clearContentCache();
  window.localStorage.clear();
  document.title = "";
  server = new FakeServer();
  seedTracker(server);
  server.install();
  nativeFetch = globalThis.fetch;
  review = data(FILES());
  marks = [];
  head = "a".repeat(40);
  puts = [];
  contentAsked = [];
  failPut = null;
  failLoad = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const [path = ""] = input.split("?");
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (path === `/api/review/${URL_ID}`) {
        return failLoad ? json({ error: { message: failLoad } }, 502) : json(review);
      }
      if (path === `/api/review/${URL_ID}/content`) {
        const q = new URLSearchParams(input.split("?")[1]);
        contentAsked.push(`${q.get("sha")?.[0]}:${q.get("path")}`);
        return new Response("", { status: 404 });
      }
      if (path === `/api/review/${URL_ID}/head`) return json({ headSha: head });
      if (path === `/api/review/${URL_ID}/viewed`) {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body));
          puts.push(body);
          if (failPut) return json({ error: { message: failPut } }, 500);
          for (const f of body.files) {
            marks = marks.filter((m) => m.path !== f.path);
            if (body.viewed) marks.push({ ...f, at: "2026-12-03T10:00:00Z" });
          }
        }
        return json(marks);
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

const list = () => screen.getByRole("complementary", { name: "Files" });
const rowNames = () => [...list().querySelectorAll(".rv-row .rv-nm")].map((e) => e.textContent);
const box = (path: string) =>
  within(list()).getByRole("checkbox", { name: `Viewed: ${path}` }) as HTMLInputElement;
const settings = (v: object) => window.localStorage.setItem("axiom-review-view", JSON.stringify(v));

describe("the paste box", () => {
  it("is one field with a Review entry in every layout", async () => {
    for (const layout of ["inbox", "board", "console"] as const) {
      server.settings.layout = layout;
      const { unmount } = render(<App router={{ hook: memoryLocation({ path: "/" }).hook }} />);
      const link = await screen.findByRole("link", { name: /^Review$/ });
      expect(link.getAttribute("href")).toBe("/review");
      unmount();
    }
  });

  it("shows only the field, and is accessible", async () => {
    start("/review");
    const field = await screen.findByLabelText("Paste a GitHub PR or GitLab MR link");
    expect(field).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryAllByRole("list")).toHaveLength(0);
    await expectAccessible();
  });

  it.each([
    ["https://github.com/acme/web/pull/42/files", `/review/${URL_ID}`],
    ["github:acme/web#42", `/review/${URL_ID}`],
    [
      "https://gitlab.example.org/grp/sub/proj/-/merge_requests/7",
      `/review/${encodeURIComponent("gitlab:gitlab.example.org/grp/sub/proj!7")}`,
    ],
  ])("opens %s", async (text, route) => {
    const loc = start("/review");
    const field = await screen.findByLabelText("Paste a GitHub PR or GitLab MR link");
    fireEvent.change(field, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(loc.history?.at(-1)).toBe(route));
  });

  it("says so when it is not a PR or MR link, and stays", async () => {
    const loc = start("/review");
    const field = await screen.findByLabelText("Paste a GitHub PR or GitLab MR link");
    fireEvent.change(field, { target: { value: "https://example.com/nothing" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not a PR or MR link.");
    expect(loc.history?.at(-1)).toBe("/review");
    fireEvent.change(field, { target: { value: "github:acme/web#42x" } });
    expect(screen.getByRole("alert").textContent).toBe("");
  });
});

describe("the page", () => {
  it("shows the header, the title and the landmarks", async () => {
    review = data(FILES(), { view: "effective" });
    start();
    expect(await screen.findByText("Loading the PR's files…")).toBeTruthy();
    const title = await screen.findByRole("link", { name: "Add the parser" });
    expect(title.getAttribute("href")).toBe("https://github.com/acme/web/pull/42");
    expect(title.getAttribute("target")).toBe("_blank");
    const head = title.closest("section") as HTMLElement;
    expect(head.textContent).toContain("acme/web #42");
    expect(head.textContent).toContain("by ada");
    expect(head.textContent).toContain("feature/parser → main");
    // 20+40+5+... lines: 5+... see sizeLabel; the total is added plus deleted
    expect(head.textContent).toContain("· effective");
    expect(head.textContent).toContain("2 approvals");
    expect(head.textContent).toContain("7 files");
    expect(
      screen.getByRole("link", { name: "Comment or approve on GitHub ↗" }).getAttribute("href"),
    ).toBe("https://github.com/acme/web/pull/42/files");
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keyboard shortcuts" })).toBeTruthy();
    await waitFor(() =>
      expect(document.title).toMatch(/^(\(\d+\) )?Review · Add the parser · Axiom$/),
    );
    expect(screen.getByRole("main", { name: "Diff" })).toBeTruthy();
    await expectAccessible();
  });

  it("asks for the saved View setting and defaults to effective", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const asked = vi.mocked(fetch).mock.calls.map((c) => c[0]);
    expect(asked).toContain(`/api/review/${URL_ID}?view=effective`);
  });

  it("shows the note, the truncation and the platform's file count", async () => {
    review = data(FILES(), { note: "the PR has conflicts", truncated: true });
    review.pr.changedFiles = 3000;
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    expect(screen.getByText("Showing the real diff: the PR has conflicts")).toBeTruthy();
    expect(
      screen.getByText("GitHub listed 7 of this PR's files; the rest are on GitHub."),
    ).toBeTruthy();
    expect(screen.getByText("3000 files")).toBeTruthy();
  });

  it("does not repeat the prefix when the note already has it", async () => {
    review = data(FILES(), { note: "Showing the real diff: only an open PR has a test merge." });
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    expect(
      screen.getByText("Showing the real diff: only an open PR has a test merge."),
    ).toBeTruthy();
  });

  it("says when there are no changed files", async () => {
    review = data([]);
    start();
    expect(await screen.findByText(/No changed files\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to Review" }).getAttribute("href")).toBe(
      "/review",
    );
  });

  it("shows a load failure with the error and Try again", async () => {
    failLoad = "gh: not logged in";
    start();
    expect(await screen.findByText("gh: not logged in")).toBeTruthy();
    failLoad = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Add the parser" })).toBeTruthy();
  });

  it("rejects an id that is not a PR", async () => {
    start("/review/nonsense");
    expect((await screen.findByRole("alert")).textContent).toBe("Not a PR or MR link.");
  });

  it("works without localStorage", async () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    start();
    expect(await screen.findByRole("link", { name: "Add the parser" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Viewed: src/parser.ts" }));
    spy.mockRestore();
    set.mockRestore();
  });

  it("warns about new commits every 60 s while visible, and reloads on request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(screen.queryByText("New commits were pushed since you opened this.")).toBeNull();
    head = "c".repeat(40);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByText("New commits were pushed since you opened this.")).toBeTruthy();
    // The page stays on the head it loaded until Reload.
    review = data(FILES());
    review.pr.title = "Add the parser, again";
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(await screen.findByRole("link", { name: "Add the parser, again" })).toBeTruthy();
  });

  it("does not check the head while the tab is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const heads = () =>
      vi.mocked(fetch).mock.calls.filter((c) => String(c[0]).endsWith("/head")).length;
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(() => vi.advanceTimersByTimeAsync(130_000));
    expect(heads()).toBe(0);
    hidden.mockReturnValue("visible");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(heads()).toBe(1);
    hidden.mockRestore();
  });
});

describe("the file list, by type", () => {
  it("groups in reading order with viewed counts, and lock files last, closed, not counted", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const heads = [...list().querySelectorAll("h3")].map((h) => h.textContent);
    expect(heads).toEqual([
      "Database changes0/1all",
      "Application code0/3all",
      "Tests0/1all",
      "Documentation0/1all",
      "Lock files1 · not counted",
    ]);
    // Lock files start collapsed.
    expect(rowNames()).not.toContain("package-lock.json");
    fireEvent.click(within(list()).getByRole("button", { name: /^Lock files/ }));
    expect(rowNames()).toContain("package-lock.json");
  });

  it("counts progress without lock files", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    // 6 counted files: 20 + 50 + 10 + 4 + 4 + 4 lines.
    expect(screen.getByText("0 of 6 files viewed · 0 of 92 lines")).toBeTruthy();
    fireEvent.click(box("src/parser.ts"));
    expect(screen.getByText("1 of 6 files viewed · 50 of 92 lines")).toBeTruthy();
  });

  it("drops the type headings when all counted files share a family", async () => {
    review = data([file("a.ts"), file("b/c.ts"), file("yarn.lock", "lock")]);
    start("/review/" + URL_ID);
    await screen.findByRole("link", { name: "Add the parser" });
    expect([...list().querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Lock files1 · not counted",
    ]);
    expect(rowNames()).toEqual(["a.ts", "c.ts"]);
  });

  it("collapses a heading on click", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const h = within(list()).getByRole("button", { name: /^Application code/ });
    expect(h.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(h);
    expect(h.getAttribute("aria-expanded")).toBe("false");
    expect(rowNames()).not.toContain("parser.ts");
  });

  it("ticks every unviewed counted file with `all`, saving once", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    fireEvent.click(box("src/parser.ts"));
    await waitFor(() => expect(puts).toHaveLength(1));
    fireEvent.click(
      within(list()).getByRole("button", { name: "Mark every Application code file viewed" }),
    );
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]?.viewed).toBe(true);
    expect(puts[1]?.files.map((f) => f.path).sort()).toEqual([
      "src/deep/er/util.ts",
      "src/lexer.ts",
    ]);
    expect(within(list()).getByRole("heading", { name: /Application code/ }).textContent).toContain(
      "3/3",
    );
    expect(
      within(list()).queryByRole("button", { name: "Mark every Application code file viewed" }),
    ).toBeNull();
  });

  it("shows the status chips, the full path and the rename in the tooltip", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const row = within(list()).getByRole("link", { name: /lexer\.ts/ });
    expect(row.getAttribute("title")).toBe("src/lexer.ts\nrenamed from src/old-lexer.ts");
    expect(row.textContent).toContain("renamed");
    expect(row.textContent).toContain("+5");
    expect(within(list()).getByRole("link", { name: /001\.sql/ }).textContent).toContain("added");
    expect(within(list()).getByRole("link", { name: /^parser\.ts/ }).textContent).not.toMatch(
      /modified/,
    );
  });

  it("marks a tick as changed when the file's content key moved on", async () => {
    marks = [{ path: "src/parser.ts", contentKey: "f".repeat(20), at: "x" }];
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    expect(box("src/parser.ts").checked).toBe(false);
    expect(within(list()).getByRole("link", { name: /^parser\.ts/ }).textContent).toContain(
      "changed",
    );
  });
});

describe("arranging the list", () => {
  async function open() {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    fireEvent.click(screen.getByRole("button", { name: "Arrange" }));
  }

  it("offers By reading plan disabled with (none yet)", async () => {
    await open();
    const plan = screen.getByRole("radio", { name: /By reading plan/ }) as HTMLInputElement;
    expect(plan.disabled).toBe(true);
    expect(plan.closest("label")?.textContent).toContain("(none yet)");
  });

  it("groups by folder, with chains collapsed, counts and `all`", async () => {
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "By folder" }));
    const rows = [...list().querySelectorAll(".rv-gh-label, .rv-nm")].map((e) => e.textContent);
    expect(rows).toEqual([
      "db/migrations",
      "001.sql",
      "src",
      "deep/er",
      "util.ts",
      "lexer.ts",
      "parser.test.ts",
      "parser.ts",
      "package-lock.json",
      "README.md",
    ]);
    const src = within(list()).getByRole("button", { name: /^src/ });
    expect(src.textContent).toBe("src0/4");
    fireEvent.click(within(list()).getByRole("button", { name: "Mark every file in src viewed" }));
    await waitFor(() => expect(puts[0]?.files).toHaveLength(4));
    expect(src.textContent).toBe("src4/4");
    // Collapse a folder.
    fireEvent.click(src);
    expect(rowNames()).not.toContain("lexer.ts");
    // Indents are 12px (0.75rem) per level.
    expect(list().querySelector(".rv-gh-btn")).toBeTruthy();
  });

  it("orders inside each type folder by folder, top level first or bottom level first", async () => {
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "Folder by folder, top level first" }));
    const runs = () => [...list().querySelectorAll(".rv-run")].map((e) => e.textContent);
    expect(runs()).toEqual(["db/migrations/", "src/", "src/deep/er/", "src/", "/"]);
    fireEvent.click(screen.getByRole("radio", { name: "Folder by folder, bottom level first" }));
    expect(runs()).toEqual(["db/migrations/", "src/deep/er/", "src/", "src/", "/"]);
    fireEvent.click(screen.getByRole("radio", { name: "By path" }));
    expect(runs()).toEqual([]);
    expect(rowNames()).toEqual([
      "001.sql",
      "util.ts",
      "lexer.ts",
      "parser.ts",
      "parser.test.ts",
      "README.md",
    ]);
  });

  it("remembers the settings, and highlights Arrange when any differs from the default", async () => {
    await open();
    const arrange = screen.getByRole("button", { name: "Arrange" });
    expect(arrange.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide viewed files" }));
    expect(arrange.getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}")).toMatchObject({
      hideViewed: true,
    });
  });

  it("starts from the saved settings and keeps keys it does not own", async () => {
    settings({ groupBy: "folder", wrap: true, somethingElse: 1 });
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    expect(list().querySelector("h3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Arrange" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide viewed files" }));
    expect(JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}")).toMatchObject({
      groupBy: "folder",
      wrap: true,
      somethingElse: 1,
      hideViewed: true,
    });
  });

  it("filters by path, case-insensitively, with an empty state", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const filter = screen.getByRole("searchbox", { name: "Filter files" });
    fireEvent.change(filter, { target: { value: "PARSER" } });
    expect(rowNames()).toEqual(["parser.ts", "parser.test.ts"]);
    fireEvent.change(filter, { target: { value: "nothing-like-this" } });
    expect(screen.getByText("No files match.")).toBeTruthy();
  });

  it("hides viewed files but never the selected one; says when every file is viewed", async () => {
    const files = FILES();
    review = data(files);
    const done = (f: ReviewFile) => ({ path: f.path, contentKey: f.contentKey, at: "x" });
    marks = files.filter((f) => f.path !== "src/lexer.ts").map(done);
    settings({ hideViewed: true });
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/parser.ts")}`);
    await screen.findByRole("link", { name: "Add the parser" });
    await waitFor(() => expect(rowNames()).toEqual(["lexer.ts", "parser.ts"]));
    // Ticking the other file hides it; the selected file stays while it is ticked.
    fireEvent.click(box("src/lexer.ts"));
    await waitFor(() => expect(rowNames()).toEqual(["parser.ts"]));
    expect(box("src/parser.ts").checked).toBe(true);
    // A filter that leaves only viewed files (the selected one filtered out) has nothing to show.
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter files" }), {
      target: { value: "README" },
    });
    expect(screen.getByText("Every file is viewed.")).toBeTruthy();
  });
});

describe("viewed ticks", () => {
  it("saves a tick and its untick with the file's content key", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    const f = review.diff.files.find((x) => x.path === "src/parser.ts") as ReviewFile;
    fireEvent.click(box(f.path));
    expect(box(f.path).checked).toBe(true);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ viewed: true, files: [{ path: f.path, contentKey: f.contentKey }] });
    fireEvent.click(box(f.path));
    await waitFor(() => expect(puts[1]?.viewed).toBe(false));
    expect(box(f.path).checked).toBe(false);
  });

  it("does not select the row when the checkbox is clicked", async () => {
    const loc = start();
    await screen.findByRole("link", { name: "Add the parser" });
    const before = loc.history?.at(-1);
    fireEvent.click(box("src/lexer.ts"));
    expect(loc.history?.at(-1)).toBe(before);
  });

  it("rolls the tick back and shows the error when the save fails", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    failPut = "database is locked";
    fireEvent.click(box("src/parser.ts"));
    expect(box("src/parser.ts").checked).toBe(true); // shown at once
    const alert = await screen.findByText(/Could not save the viewed marks: database is locked/);
    expect(alert).toBeTruthy();
    expect(box("src/parser.ts").checked).toBe(false);
    expect(screen.getByText("0 of 6 files viewed · 0 of 92 lines")).toBeTruthy();
    // Dismiss clears it.
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Could not save/)).toBeNull();
  });

  it("puts a failed untick back as ticked", async () => {
    const files = FILES();
    review = data(files);
    marks = [{ path: "src/parser.ts", contentKey: (files[1] as ReviewFile).contentKey, at: "x" }];
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    await waitFor(() => expect(box("src/parser.ts").checked).toBe(true));
    failPut = "nope";
    fireEvent.click(box("src/parser.ts"));
    await screen.findByText(/Could not save the viewed marks: nope/);
    expect(box("src/parser.ts").checked).toBe(true);
  });

  it("rolls back an `all` that fails", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    failPut = "offline";
    fireEvent.click(
      within(list()).getByRole("button", { name: "Mark every Application code file viewed" }),
    );
    await screen.findByText(/Could not save the viewed marks: offline/);
    expect(within(list()).getByRole("heading", { name: /Application code/ }).textContent).toContain(
      "0/3",
    );
  });
});

describe("selection", () => {
  it("opens ?file=", async () => {
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/lexer.ts")}`);
    await screen.findByRole("link", { name: "Add the parser" });
    expect(screen.getByRole("region", { name: "Diff of src/lexer.ts" })).toBeTruthy();
    expect(
      within(list())
        .getByRole("link", { name: /lexer\.ts/ })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("without ?file= opens the first unviewed file in the list's order, else the first", async () => {
    const files = FILES();
    review = data(files);
    marks = [
      { path: "db/migrations/001.sql", contentKey: (files[0] as ReviewFile).contentKey, at: "x" },
    ];
    start();
    expect(await screen.findByRole("region", { name: "Diff of src/deep/er/util.ts" })).toBeTruthy();
  });

  it("falls back to the first file when all are viewed, and ignores an unknown ?file=", async () => {
    const files = FILES();
    review = data(files);
    marks = files.map((f) => ({ path: f.path, contentKey: f.contentKey, at: "x" }));
    start(`/review/${URL_ID}?file=nope.ts`);
    expect(
      await screen.findByRole("region", { name: "Diff of db/migrations/001.sql" }),
    ).toBeTruthy();
  });

  it("opens the first unviewed file of the folder order when grouped by folder", async () => {
    settings({ groupBy: "folder" });
    start();
    expect(
      await screen.findByRole("region", { name: "Diff of db/migrations/001.sql" }),
    ).toBeTruthy();
  });

  it("rewrites ?file= with replace when a row is clicked, and keeps the page", async () => {
    const loc = start();
    await screen.findByRole("region", { name: /Diff of/ });
    const before = loc.history?.length;
    fireEvent.click(within(list()).getByRole("link", { name: /util\.ts/ }));
    expect(await screen.findByRole("region", { name: "Diff of src/deep/er/util.ts" })).toBeTruthy();
    expect(loc.history?.at(-1)).toBe(
      `/review/${URL_ID}?file=${encodeURIComponent("src/deep/er/util.ts")}`,
    );
    // Replaced, not pushed.
    expect(loc.history?.length).toBe(before);
    // Ticking does not move the selection.
    fireEvent.click(box("src/deep/er/util.ts"));
    expect(screen.getByRole("region", { name: "Diff of src/deep/er/util.ts" })).toBeTruthy();
  });

  it("gives each row a real link", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    expect(
      within(list())
        .getByRole("link", { name: /util\.ts/ })
        .getAttribute("href"),
    ).toBe(`/review/${URL_ID}?file=${encodeURIComponent("src/deep/er/util.ts")}`);
  });
});

describe("the diff pane", () => {
  it("shows the header, the platform link and the patch's rows", async () => {
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/lexer.ts")}`);
    const pane = await screen.findByRole("region", { name: "Diff of src/lexer.ts" });
    expect(within(pane).getByRole("heading", { name: "src/lexer.ts" })).toBeTruthy();
    expect(pane.textContent).toContain("renamed");
    expect(pane.textContent).toContain("from src/old-lexer.ts");
    expect(pane.querySelector(".rv-frame")?.textContent).toContain("@@ -1,1 +1,1 @@");
    const open = within(pane).getByRole("link", { name: "Open on GitHub ↗" });
    expect(open.getAttribute("href")).toMatch(/^https:\/\/github\.com\/acme\/web\/pull\/42\/files/);
  });

  it("says GitHub sent no diff when there is no patch", async () => {
    start(`/review/${URL_ID}?file=README.md`);
    const pane = await screen.findByRole("region", { name: "Diff of README.md" });
    expect(pane.textContent).toContain("GitHub sent no diff for this file");
    expect(pane.querySelector(".rv-frame")).toBeNull();
  });

  it("reads the base side at the diff's own base commit and the head at the PR's head", async () => {
    review = data(FILES(), { view: "effective", effectiveBase: "c".repeat(40) });
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/lexer.ts")}`);
    await screen.findByRole("region", { name: "Diff of src/lexer.ts" });
    await waitFor(() => expect(contentAsked.length).toBe(2));
    expect(contentAsked).toContain("a:src/lexer.ts");
    expect(contentAsked).toContain("c:src/old-lexer.ts");
  });

  it("moves to the next file in the list's order and starts it with nothing open", async () => {
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/parser.ts")}`);
    const pane = await screen.findByRole("region", { name: "Diff of src/parser.ts" });
    fireEvent.click(within(pane).getByRole("button", { name: /Next file/ }));
    await screen.findByRole("region", { name: /^Diff of / });
    expect(screen.queryByRole("region", { name: "Diff of src/parser.ts" })).toBeNull();
  });

  it("has a working View menu in the header: the option count, Real, and a saved layout", async () => {
    start(`/review/${URL_ID}?file=${encodeURIComponent("src/parser.ts")}`);
    await screen.findByRole("region", { name: "Diff of src/parser.ts" });
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Hide whitespace changes/ }));
    expect(screen.getByRole("button", { name: "View · 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    expect(window.localStorage.getItem("axiom-review-layout")).toBe("split");
    expect(document.querySelector(".rv-blocks")?.getAttribute("data-mode")).toBe("split");
    expect(
      JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}").ignoreWhitespace,
    ).toBe(true);
  });

  it("always draws added files unified, even with split saved", async () => {
    window.localStorage.setItem("axiom-review-layout", "split");
    start(`/review/${URL_ID}?file=${encodeURIComponent("db/migrations/001.sql")}`);
    await screen.findByRole("region", { name: "Diff of db/migrations/001.sql" });
    expect(document.querySelector(".rv-blocks")?.getAttribute("data-mode")).toBe("unified");
  });
});

describe("the layout", () => {
  it("collapses the file list with [ and brings it back, remembered per browser", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    expect(screen.getByRole("separator", { name: "Resize file list" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "[" });
    expect(document.querySelector(".rv-layout")?.hasAttribute("data-closed")).toBe(true);
    expect(window.localStorage.getItem("axiom.pane.review-files.collapsed")).toBe("1");
    fireEvent.keyDown(window, { key: "[" });
    expect(document.querySelector(".rv-layout")?.hasAttribute("data-closed")).toBe(false);
  });

  it("ignores [ while typing in the filter", async () => {
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Filter files" }), { key: "[" });
    expect(document.querySelector(".rv-layout")?.hasAttribute("data-closed")).toBe(false);
  });
});

describe("a PR's View menu", () => {
  it("has no Include uncommitted changes, even when the setting was saved from a local review", async () => {
    settings({ uncommitted: true });
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(screen.queryByRole("checkbox", { name: /Include uncommitted changes/ })).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some((c) => String(c[0]).includes("uncommitted"))).toBe(
      false,
    );
  });
});
