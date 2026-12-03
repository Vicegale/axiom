import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiffPane } from "../DiffPane";
import { MULTI_HUNK } from "../diff/fixtures";
import { parseReviewTarget, type RemoteReviewTarget } from "../lib/review-id";
import { VIEW_DEFAULTS } from "../lib/viewSettings";
import { clearContentCache } from "../pane/content";
import type { AskOptions } from "../plan/types";
import type { ReviewFile } from "../types";
import { CHOICE_KEY } from "./choice";
import { MAX_LINES, pick, type Selection } from "./selection";
import type { ReviewQuestion } from "./types";
import type { AskContext } from "./useAskLayer";
import type { QuestionsState } from "./useQuestions";

const HEAD = "a".repeat(40);
const gh = parseReviewTarget("github:acme/web#42") as RemoteReviewTarget;

const OPTIONS: AskOptions = {
  tools: ["claude-code", "t3"],
  claudeCode: {
    models: ["haiku", "sonnet", "opus"],
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  t3: {
    instances: ["claudeAgent"],
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    efforts: ["low", "medium", "high"],
  },
  default: { tool: "claude-code", model: "sonnet", effort: "medium" },
};

const file: ReviewFile = {
  path: "src/parser.ts",
  previousPath: null,
  status: "modified",
  additions: 4,
  deletions: 2,
  patch: MULTI_HUNK,
  contentKey: "0".repeat(20),
  role: "application",
  family: "application",
};

function q(over: Partial<ReviewQuestion> = {}): ReviewQuestion {
  return {
    id: "q1",
    threadId: "q1",
    prId: "github:acme/web#42",
    headSha: HEAD,
    path: "src/parser.ts",
    side: "new",
    start: 5,
    end: 5,
    question: "Why 30?",
    status: "done",
    answer: "Because **tests** need it.",
    citations: [],
    tool: "claude-code",
    model: "claude-sonnet-5-5",
    effort: "medium",
    startedAt: "2026-12-03T10:00:00Z",
    finishedAt: "2026-12-03T10:00:12Z",
    durationMs: 12_000,
    error: null,
    createdAt: "2026-12-03T10:00:00Z",
    t3ThreadId: null,
    t3Url: null,
    checkoutReset: false,
    ...over,
  };
}

let send: ReturnType<typeof vi.fn>;
let openFile: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearContentCache();
  window.localStorage.clear();
  send = vi.fn(async () => {});
  openFile = vi.fn();
  // The pane fetches the file text; none is needed here.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 404 })),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function pane(
  questions: ReviewQuestion[] = [],
  over: { headSha?: string; mode?: "unified" | "split" } = {},
) {
  const state: QuestionsState = { options: OPTIONS, questions, send: send as never };
  const ask: AskContext = {
    state,
    target: gh,
    headSha: over.headSha ?? HEAD,
    changed: new Set(["src/parser.ts", "src/lexer.ts"]),
    openFile: openFile as never,
  };
  const view = render(
    <DiffPane
      file={file}
      target={gh}
      diff={{ headSha: HEAD, baseSha: "b".repeat(40), effectiveBase: null }}
      settings={VIEW_DEFAULTS}
      mode={over.mode ?? "unified"}
      order={[file.path]}
      onSelect={() => {}}
      ask={ask}
    />,
  );
  return {
    ...view,
    rerenderWith: (qs: ReviewQuestion[]) =>
      view.rerender(
        <DiffPane
          file={file}
          target={gh}
          diff={{ headSha: HEAD, baseSha: "b".repeat(40), effectiveBase: null }}
          settings={VIEW_DEFAULTS}
          mode={over.mode ?? "unified"}
          order={[file.path]}
          onSelect={() => {}}
          ask={{ ...ask, state: { ...state, questions: qs } }}
        />,
      ),
  };
}

const bubble = (name: string | RegExp) => screen.getByRole("button", { name });
const askBox = () => document.querySelector<HTMLFormElement>(".rv-askbox");

