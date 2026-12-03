import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { expectAccessible } from "../test/axe";
import { FakeServer } from "../test/fakeApi";
import { seedTracker } from "../test/seed";
import { file } from "./list/fixtures";
import { nextChangeBlock, scrollToNextChange } from "./pane/changeBlocks";
import type { StoredPlan } from "./plan/types";
import type { ReviewData, ReviewFile, ViewedMark } from "./types";

const ID = "github:acme/web#42";
const URL_ID = encodeURIComponent(ID);
const HEAD = "a".repeat(40);

let server: FakeServer;
let review: ReviewData;
let marks: ViewedMark[];
let puts: { viewed: boolean; files: { path: string }[] }[];
let failPut: string | null;
let plan: StoredPlan | null;
let nativeFetch: typeof fetch;

const FILES = () => [
  file("src/parser.ts", "application"),
  file("src/lexer.ts", "application"),
  file("src/util.ts", "application"),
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
      files,
      truncated: false,
      fetchedAt: "2026-12-03T10:00:00Z",
      view: "real",
      effectiveBase: null,
      note: null,
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  server = new FakeServer();
  seedTracker(server);
  server.install();
  nativeFetch = globalThis.fetch;
  review = data(FILES());
  marks = [];
  puts = [];
  failPut = null;
  plan = null;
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
      if (path === `/api/review/${URL_ID}/content`) return new Response("", { status: 404 });
      if (path === `/api/review/${URL_ID}/head`) return json({ headSha: HEAD });
      if (path === "/api/review/settings") {
        return json({ ai: true, plan: { model: "sonnet", effort: "medium" }, timeoutMs: 300_000 });
      }
      if (path === `/api/review/${URL_ID}/plan`) {
        return json({
          status: plan ? "ready" : "none",
          plan,
          stale: false,
          error: null,
          startedAt: null,
          model: null,
          enabled: true,
        });
      }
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
  vi.unstubAllGlobals();
});

const markAll = (except: string[]) => {
  marks = review.diff.files
    .filter((f) => !except.includes(f.path))
    .map((f) => ({ path: f.path, contentKey: f.contentKey, at: "2026-12-03T10:00:00Z" }));
};

function start(path = `/review/${URL_ID}`) {
  const loc = memoryLocation({ path, record: true });
  render(<App router={{ hook: loc.hook, searchHook: loc.searchHook }} />);
  return loc;
}
const list = () => screen.getByRole("complementary", { name: "Files" });
/** Paths in the list's display order (the row links carry them). */
const shown = () =>
  [...list().querySelectorAll(".rv-row")].map((r) =>
    decodeURIComponent(r.querySelector("a")?.getAttribute("href")?.split("file=")[1] ?? ""),
  );
const open = () => screen.getByRole("region", { name: /^Diff of / }).getAttribute("aria-label");
const diffOf = (p: string) => `Diff of ${p}`;
const press = (key: string, init: KeyboardEventInit = {}, target: Element | Window = window) =>
  fireEvent.keyDown(target, { key, ...init });
const ready = async () => {
  await screen.findByRole("link", { name: "Add the parser" });
  await screen.findByRole("region", { name: /^Diff of / });
};
/** The header's Viewed checkbox (the rows' boxes are named "Viewed: <path>"). */
const headBox = () =>
  within(screen.getByRole("region", { name: /^Diff of / })).getByRole("checkbox", {
    name: /^Viewed/,
  }) as HTMLInputElement;

