import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { FakeServer } from "../test/fakeApi";
import { seedTracker } from "../test/seed";
import type { ReviewQuestion } from "./ask/types";
import { QUESTION_POLL_MS } from "./ask/useQuestions";
import { MULTI_HUNK } from "./diff/fixtures";
import { clearContentCache } from "./pane/content";
import type { ReviewSettingsView } from "./plan/types";
import type { ReviewData } from "./types";

const ID = "github:acme/web#42";
const URL_ID = encodeURIComponent(ID);
const HEAD = "a".repeat(40);

const ASK: NonNullable<ReviewSettingsView["ask"]> = {
  tools: ["claude-code", "t3"],
  claudeCode: { models: ["haiku", "sonnet", "opus"], efforts: ["low", "medium", "high"] },
  t3: { instances: ["claudeAgent"], models: ["claude-haiku-5-5"], efforts: ["low", "medium"] },
  default: { tool: "claude-code", model: "sonnet", effort: "medium" },
};

let server: FakeServer;
let settings: ReviewSettingsView;
let questions: ReviewQuestion[];
let posts: unknown[];
let nativeFetch: typeof fetch;

const review = (): ReviewData => ({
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
    changedFiles: 1,
    changedFilesCapped: false,
  },
  diff: {
    prId: ID,
    platform: "github",
    headSha: HEAD,
    baseSha: "b".repeat(40),
    effectiveBase: null,
    files: [
      {
        path: "src/parser.ts",
        previousPath: null,
        status: "modified",
        additions: 4,
        deletions: 2,
        patch: MULTI_HUNK,
        contentKey: "0".repeat(20),
        role: "application",
        family: "application",
      },
    ],
    truncated: false,
    fetchedAt: "2026-12-03T10:00:00Z",
    view: "real",
    note: null,
  },
});

const question = (over: Partial<ReviewQuestion> = {}): ReviewQuestion => ({
  id: "q1",
  threadId: "q1",
  prId: ID,
  headSha: HEAD,
  path: "src/parser.ts",
  side: "new",
  start: 6,
  end: 6,
  question: "Why?",
  status: "running",
  answer: null,
  citations: [],
  tool: "claude-code",
  model: "sonnet",
  effort: "medium",
  startedAt: new Date().toISOString(),
  finishedAt: null,
  durationMs: null,
  error: null,
  createdAt: new Date().toISOString(),
  t3ThreadId: null,
  t3Url: null,
  checkoutReset: false,
  ...over,
});

beforeEach(() => {
  clearContentCache();
  window.localStorage.clear();
  server = new FakeServer();
  seedTracker(server);
  server.install();
  nativeFetch = globalThis.fetch;
  settings = {
    ai: true,
    plan: { model: "sonnet", effort: "medium" },
    timeoutMs: 300_000,
    ask: ASK,
  };
  questions = [];
  posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const [path = ""] = input.split("?");
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (path === `/api/review/${URL_ID}`) return json(review());
      if (path === `/api/review/${URL_ID}/head`) return json({ headSha: HEAD });
      if (path === `/api/review/${URL_ID}/viewed`) return json([]);
      if (path === "/api/review/settings") return json(settings);
      if (path === `/api/review/${URL_ID}/plan`) {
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
      if (path.startsWith(`/api/review/${URL_ID}/content`))
        return new Response("", { status: 404 });
      if (path === `/api/review/${URL_ID}/questions`) {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          posts.push(body);
          const q = question({ question: String(body.question) });
          questions = [q];
          return json(q, 202);
        }
        return json(questions);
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
}
const askButtons = () => screen.queryAllByRole("button", { name: /^Ask about line/ });
const questionCalls = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(
      (c) =>
        c[0] === `/api/review/${URL_ID}/questions` &&
        (c[1] as RequestInit | undefined)?.method !== "POST",
    ).length;

describe("questions on the review page", () => {
  it("is hidden entirely when AI is off", async () => {
    settings = { ...settings, ai: false };
    start();
    await screen.findByRole("link", { name: "Add the parser" });
    await screen.findByLabelText("Diff of src/parser.ts");
    await new Promise((r) => setTimeout(r, 50));
    expect(askButtons()).toEqual([]);
    expect(questionCalls()).toBe(0);
  });

  it("asks, shows the running turn with a live counter, polls every 3 s, then shows the answer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start();
    await screen.findByLabelText("Diff of src/parser.ts");
    await waitFor(() => expect(askButtons().length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "Ask about line 6" }));
    const box = document.querySelector(".rv-askbox") as HTMLElement;
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Why 30?" } });
    fireEvent.click(within(box).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      tool: "claude-code",
      model: "sonnet",
      effort: "medium",
      question: "Why 30?",
      path: "src/parser.ts",
      side: "new",
      start: 6,
      end: 6,
    });
    const thread = await screen.findByRole("region", { name: "Question about line 6" });
    expect(within(thread).getByRole("status").textContent).toMatch(/^Reading the repo… \d+s$/);
    expect(document.querySelector(".rv-askbox")).toBeNull();

    const before = questionCalls();
    questions = [question({ status: "running" })];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUESTION_POLL_MS + 50);
    });
    expect(questionCalls()).toBeGreaterThan(before);
    const mid = questionCalls();
    questions = [
      question({
        status: "done",
        answer: "It is **thirty**.",
        durationMs: 7000,
        model: "claude-sonnet-5-5",
        citations: [{ path: "src/parser.ts", start: 3, end: 5 }],
      }),
    ];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUESTION_POLL_MS + 50);
    });
    expect(await within(thread).findByText("thirty")).toBeTruthy();
    expect(within(thread).getByText(/Claude Code · claude-sonnet-5-5 · 7 s/)).toBeTruthy();
    expect(within(thread).getByRole("button", { name: "parser.ts:3–5" })).toBeTruthy();
    // No more polling once nothing runs.
    const settled = questionCalls();
    expect(settled).toBeGreaterThan(mid);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUESTION_POLL_MS * 3);
    });
    expect(questionCalls()).toBe(settled);
  });

  it("shows questions already stored when the page opens, and a stale mark after a push", async () => {
    questions = [
      question({ status: "done", answer: "Old answer", headSha: "c".repeat(40), durationMs: 3000 }),
    ];
    start();
    expect(
      await screen.findByRole("region", {
        name: "Question about line 6 · asked before the latest push",
      }),
    ).toBeTruthy();
  });
});
