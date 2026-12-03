import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { FakeServer } from "../test/fakeApi";
import { seedTracker } from "../test/seed";
import { file } from "./list/fixtures";
import type { PlanState, ReviewSettingsView, StoredPlan } from "./plan/types";
import type { ReviewData, ReviewFile } from "./types";

const ID = "github:acme/web#42";
const URL_ID = encodeURIComponent(ID);
const HEAD = "a".repeat(40);

let server: FakeServer;
let review: ReviewData;
let settingsView: ReviewSettingsView;
let state: PlanState;
let posts: string[];
let afterPost: (() => void) | null;
let nativeFetch: typeof fetch;

const FILES = () => [
  file("db/migrations/001.sql", "database", { status: "added" }),
  file("src/parser.ts", "application"),
  file("src/lexer.ts", "application"),
  file("src/deep/util.ts", "application"),
  file("src/parser.test.ts", "test"),
  file("README.md", "documentation"),
  file("package-lock.json", "lock"),
];

function data(files: ReviewFile[]): ReviewData {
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
      headSha: HEAD,
      baseSha: "b".repeat(40),
      state: "open",
      draft: false,
      approvals: 0,
      webUrl: "https://github.com/acme/web/pull/42",
      changedFiles: files.length,
      changedFilesCapped: false,
    },
    diff: {
      prId: ID,
      platform: "github",
      headSha: HEAD,
      baseSha: "b".repeat(40),
      effectiveBase: null,
      files,
      truncated: false,
      fetchedAt: "2026-12-03T10:00:00Z",
      view: "real",
      note: null,
    },
  };
}

/** Two topics; `src/deep/util.ts` was added after the plan was made. */
const PLAN: StoredPlan = {
  headSha: HEAD,
  topics: [
    {
      title: "Parser and lexer",
      paths: ["src/parser.test.ts", "src/parser.ts", "src/lexer.ts"],
    },
    { title: "Schema", paths: ["README.md", "db/migrations/001.sql"] },
  ],
  adjustments: { invented: [], repeated: [], emptyTopics: 0, leftOut: [], titlesCut: 0 },
  model: "claude-sonnet-5-5",
  durationMs: 20_000,
  createdAt: "2026-12-03T10:00:00Z",
};

const none = (): PlanState => ({
  status: "none",
  plan: null,
  stale: false,
  error: null,
  startedAt: null,
  model: null,
  enabled: true,
});
const ready = (over: Partial<PlanState> = {}): PlanState => ({
  ...none(),
  status: "ready",
  plan: PLAN,
  model: PLAN.model,
  ...over,
});