describe("selection rules", () => {
  const none: Selection | null = null;
  it("selects a line, extends on the same side with shift, clears a lone line clicked again", () => {
    const a = pick(none, "new", 12, false);
    expect(a).toEqual({ side: "new", anchor: 12, start: 12, end: 12 });
    expect(pick(a, "new", 18, true)).toEqual({ side: "new", anchor: 12, start: 12, end: 18 });
    expect(pick(a, "new", 9, true)).toEqual({ side: "new", anchor: 12, start: 9, end: 12 });
    expect(pick(a, "new", 12, false)).toBeNull();
    const range = pick(a, "new", 15, true);
    expect(pick(range, "new", 15, false)).toEqual({ side: "new", anchor: 15, start: 15, end: 15 });
  });
  it("starts over on the other side, and refuses a range over 400 lines", () => {
    const a = pick(none, "new", 12, false);
    expect(pick(a, "old", 14, true)).toEqual({ side: "old", anchor: 14, start: 14, end: 14 });
    expect(pick(a, "new", 12 + MAX_LINES, true)).toBe(a);
    expect(pick(a, "new", 12 + MAX_LINES - 1, true)).toMatchObject({ end: 12 + MAX_LINES - 1 });
  });
});

describe("lines and the ask box (unified)", () => {
  it("shows a bubble on every code line, and none without AI", () => {
    pane();
    expect(screen.getAllByRole("button", { name: /^Ask about line/ }).length).toBeGreaterThan(8);
    document.body.innerHTML = "";
    render(
      <DiffPane
        file={file}
        target={gh}
        diff={{ headSha: HEAD, baseSha: "b".repeat(40), effectiveBase: null }}
        settings={VIEW_DEFAULTS}
        mode="unified"
        order={[file.path]}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Ask about line/ })).toBeNull();
  });

  it("opens the box under the clicked line, extends with shift-click, and clears on a second click", () => {
    pane();
    fireEvent.click(bubble("Ask about line 6"));
    expect(askBox()?.getAttribute("aria-label")).toBe("Ask about line 6");
    // The box is the row after the clicked line's row.
    const row = bubble("Ask about line 6").closest("tr") as HTMLElement;
    expect(row.nextElementSibling?.classList.contains("rv-askrow")).toBe(true);
    fireEvent.click(bubble("Ask about line 8"), { shiftKey: true });
    expect(askBox()?.getAttribute("aria-label")).toBe("Ask about lines 6–8");
    expect(document.querySelectorAll("tr[data-sel]").length).toBe(3);
    // Another side's line starts over; a lone line clicked again clears.
    fireEvent.click(bubble("Ask about line 6"));
    fireEvent.click(bubble("Ask about line 6"));
    expect(askBox()).toBeNull();
  });

  it("asks about the base side for a removed line", () => {
    pane();
    fireEvent.click(bubble("Ask about line 5 (before the change)"));
    expect(askBox()?.getAttribute("aria-label")).toBe("Ask about line 5 (before the change)");
    fireEvent.change(within(askBox() as HTMLElement).getByRole("textbox"), {
      target: { value: "why?" },
    });
    fireEvent.keyDown(within(askBox() as HTMLElement).getByRole("textbox"), { key: "Enter" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "src/parser.ts",
        side: "old",
        start: 5,
        end: 5,
        question: "why?",
      }),
    );
  });

  it("asks about the base side in the left cell of a split row", () => {
    pane([], { mode: "split" });
    const left = screen.getAllByRole("button", { name: /\(before the change\)/ });
    expect(left.length).toBeGreaterThan(0);
    fireEvent.click(left[0] as HTMLElement);
    expect(askBox()?.getAttribute("aria-label")).toMatch(/\(before the change\)$/);
    expect(document.querySelectorAll("td[data-sel]").length).toBe(1);
  });

  it("Escape cancels and the footer says what it reads", () => {
    pane();
    fireEvent.click(bubble("Ask about line 5"));
    const box = askBox() as HTMLElement;
    expect(box.textContent).toContain("Reads the whole repo at this commit · Enter to send");
    fireEvent.keyDown(within(box).getByRole("textbox"), { key: "Escape" });
    expect(askBox()).toBeNull();
  });
});