describe("the header checkbox", () => {
  it("ticks and unticks the open file like its row", async () => {
    start();
    await ready();
    const path = (open() as string).replace("Diff of ", "");
    const box = headBox;
    fireEvent.click(box());
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]?.files[0]?.path).toBe(path);
    expect(
      (within(list()).getByRole("checkbox", { name: `Viewed: ${path}` }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(box().checked).toBe(true);
    fireEvent.click(box());
    await waitFor(() => expect(puts[1]?.viewed).toBe(false));
    expect(box().checked).toBe(false);
  });

  it("rolls back when the save fails and shows the error", async () => {
    failPut = "database is locked";
    start();
    await ready();
    fireEvent.click(headBox());
    await screen.findByText(/Could not save the viewed marks: database is locked/);
    await waitFor(() => expect(headBox().checked).toBe(false));
  });

  it("says when the file changed since it was ticked, and a new tick clears it", async () => {
    marks = [{ path: "src/parser.ts", contentKey: "f".repeat(20), at: "2026-12-03T10:00:00Z" }];
    start(`/review/${URL_ID}?file=src%2Fparser.ts`);
    await ready();
    expect(screen.getByText("changed since you viewed it")).toBeTruthy();
    fireEvent.click(headBox());
    await waitFor(() => expect(screen.queryByText("changed since you viewed it")).toBeNull());
  });
});

describe("keys", () => {
  it("j and k move through the list's order, rewrite ?file= and stop at the ends", async () => {
    const loc = start();
    await ready();
    const order = shown();
    expect(open()).toBe(diffOf(order[0] as string));
    press("k");
    expect(open()).toBe(diffOf(order[0] as string));
    press("j");
    await waitFor(() => expect(open()).toBe(diffOf(order[1] as string)));
    expect(loc.history?.at(-1)).toBe(
      `/review/${URL_ID}?file=${encodeURIComponent(order[1] as string)}`,
    );
    press("k");
    await waitFor(() => expect(open()).toBe(diffOf(order[0] as string)));
    for (let i = 0; i < order.length + 2; i++) press("j");
    await waitFor(() => expect(open()).toBe(diffOf("package-lock.json")));
  });

  it("j and k move the topic picker with the file", async () => {
    plan = {
      headSha: HEAD,
      topics: [
        { title: "Parser", paths: ["src/parser.ts", "src/lexer.ts"] },
        { title: "Docs", paths: ["README.md"] },
      ],
      adjustments: { invented: [], repeated: [], emptyTopics: 0, leftOut: [], titlesCut: 0 },
      model: "m",
      durationMs: 1,
      createdAt: "2026-12-03T10:00:00Z",
    };
    window.localStorage.setItem("axiom-review-view", JSON.stringify({ groupBy: "plan" }));
    start(`/review/${URL_ID}?file=README.md`);
    await ready();
    const picker = (await within(list()).findByRole("combobox", {
      name: "Topic",
    })) as HTMLSelectElement;
    const order = shown();
    const at = order.indexOf("README.md");
    const before = order[at - 1] as string;
    expect(["src/parser.ts", "src/lexer.ts"]).toContain(before);
    fireEvent.change(picker, { target: { value: "1" } });
    await waitFor(() => expect(picker.value).toBe("1"));
    // k leaves the Docs topic for the last file of Parser, in the plan's order; the picker follows.
    press("k");
    await waitFor(() => expect(open()).toBe(diffOf(before)));
    await waitFor(() => expect(picker.value).toBe("0"));
    press("j");
    await waitFor(() => expect(open()).toBe(diffOf("README.md")));
    await waitFor(() => expect(picker.value).toBe("1"));
  });

  it.each([
    ["Ctrl", { ctrlKey: true }],
    ["Cmd", { metaKey: true }],
    ["Alt", { altKey: true }],
  ])("ignores keys with %s held", async (_n, mod) => {
    start();
    await ready();
    const first = open();
    for (const k of ["j", "k", "v", "s", "?"]) press(k, mod);
    expect(open()).toBe(first);
    expect(puts).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ignores keys while typing in a field", async () => {
    start();
    await ready();
    const first = open();
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    for (const k of ["j", "v", "?"]) press(k, {}, field);
    const area = document.createElement("textarea");
    document.body.append(area);
    press("j", {}, area);
    const sel = document.createElement("select");
    document.body.append(sel);
    press("j", {}, sel);
    expect(open()).toBe(first);
    expect(puts).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    field.remove();
    area.remove();
    sel.remove();
  });

  it("v marks, jumps to the next unviewed non-lock file and wraps; unticking stays", async () => {
    start();
    await ready();
    const order = shown();
    const lock = "package-lock.json";
    const counted = order.filter((p) => p !== lock);
    const first = counted[0] as string;
    const last = counted.at(-1) as string;
    markAll([first, lock]);
    // Reload with the marks: restart the page.
    document.body.innerHTML = "";
    start(`/review/${URL_ID}?file=${encodeURIComponent(last)}`);
    await screen.findByRole("region", { name: diffOf(last) });
    await waitFor(() =>
      expect(
        (within(list()).getByRole("checkbox", { name: `Viewed: ${last}` }) as HTMLInputElement)
          .checked,
      ).toBe(true),
    );
    // Untick the (viewed) last file: stays.
    press("v");
    await waitFor(() => expect(puts.at(-1)?.viewed).toBe(false));
    expect(open()).toBe(diffOf(last));
    // Tick it: jumps past the lock file (viewed or not) to the one unviewed counted file.
    press("v");
    await waitFor(() => expect(open()).toBe(diffOf(first)));
    expect(puts.at(-1)).toMatchObject({ viewed: true, files: [{ path: last }] });
    // Everything counted is now viewed except `first`; v on it ticks and stays (the lock does not count).
    press("v");
    await waitFor(() => expect(puts.at(-1)?.files[0]?.path).toBe(first));
    expect(open()).toBe(diffOf(first));
  });

  it("v skips viewed files in between", async () => {
    start();
    await ready();
    const order = shown().filter((p) => p !== "package-lock.json");
    markAll([order[0] as string, order[3] as string]);
    document.body.innerHTML = "";
    start(`/review/${URL_ID}?file=${encodeURIComponent(order[0] as string)}`);
    await screen.findByRole("region", { name: diffOf(order[0] as string) });
    await waitFor(() =>
      expect(
        (within(list()).getByRole("checkbox", { name: `Viewed: ${order[1]}` }) as HTMLInputElement)
          .checked,
      ).toBe(true),
    );
    press("v");
    await waitFor(() => expect(open()).toBe(diffOf(order[3] as string)));
  });

  it("s switches split and unified and saves the choice", async () => {
    start(`/review/${URL_ID}?file=src%2Fparser.ts`);
    await ready();
    const blocks = () => document.querySelector(".rv-blocks")?.getAttribute("data-mode");
    const was = blocks();
    press("s");
    const now = was === "split" ? "unified" : "split";
    await waitFor(() => expect(blocks()).toBe(now));
    expect(window.localStorage.getItem("axiom-review-layout")).toBe(now);
    press("s");
    await waitFor(() => expect(blocks()).toBe(was));
    expect(window.localStorage.getItem("axiom-review-layout")).toBe(was);
  });

  it("s does nothing on an added file", async () => {
    review = data([file("new.ts", "application", { status: "added" })]);
    start(`/review/${URL_ID}?file=new.ts`);
    await ready();
    window.localStorage.setItem("axiom-review-layout", "split");
    press("s");
    expect(document.querySelector(".rv-blocks")?.getAttribute("data-mode")).toBe("unified");
    expect(window.localStorage.getItem("axiom-review-layout")).toBe("split");
  });

  it("[ still folds the file list", async () => {
    start();
    await ready();
    const root = document.querySelector(".rv-layout") as HTMLElement;
    const was = root.hasAttribute("data-closed");
    press("[");
    expect(root.hasAttribute("data-closed")).toBe(!was);
  });
});

describe("the shortcuts panel", () => {
  it("opens from the button and from ?, closes on Esc, ? and Close, and is accessible", async () => {
    start();
    await ready();
    expect(screen.queryByRole("dialog")).toBeNull();
    const button = screen.getByRole("button", { name: "Keyboard shortcuts" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    const dlg = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    for (const k of ["j", "k", "]", "v", "s", "?", "Esc"]) {
      expect(within(dlg).getByText(k, { selector: "kbd" })).toBeTruthy();
    }
    await expectAccessible();
    fireEvent(dlg, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("?");
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    press("?");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("?");
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("] (next change block)", () => {
  /** A pane with a sticky header and rows at given tops (jsdom has no layout). */
  function pane(rows: { kind: "ctx" | "add" | "del"; top: number }[], split = false) {
    const el = document.createElement("main");
    el.innerHTML = `<header class="rv-diff-head"></header><section class="rv-frame"><table><tbody>${rows
      .map((r) =>
        split
          ? `<tr class="rv-r"><td class="rk-${r.kind === "ctx" ? "ctx" : r.kind}"></td></tr>`
          : `<tr class="rv-r rk-${r.kind}"></tr>`,
      )
      .join("")}</tbody></table></section>`;
    const trs = [...el.querySelectorAll("tr")];
    trs.forEach((tr, i) => {
      tr.getBoundingClientRect = () => ({ top: rows[i]?.top ?? 0 }) as DOMRect;
    });
    el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    (el.querySelector(".rv-diff-head") as HTMLElement).getBoundingClientRect = () =>
      ({ height: 30, top: 0 }) as DOMRect;
    el.scrollBy = vi.fn();
    return { el, trs };
  }

  it.each([false, true])(
    "picks the first block start more than 100px down (split: %s)",
    (split) => {
      const { el, trs } = pane(
        [
          { kind: "ctx", top: 40 },
          { kind: "add", top: 60 }, // a block start, but under 100px
          { kind: "add", top: 80 },
          { kind: "ctx", top: 100 },
          { kind: "del", top: 300 }, // next block start
          { kind: "add", top: 320 },
          { kind: "ctx", top: 340 },
          { kind: "add", top: 500 },
        ],
        split,
      );
      expect(nextChangeBlock(el)).toBe(trs[4]);
      expect(scrollToNextChange(el)).toBe(true);
      expect(el.scrollBy).toHaveBeenCalledWith({ top: 300 - 0 - 46 });
    },
  );

  it("does nothing when no block is left below", () => {
    const { el } = pane([
      { kind: "add", top: 60 },
      { kind: "ctx", top: 80 },
    ]);
    expect(scrollToNextChange(el)).toBe(false);
    expect(el.scrollBy).not.toHaveBeenCalled();
  });

  it("the key scrolls the diff pane", async () => {
    start();
    await ready();
    const main = screen.getByRole("main", { name: "Diff" });
    const spy = vi.fn();
    main.scrollBy = spy;
    const rows = [...main.querySelectorAll<HTMLElement>(".rv-frame tr.rv-r")];
    rows.forEach((r, i) => {
      r.getBoundingClientRect = () => ({ top: 150 + i * 20 }) as DOMRect;
    });
    main.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    press("]");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