beforeEach(() => {
  window.localStorage.clear();
  server = new FakeServer();
  seedTracker(server);
  server.install();
  nativeFetch = globalThis.fetch;
  review = data(FILES());
  settingsView = { ai: true, plan: { model: "sonnet", effort: "medium" }, timeoutMs: 300_000 };
  state = none();
  posts = [];
  afterPost = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const [path = ""] = input.split("?");
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (path === `/api/review/${URL_ID}`) return json(review);
      if (path === `/api/review/${URL_ID}/head`) return json({ headSha: HEAD });
      if (path === `/api/review/${URL_ID}/viewed`) return json([]);
      if (path === "/api/review/settings") return json(settingsView);
      if (path === `/api/review/${URL_ID}/plan`) {
        if (init?.method === "POST") {
          posts.push(input.includes("force=true") ? "force" : "plain");
          afterPost?.();
          return json(state, 202);
        }
        return json(state);
      }
      return nativeFetch(input, init);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start() {
  const loc = memoryLocation({ path: `/review/${URL_ID}`, record: true });
  render(<App router={{ hook: loc.hook, searchHook: loc.searchHook }} />);
  return loc;
}
const list = () => screen.getByRole("complementary", { name: "Files" });
const bar = () => list().querySelector(".rv-plan") as HTMLElement | null;
const headings = () => [...list().querySelectorAll(".rv-gh")].map((e) => e.textContent);
const rows = () => [...list().querySelectorAll(".rv-row .rv-nm")].map((e) => e.textContent);
const saved = (v: object) => window.localStorage.setItem("axiom-review-view", JSON.stringify(v));
const waitBar = async (text: RegExp) => {
  await screen.findByRole("link", { name: "Add the parser" });
  await waitFor(() => expect(bar()?.textContent ?? "").toMatch(text));
};

describe("the plan bar", () => {
  it("is hidden when AI is off", async () => {
    settingsView.ai = false;
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    await new Promise((r) => setTimeout(r, 50));
    expect(bar()).toBeNull();
    expect(vi.mocked(fetch).mock.calls.map((c) => c[0])).not.toContain(
      `/api/review/${URL_ID}/plan`,
    );
  });

  it("offers Suggest a reading order, which runs only when asked", async () => {
    start();
    await waitBar(/Suggest a reading order/);
    expect(posts).toEqual([]);
    const button = within(bar() as HTMLElement).getByRole("button");
    expect(button.getAttribute("title")).toMatch(/only when you ask/);
  });

  it("runs on Suggest, counts the seconds, polls every 2.5 s, then switches to the plan", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start();
    await waitBar(/Suggest/);
    const gets = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          (c) =>
            c[0] === `/api/review/${URL_ID}/plan` &&
            (c[1] as RequestInit | undefined)?.method !== "POST",
        ).length;
    afterPost = () => {
      state = {
        ...none(),
        status: "running",
        startedAt: new Date(Date.now() - 12_000).toISOString(),
        model: "sonnet",
      };
    };
    fireEvent.click(screen.getByRole("button", { name: /Suggest a reading order/ }));
    await waitBar(/Planning the reading order… 1[2-3]s/);
    expect(posts).toEqual(["plain"]);
    const before = gets();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    expect(gets()).toBeGreaterThan(before);
    // The seconds go on counting.
    await waitFor(() => expect(bar()?.textContent).toMatch(/1[4-7]s/));
    state = ready();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    await waitBar(/Grouped by Sonnet 5\.5 · Redo/);
    // The list switched to By reading plan on its own.
    expect(headings()[0]).toMatch(/^Parser and lexer/);
    expect(JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}").groupBy).toBe(
      "plan",
    );
  });

  it("shows a failure with Try again, which forces a new plan", async () => {
    state = { ...none(), status: "failed", error: "Claude Code timed out after 300 s" };
    start();
    await waitBar(/Claude Code timed out after 300 s/);
    fireEvent.click(within(bar() as HTMLElement).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(posts).toEqual(["force"]));
  });

  it("shows a refusal such as Nothing to plan like a failure", async () => {
    vi.mocked(fetch);
    start();
    await waitBar(/Suggest/);
    const real = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) =>
        init?.method === "POST" && input.includes("/plan")
          ? new Response(
              JSON.stringify({ error: { code: "conflict", message: "Nothing to plan" } }),
              {
                status: 409,
                headers: { "content-type": "application/json" },
              },
            )
          : real(input, init),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /Suggest a reading order/ }));
    await waitBar(/Nothing to plan/);
    expect(within(bar() as HTMLElement).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("offers the plan when ready and not shown, and shows it on click", async () => {
    state = ready();
    start();
    await waitBar(/Show the reading plan \(2 topics\)/);
    expect(headings().some((h) => h?.startsWith("Parser and lexer"))).toBe(false);
    fireEvent.click(within(bar() as HTMLElement).getByRole("button"));
    await waitBar(/Grouped by Sonnet 5\.5 · Redo/);
    expect(headings()[0]).toMatch(/^Parser and lexer/);
  });

  it("Redo forces a new plan", async () => {
    saved({ groupBy: "plan" });
    state = ready();
    start();
    await waitBar(/Grouped by Sonnet 5\.5 · Redo/);
    fireEvent.click(within(bar() as HTMLElement).getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(posts).toEqual(["force"]));
  });

  it("says when the plan was made before the latest push, and Update forces", async () => {
    saved({ groupBy: "plan" });
    state = ready({ stale: true });
    start();
    await waitBar(/Grouped by Sonnet 5\.5 · made before the latest push · Update/);
    fireEvent.click(within(bar() as HTMLElement).getByRole("button", { name: "Update" }));
    await waitFor(() => expect(posts).toEqual(["force"]));
  });
});