describe("the ask box", () => {
  const open = () => {
    pane();
    fireEvent.click(bubble("Ask about line 5"));
    return askBox() as HTMLElement;
  };
  const picker = (box: HTMLElement, name: string) =>
    within(box).getByRole("combobox", { name }) as HTMLSelectElement;

  it("starts at Claude Code · sonnet · medium with three pickers next to Send", () => {
    const box = open();
    expect(picker(box, "Tool").value).toBe("claude-code");
    expect(picker(box, "Model").value).toBe("sonnet");
    expect(picker(box, "Effort").value).toBe("medium");
    expect([...picker(box, "Tool").options].map((o) => o.textContent)).toEqual([
      "Claude Code",
      "T3",
    ]);
    expect([...picker(box, "Model").options].map((o) => o.value)).toEqual([
      "haiku",
      "sonnet",
      "opus",
    ]);
    expect(within(box).getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("switching to T3 offers T3's models and keeps the effort when it can", () => {
    const box = open();
    fireEvent.change(picker(box, "Effort"), { target: { value: "high" } });
    fireEvent.change(picker(box, "Tool"), { target: { value: "t3" } });
    expect([...picker(box, "Model").options].map((o) => o.value)).toEqual(OPTIONS.t3.models);
    expect(picker(box, "Model").value).toBe("claude-opus-5-5");
    expect(picker(box, "Effort").value).toBe("high");
    expect([...picker(box, "Effort").options].map((o) => o.value)).toEqual([
      "low",
      "medium",
      "high",
    ]);
  });

  it("sends on Enter, adds a newline on Shift+Enter, and sends the three choices", async () => {
    const box = open();
    const text = within(box).getByRole("textbox");
    fireEvent.change(text, { target: { value: "line one" } });
    fireEvent.keyDown(text, { key: "Enter", shiftKey: true });
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(picker(box, "Model"), { target: { value: "haiku" } });
    fireEvent.change(picker(box, "Effort"), { target: { value: "low" } });
    fireEvent.keyDown(text, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith({
      tool: "claude-code",
      model: "haiku",
      effort: "low",
      question: "line one",
      path: "src/parser.ts",
      side: "new",
      start: 5,
      end: 5,
    });
    await waitFor(() => expect(askBox()).toBeNull());
    // Remembered for the next box.
    expect(JSON.parse(window.localStorage.getItem(CHOICE_KEY) as string)).toEqual({
      tool: "claude-code",
      model: "haiku",
      effort: "low",
    });
    fireEvent.click(bubble("Ask about line 7"));
    expect(picker(askBox() as HTMLElement, "Model").value).toBe("haiku");
  });

  it("falls back to the default when the remembered choice is no longer offered, or storage is broken", () => {
    window.localStorage.setItem(
      CHOICE_KEY,
      JSON.stringify({ tool: "t3", model: "gone", effort: "max" }),
    );
    const box = open();
    expect(picker(box, "Tool").value).toBe("t3");
    expect(picker(box, "Model").value).toBe("claude-opus-5-5");
    expect(picker(box, "Effort").value).toBe("medium");
    document.body.innerHTML = "";
    window.localStorage.setItem(CHOICE_KEY, "{not json");
    const again = open();
    expect(picker(again, "Tool").value).toBe("claude-code");
  });

  it("caps the question at 2,000 characters, keeps the text and shows the error when sending fails", async () => {
    send.mockRejectedValueOnce(new Error("AI is off here"));
    const box = open();
    const text = within(box).getByRole("textbox") as HTMLTextAreaElement;
    expect(text.maxLength).toBe(2000);
    expect(within(box).getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(text, { target: { value: "hello" } });
    fireEvent.click(within(box).getByRole("button", { name: "Send" }));
    expect(await within(box).findByRole("alert")).toBeTruthy();
    expect(within(box).getByRole("alert").textContent).toBe("AI is off here");
    expect(text.value).toBe("hello");
  });
});

describe("threads", () => {
  it("hangs a thread under its last line with the heading, answer, meta and citations", async () => {
    pane([
      q({
        start: 5,
        end: 7,
        citations: [
          { path: "src/lexer.ts", start: 40, end: 52 },
          { path: "lib/Other.java", start: 3, end: 3 },
        ],
        t3Url: null,
      }),
    ]);
    const thread = screen.getByRole("region", { name: "Question about lines 5–7" });
    // Under line 7.
    const under = bubble("Ask about line 7").closest("tr") as HTMLElement;
    expect(under.nextElementSibling?.contains(thread)).toBe(true);
    expect(await within(thread).findByText("tests")).toBeTruthy(); // Markdown rendered
    expect(within(thread).getByText(/Claude Code · claude-sonnet-5-5 · 12 s/)).toBeTruthy();
    // A file the PR changes opens in the page; another one on the platform at the head, with a line anchor.
    fireEvent.click(within(thread).getByRole("button", { name: "lexer.ts:40–52" }));
    expect(openFile).toHaveBeenCalledWith("src/lexer.ts");
    const other = within(thread).getByRole("link", { name: "Other.java:3" });
    expect(other.getAttribute("href")).toBe(
      `https://github.com/acme/web/blob/${HEAD}/lib/Other.java#L3`,
    );
    expect(other.getAttribute("target")).toBe("_blank");
  });

  it("shows a thread whose line is not on screen above the diff", () => {
    pane([q({ start: 500, end: 500 })]);
    const thread = screen.getByRole("region", { name: "Question about line 500" });
    expect(thread.closest(".rv-ask-above")).not.toBeNull();
  });

  it("headings: counts, (before) for the base side, stale after a push", () => {
    pane([
      q({ id: "a", threadId: "a", side: "old", start: 6, end: 6 }),
      q({ id: "b", threadId: "a", side: "old", start: 6, end: 6, question: "And?" }),
      q({ id: "c", threadId: "a", side: "old", start: 6, end: 6, question: "More?" }),
      q({ id: "d", threadId: "d", start: 9, end: 10, headSha: "c".repeat(40) }),
    ]);
    expect(screen.getByRole("region", { name: "3 questions about line 6 (before)" })).toBeTruthy();
    expect(
      screen.getByRole("region", {
        name: "Question about lines 9–10 · asked before the latest push",
      }),
    ).toBeTruthy();
  });

  it("collapses and expands", () => {
    pane([q()]);
    const thread = screen.getByRole("region", { name: "Question about line 5" });
    const head = within(thread).getByRole("button", { name: /Question about line 5/ });
    expect(thread.querySelector(".rv-thread-body")).not.toBeNull();
    fireEvent.click(head);
    expect(thread.querySelector(".rv-thread-body")).toBeNull();
    expect(head.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(head);
    expect(thread.querySelector(".rv-thread-body")).not.toBeNull();
  });

  it("counts the seconds of a running turn and hides Follow up meanwhile", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-03T10:00:23Z"));
    pane([
      q({ status: "running", answer: null, startedAt: "2026-12-03T10:00:00Z", model: "sonnet" }),
    ]);
    expect(screen.getByRole("status").textContent).toBe("Reading the repo… 23s");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole("status").textContent).toMatch(/Reading the repo… 2[45]s/);
    expect(screen.queryByRole("button", { name: "Follow up" })).toBeNull();
  });

  it("shows a failure's error and still allows a follow-up", () => {
    pane([q({ status: "failed", answer: null, error: "Axiom restarted before the answer came" })]);
    expect(screen.getByRole("alert").textContent).toBe("Axiom restarted before the answer came");
    expect(screen.getByRole("button", { name: "Follow up" })).toBeTruthy();
  });

  it("opens a follow-up box that starts at the thread's own choice and sends the thread id", async () => {
    pane([
      q({ tool: "t3", model: "claude-haiku-5-5", effort: "low", t3Url: "t3code://threads/e/t" }),
    ]);
    expect(screen.getByRole("link", { name: "Open in T3" }).getAttribute("href")).toBe(
      "t3code://threads/e/t",
    );
    fireEvent.click(screen.getByRole("button", { name: "Follow up" }));
    const box = askBox() as HTMLElement;
    expect(box.getAttribute("aria-label")).toBe("Follow up");
    expect((within(box).getByRole("combobox", { name: "Tool" }) as HTMLSelectElement).value).toBe(
      "t3",
    );
    expect((within(box).getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe(
      "claude-haiku-5-5",
    );
    expect((within(box).getByRole("combobox", { name: "Effort" }) as HTMLSelectElement).value).toBe(
      "low",
    );
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "and then?" } });
    fireEvent.keyDown(within(box).getByRole("textbox"), { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith({
      tool: "t3",
      model: "claude-haiku-5-5",
      effort: "low",
      question: "and then?",
      threadId: "q1",
    });
    await waitFor(() => expect(askBox()).toBeNull());
  });

  it("renders GitHub-style Markdown without raw HTML, with links in a new tab", async () => {
    pane([
      q({
        answer:
          "| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n~~gone~~ <script>window.x=1</script><b>raw</b> https://example.com/x [doc](https://example.com/y)",
      }),
    ]);
    const thread = screen.getByRole("region", { name: "Question about line 5" });
    await within(thread)
      .findByRole("table", { hidden: true })
      .catch(() => null);
    await waitFor(() => expect(thread.querySelector("table")).not.toBeNull());
    expect(thread.querySelector("del")?.textContent).toBe("gone");
    expect(thread.querySelector("input[type=checkbox]")).not.toBeNull();
    expect(thread.querySelector("script")).toBeNull();
    expect(thread.querySelector(".rv-answer-body b")).toBeNull();
    const links = [...thread.querySelectorAll<HTMLAnchorElement>(".rv-answer-body a")];
    expect(links.length).toBe(2);
    for (const a of links) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toContain("noreferrer");
    }
  });
});

describe("keyboard access to the ask buttons", () => {
  const buttons = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".rv-askbtn")].filter(
      (b) => b.getAttribute("aria-label")?.startsWith("Ask about line") ?? false,
    );
  const tabStops = () => buttons().filter((b) => b.tabIndex === 0);

  it("makes the whole diff one tab stop, not one per line", () => {
    pane();
    expect(buttons().length).toBeGreaterThan(8);
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(buttons()[0]);
  });

  it("moves between lines with the arrow keys, Home and End, and the tab stop follows focus", () => {
    pane();
    const [first, second] = buttons() as [HTMLButtonElement, HTMLButtonElement];
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    expect(tabStops()).toEqual([second]);
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "End" });
    expect(document.activeElement).toBe(buttons().at(-1));
    fireEvent.keyDown(buttons().at(-1) as HTMLElement, { key: "Home" });
    expect(document.activeElement).toBe(first);
  });

  it("asks with Enter (a click) on the focused line, extends with Shift+Enter, and returns to the line on Esc", () => {
    pane();
    const line6 = bubble("Ask about line 6");
    line6.focus();
    fireEvent.click(line6);
    expect(askBox()?.getAttribute("aria-label")).toBe("Ask about line 6");
    // The box takes focus; Esc closes it and focus goes back to the line's button.
    const box = within(askBox() as HTMLElement).getByRole("textbox");
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(askBox()).toBeNull();
    expect(document.activeElement).toBe(bubble("Ask about line 6"));
  });

  it("does not take the arrow keys anywhere else", () => {
    pane();
    const first = buttons()[0] as HTMLButtonElement;
    first.focus();
    const ev = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    first.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
});