describe("By reading plan", () => {
  beforeEach(() => {
    state = ready();
    saved({ groupBy: "plan" });
  });

  it("lists a heading per topic in the plan's order with viewed/total, code first, then sub-headings", async () => {
    start();
    await waitBar(/Grouped by/);
    expect(headings()).toEqual([
      "Parser and lexer0/3all",
      "Tests · 1",
      "Schema0/2all",
      "Documentation · 1",
      "Not in the plan0/1all",
      "Lock files1 · not counted",
    ]);
    // Code in the plan's order (lexer after parser), then Tests; Schema's migration, then docs.
    expect(rows()).toEqual([
      "parser.ts",
      "lexer.ts",
      "parser.test.ts",
      "001.sql",
      "README.md",
      "util.ts",
    ]);
    const group = list().querySelector("[data-extra]");
    expect(group?.getAttribute("aria-label")).toBe("Not in the plan");
  });

  it("keeps each part in the plan's order", async () => {
    state = ready({
      plan: {
        ...PLAN,
        topics: [{ title: "All", paths: ["src/lexer.ts", "src/parser.ts", "src/deep/util.ts"] }],
      },
    });
    start();
    await waitBar(/Grouped by/);
    expect(rows().slice(0, 3)).toEqual(["lexer.ts", "parser.ts", "util.ts"]);
  });

  it("puts lock files last, uncounted, collapsed until opened", async () => {
    start();
    await waitBar(/Grouped by/);
    expect(headings().at(-1)).toBe("Lock files1 · not counted");
    expect(rows()).not.toContain("package-lock.json");
    fireEvent.click(within(list()).getByRole("button", { name: /Lock files/ }));
    expect(rows().at(-1)).toBe("package-lock.json");
  });

  it("ticks a topic with all", async () => {
    start();
    await waitBar(/Grouped by/);
    fireEvent.click(
      within(list()).getByRole("button", { name: "Mark every file of Schema viewed" }),
    );
    await waitFor(() => expect(headings()).toContain("Schema2/2"));
  });

  it("falls back to By type until a plan exists, and keeps the saved choice", async () => {
    state = none();
    start();
    await waitBar(/Suggest/);
    expect(headings()[0]).toMatch(/^Database changes/);
    expect(JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}").groupBy).toBe(
      "plan",
    );
  });

  it("enables the menu option once a plan exists", async () => {
    saved({ groupBy: "type" });
    start();
    await waitBar(/Show the reading plan/);
    fireEvent.click(screen.getByRole("button", { name: "Arrange" }));
    const radio = screen.getByRole("radio", { name: /By reading plan/ }) as HTMLInputElement;
    expect(radio.disabled).toBe(false);
    fireEvent.click(radio);
    await waitBar(/Grouped by/);
  });

  it("keeps the option disabled with (none yet) when there is no plan", async () => {
    state = none();
    saved({ groupBy: "type" });
    start();
    await waitBar(/Suggest/);
    fireEvent.click(screen.getByRole("button", { name: "Arrange" }));
    const radio = screen.getByRole("radio", { name: /By reading plan/ }) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(radio.closest("label")?.textContent).toContain("(none yet)");
  });
});

describe("the topic picker", () => {
  beforeEach(() => {
    state = ready();
    saved({ groupBy: "plan" });
  });
  const picker = () => within(list()).getByRole("combobox", { name: "Topic" }) as HTMLSelectElement;

  it("shows All N topics and the topics as 'k of N · title'", async () => {
    start();
    await waitBar(/Grouped by/);
    expect(picker().value).toBe("all");
    expect([...picker().options].map((o) => o.textContent)).toEqual([
      "All 2 topics",
      "1 of 2 · Parser and lexer",
      "2 of 2 · Schema",
    ]);
    expect(
      (within(list()).getByRole("button", { name: "Previous topic" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("lists only the topic's files and opens its first unviewed one", async () => {
    const loc = start();
    await waitBar(/Grouped by/);
    fireEvent.change(picker(), { target: { value: "1" } });
    await waitFor(() => expect(rows()).toEqual(["001.sql", "README.md"]));
    expect(headings().some((h) => h?.startsWith("Not in the plan"))).toBe(false);
    await waitFor(() =>
      expect(loc.history?.at(-1)).toBe(
        `/review/${URL_ID}?file=${encodeURIComponent("db/migrations/001.sql")}`,
      ),
    );
  });

  it("steps with the arrows and goes back to All", async () => {
    start();
    await waitBar(/Grouped by/);
    fireEvent.click(within(list()).getByRole("button", { name: "Next topic" }));
    await waitFor(() => expect(picker().value).toBe("0"));
    expect(rows()).toEqual(["parser.ts", "lexer.ts", "parser.test.ts"]);
    fireEvent.click(within(list()).getByRole("button", { name: "Next topic" }));
    await waitFor(() => expect(picker().value).toBe("1"));
    expect(
      (within(list()).getByRole("button", { name: "Next topic" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(list()).getByRole("button", { name: "Previous topic" }));
    await waitFor(() => expect(picker().value).toBe("0"));
    fireEvent.click(within(list()).getByRole("button", { name: "Previous topic" }));
    await waitFor(() => expect(picker().value).toBe("all"));
  });

  it("follows the open file into another topic (what j, k and v will rely on)", async () => {
    const loc = start();
    await waitBar(/Grouped by/);
    fireEvent.change(picker(), { target: { value: "0" } });
    await waitFor(() => expect(picker().value).toBe("0"));
    act(() =>
      loc.navigate(`/review/${URL_ID}?file=${encodeURIComponent("README.md")}`, { replace: true }),
    );
    await waitFor(() => expect(picker().value).toBe("1"));
    // A file the plan does not have takes the picker back to All.
    act(() =>
      loc.navigate(`/review/${URL_ID}?file=${encodeURIComponent("src/deep/util.ts")}`, {
        replace: true,
      }),
    );
    await waitFor(() => expect(picker().value).toBe("all"));
  });

  it("is not shown with a single topic", async () => {
    state = ready({
      plan: { ...PLAN, topics: [{ title: "Everything", paths: ["src/parser.ts"] }] },
    });
    start();
    await waitBar(/Grouped by/);
    expect(within(list()).queryByRole("combobox", { name: "Topic" })).toBeNull();
  });
});
