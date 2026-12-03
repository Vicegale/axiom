import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiffPane, type DiffPaneProps } from "../DiffPane";
import { ADDED, MULTI_HUNK, WHITESPACE_ONLY } from "../diff/fixtures";
import { parseReviewTarget, type ReviewTarget } from "../lib/review-id";
import { useViewSettings, VIEW_DEFAULTS } from "../lib/viewSettings";
import type { ReviewFile } from "../types";
import { clearContentCache } from "./content";
import { useDiffMode } from "./layout";
import { ViewMenu } from "./ViewMenu";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const gh = parseReviewTarget("github:acme/web#42") as ReviewTarget;
const gl = parseReviewTarget("gitlab:gitlab.com/acme/web!7") as ReviewTarget;

/** A 60-line head file that agrees with MULTI_HUNK's new side. */
function headText(): string {
  const lines = Array.from({ length: 60 }, (_, i) => `// line ${i + 1}`);
  const put = (at: number, rows: string[]) => lines.splice(at - 1, rows.length, ...rows);
  put(3, [
    "const x = 1;",
    "const y = 2;",
    "const z = 30;",
    "const w = 4;",
    "export function run() {",
    "  return x + y;",
  ]);
  put(41, [
    "  parse(input: string) {",
    "    const tokens = this.lex(input);",
    "    return this.build(tokens, true);",
    "  }",
    "",
    "  lex(input: string) {",
  ]);
  return `${lines.join("\n")}\n`;
}

function make(over: Partial<ReviewFile> = {}): ReviewFile {
  return {
    path: "src/parser.ts",
    previousPath: null,
    status: "modified",
    additions: 4,
    deletions: 2,
    patch: MULTI_HUNK,
    contentKey: "0".repeat(20),
    role: "application",
    family: "application",
    ...over,
  };
}

let fetched: string[];
let reply: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  clearContentCache();
  window.localStorage.clear();
  fetched = [];
  reply = () => new Response(headText(), { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      fetched.push(input);
      return reply(input);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function pane(over: Partial<DiffPaneProps> = {}, file = make()) {
  const props: DiffPaneProps = {
    file,
    target: gh,
    diff: { headSha: HEAD, baseSha: BASE, effectiveBase: null },
    settings: VIEW_DEFAULTS,
    mode: "unified",
    order: [file.path],
    onSelect: () => {},
    ...over,
  };
  return render(<DiffPane {...props} />);
}

const frames = () => [...document.querySelectorAll(".rv-frame")];
const gapButtons = () => [...document.querySelectorAll<HTMLButtonElement>(".rv-gapbtn")];

describe("unified", () => {
  it("outlines every hunk: header row with ranges and section, rows in a frame, gaps between and after", async () => {
    pane();
    expect(frames()).toHaveLength(2);
    const heads = [...document.querySelectorAll(".rv-hh")].map((h) => h.textContent);
    expect(heads[0]).toBe('@@ -3,5 +3,6 @@ import { a } from "./a";');
    expect(heads[1]).toBe("@@ -40,6 +41,6 @@ class Parser {");
    // Old and new line numbers, one row per patch line.
    const rows = frames()[0]?.querySelectorAll("tr") ?? [];
    expect(rows).toHaveLength(7);
    const cells = [...(rows[2]?.querySelectorAll("td") ?? [])].map((c) => c.textContent);
    expect(cells[0]).toBe("5"); // the deleted line: old number only
    expect(cells[1]).toBe("");
    expect(rows[2]?.className).toContain("rk-del");
    expect(rows[3]?.className).toContain("rk-add");
    // Gap before the first hunk (lines 1-2), between (9-40), and after the last once the file is known.
    await waitFor(() => expect(gapButtons()).toHaveLength(3));
    expect(gapButtons().map((b) => b.textContent)).toEqual([
      "⋯ Show 2 unchanged lines",
      "⋯ Show 32 unchanged lines",
      "⋯ Show 14 unchanged lines",
    ]);
  });

  it("marks the changed words on a paired line", () => {
    pane();
    const marks = [...document.querySelectorAll("mark.rv-w")].map((m) => m.textContent);
    expect(marks).toContain("3");
    expect(marks).toContain("30");
  });
});

describe("gaps", () => {
  it("opening the gap between two hunks joins their frames and shows the head file's lines", async () => {
    pane();
    await waitFor(() => expect(fetched).toHaveLength(2)); // head, and base for the removed lines
    expect(fetched[0]).toContain(`sha=${HEAD}`);
    expect(fetched[1]).toContain(`sha=${BASE}`);
    await screen.findByRole("button", { name: "⋯ Show 14 unchanged lines" });
    fireEvent.click(screen.getByRole("button", { name: "⋯ Show 32 unchanged lines" }));
    await waitFor(() => expect(frames()).toHaveLength(1));
    const text = frames()[0]?.textContent ?? "";
    expect(text).toContain("// line 20");
    expect(text).toContain("const tokens = this.lex(input);");
    // Base numbers come from the hunk offsets: new line 9 is old line 8.
    const row = [...document.querySelectorAll("tr")].find((r) =>
      r.textContent?.includes("// line 9"),
    );
    expect([...(row?.querySelectorAll("td") ?? [])].slice(0, 2).map((c) => c.textContent)).toEqual([
      "8",
      "9",
    ]);
    expect(document.querySelectorAll(".rv-hh")).toHaveLength(1);
  });

  it("shows no after-last gap and no expansion for a file over the 1,000,000 character limit", async () => {
    reply = () =>
      new Response(JSON.stringify({ error: { message: "too large" } }), { status: 413 });
    pane();
    await screen.findByText(/over 1,000,000 characters/);
    expect(gapButtons()).toHaveLength(0);
    expect(frames()).toHaveLength(2);
    expect(document.querySelectorAll("mark.rv-w").length).toBeGreaterThan(0);
  });

  it("does not expand when the head file is not the one the patch was cut from", async () => {
    reply = () => new Response("nothing\nlike\nthe patch\n", { status: 200 });
    pane();
    await screen.findByText(/cannot be expanded/);
    expect(gapButtons()).toHaveLength(0);
  });
});

describe("split", () => {
  it("draws old on the left, new on the right, with empty cells for one-sided changes", () => {
    pane({ mode: "split" });
    expect(frames()).toHaveLength(2);
    const rows = [...(frames()[0]?.querySelectorAll("tr") ?? [])];
    const cells = (r: Element | undefined) => [...(r?.querySelectorAll("td") ?? [])];
    // "-const z = 3;" pairs with "+const z = 30;" on one line; "+const w = 4;" is right-only.
    expect(cells(rows[2])[0]?.textContent).toBe("5");
    expect(cells(rows[2])[1]?.textContent).toContain("const z = 3;");
    expect(cells(rows[2])[2]?.textContent).toBe("5");
    expect(cells(rows[2])[3]?.textContent).toContain("const z = 30;");
    expect(cells(rows[3])[1]?.className).toContain("rv-empty");
    expect(cells(rows[3])[3]?.textContent).toContain("const w = 4;");
    expect(document.querySelector(".rv-blocks")?.getAttribute("data-mode")).toBe("split");
    // The same words are marked as in unified.
    expect([...document.querySelectorAll("mark.rv-w")].map((m) => m.textContent)).toContain("30");
  });
});

describe("whitespace", () => {
  const ws = make({ patch: WHITESPACE_ONLY, additions: 2, deletions: 2 });
  it("merges whitespace-only pairs into unchanged lines", () => {
    pane(
      { settings: { ...VIEW_DEFAULTS, ignoreWhitespace: true } },
      make({
        patch: `${WHITESPACE_ONLY}`.replace(" }\n-const a", " }\n-const a"),
      }),
    );
    // Everything in this patch merges.
    expect(screen.getByText("Only whitespace changed in this file.")).toBeTruthy();
  });
  it("keeps real changes and the file's +/- counts", () => {
    const patch = `${WHITESPACE_ONLY}`.replace("+const a = [1, 2];", "+const a = [1, 2, 3];");
    pane({ settings: { ...VIEW_DEFAULTS, ignoreWhitespace: true } }, { ...ws, patch });
    expect(screen.queryByText("Only whitespace changed in this file.")).toBeNull();
    expect(document.querySelectorAll("tr.rk-add")).toHaveLength(1);
    expect(screen.getByText("+2")).toBeTruthy();
    expect(screen.getByText("−2")).toBeTruthy();
  });
  it("shows the whitespace lines when the option is off", () => {
    pane({}, ws);
    expect(document.querySelectorAll("tr.rk-add")).toHaveLength(2);
  });
});

describe("big files", () => {
  const big = () => {
    const rows = Array.from({ length: 401 }, (_, i) => `+line ${i}`).join("\n");
    return make({
      patch: `@@ -0,0 +1,401 @@\n${rows}\n`,
      status: "added",
      additions: 401,
      deletions: 0,
    });
  };
  it("starts collapsed behind Load diff and fetches nothing until opened", async () => {
    pane({}, big());
    expect(screen.getByText("401 changed lines.")).toBeTruthy();
    expect(frames()).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetched).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
    expect(frames()).toHaveLength(1);
    await waitFor(() => expect(fetched).toHaveLength(1));
    expect(document.querySelectorAll("tr.rk-add")).toHaveLength(401);
  });
  it("opens a file of exactly 400 changed lines at once", () => {
    const rows = Array.from({ length: 400 }, (_, i) => `+line ${i}`).join("\n");
    pane({}, make({ patch: `@@ -0,0 +1,400 @@\n${rows}\n`, status: "added" }));
    expect(screen.queryByRole("button", { name: "Load diff" })).toBeNull();
  });
});

describe("no patch", () => {
  it("says GitHub sent no diff", () => {
    pane({}, make({ patch: null }));
    expect(
      screen.getByText(
        "GitHub sent no diff for this file: it's binary, or too large to show here. See it on GitHub.",
      ),
    ).toBeTruthy();
    expect(fetched).toHaveLength(0);
  });
  it("uses GitLab's name on GitLab", () => {
    pane({ target: gl }, make({ patch: null }));
    expect(screen.getByText(/GitLab sent no diff for this file.*See it on GitLab\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open on GitLab ↗" })).toBeTruthy();
  });
  it("tells a rename without changes from a missing diff", () => {
    pane(
      {},
      make({ patch: null, status: "renamed", additions: 0, deletions: 0, previousPath: "a.ts" }),
    );
    expect(screen.getByText("Renamed with no content changes.")).toBeTruthy();
  });
});

describe("header and moving between files", () => {
  it("shows path, status, the old path, counts, the changed-since chip and the Viewed seam", () => {
    const onChange = vi.fn();
    pane(
      { changedSince: true, viewed: { checked: false, onChange } },
      make({ status: "renamed", previousPath: "src/old.ts" }),
    );
    const head = screen.getByRole("heading", { name: "src/parser.ts" })
      .parentElement as HTMLElement;
    expect(head.textContent).toContain("renamed");
    expect(head.textContent).toContain("from src/old.ts");
    expect(head.textContent).toContain("+4");
    expect(head.textContent).toContain("changed since you viewed it");
    fireEvent.click(within(head).getByRole("checkbox"));
    expect(onChange).toHaveBeenCalledWith(true);
  });
  it("disables Previous at the first file and Next at the last", () => {
    const onSelect = vi.fn();
    const { rerender } = pane({ order: ["a", "src/parser.ts", "z"], onSelect });
    fireEvent.click(screen.getByRole("button", { name: /Previous file/ }));
    expect(onSelect).toHaveBeenLastCalledWith("a");
    fireEvent.click(screen.getByRole("button", { name: /Next file/ }));
    expect(onSelect).toHaveBeenLastCalledWith("z");
    rerender(
      <DiffPane
        file={make()}
        target={gh}
        diff={{ headSha: HEAD, baseSha: BASE, effectiveBase: null }}
        settings={VIEW_DEFAULTS}
        mode="unified"
        order={["src/parser.ts", "z"]}
        onSelect={onSelect}
      />,
    );
    expect(
      (screen.getByRole("button", { name: /Previous file/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    rerender(
      <DiffPane
        file={make()}
        target={gh}
        diff={{ headSha: HEAD, baseSha: BASE, effectiveBase: null }}
        settings={VIEW_DEFAULTS}
        mode="unified"
        order={["a", "src/parser.ts"]}
        onSelect={onSelect}
      />,
    );
    expect((screen.getByRole("button", { name: /Next file/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("highlighting", () => {
  it("colours the file once its text is loaded, with both themes on every token", async () => {
    pane();
    await waitFor(() => expect(document.querySelectorAll(".rv-t").length).toBeGreaterThan(5));
    const t = document.querySelector<HTMLElement>(".rv-t");
    expect(t?.style.getPropertyValue("--tl")).toMatch(/^#/);
    expect(t?.style.getPropertyValue("--td")).toMatch(/^#/);
  });
  it("says so for a type with no grammar, and stays plain", async () => {
    pane({}, make({ path: "data/blob.xyz" }));
    expect(screen.getByText("No highlighting for this file type.")).toBeTruthy();
    await waitFor(() => expect(fetched.length).toBeGreaterThan(0));
    expect(document.querySelectorAll(".rv-t")).toHaveLength(0);
  });
  it("reads the base side of an effective diff at its effective base", async () => {
    pane({ diff: { headSha: HEAD, baseSha: "c".repeat(40), effectiveBase: BASE } });
    await waitFor(() => expect(fetched).toHaveLength(2));
    expect(fetched.some((u) => u.includes(`sha=${BASE}`))).toBe(true);
  });
  it("reads only the base for a deleted file and only the head for an added one", async () => {
    pane({}, make({ status: "deleted", patch: "@@ -1,2 +0,0 @@\n-gone\n-gone too\n" }));
    await waitFor(() => expect(fetched).toHaveLength(1));
    expect(fetched[0]).toContain(`sha=${BASE}`);
  });
  it("shows an added file's lines without any gap", async () => {
    pane({}, make({ status: "added", patch: ADDED }));
    await waitFor(() => expect(fetched).toHaveLength(1));
    expect(gapButtons()).toHaveLength(0);
  });
});

function Probe({ saved, status }: { saved?: "split" | "unified"; status?: string }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const { mode, locked } = useDiffMode(el, saved, status);
  return (
    <div ref={setEl} data-testid="p">
      {mode}
      {locked ? " locked" : ""}
    </div>
  );
}

function Harness() {
  const [settings, set] = useViewSettings();
  const [mode, setMode] = useState<"split" | "unified">("unified");
  return (
    <ViewMenu settings={settings} onChange={set} mode={mode} modeLocked={false} onMode={setMode} />
  );
}

describe("the width rule", () => {
  let fire: (w: number) => void;
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (e: { contentRect: { width: number } }[]) => void) {
          fire = (w) => cb([{ contentRect: { width: w } }]);
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  const shown = () => screen.getByTestId("p").textContent;
  it("goes split from 960, unified below 900, and keeps the mode in between", () => {
    render(<Probe />);
    expect(shown()).toBe("unified");
    act(() => fire(1000));
    expect(shown()).toBe("split");
    act(() => fire(930));
    expect(shown()).toBe("split");
    act(() => fire(850));
    expect(shown()).toBe("unified");
    act(() => fire(930));
    expect(shown()).toBe("unified");
    act(() => fire(960));
    expect(shown()).toBe("split");
  });
  it("lets an explicit choice win, except for added and deleted files", () => {
    const { rerender } = render(<Probe saved="unified" />);
    act(() => fire(1400));
    expect(shown()).toBe("unified");
    rerender(<Probe saved="split" />);
    act(() => fire(500));
    expect(shown()).toBe("split");
    rerender(<Probe saved="split" status="added" />);
    expect(shown()).toBe("unified locked");
    rerender(<Probe saved="split" status="deleted" />);
    expect(shown()).toBe("unified locked");
  });
});

describe("the View menu", () => {
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: /^View/ }));
  it("counts the checkbox options that are on, and saves them", () => {
    render(<Harness />);
    openMenu();
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Wrap lines/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Hide whitespace changes/ }));
    expect(screen.getByRole("button", { name: "View · 2" })).toBeTruthy();
    const saved = JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}");
    expect(saved.wrap).toBe(true);
    expect(saved.ignoreWhitespace).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Real/ }));
    expect(JSON.parse(window.localStorage.getItem("axiom-review-view") ?? "{}").diffView).toBe(
      "real",
    );
    // Outline new files is stored but says it waits for folding.
    expect(screen.getByText(/takes effect when folding arrives/)).toBeTruthy();
  });
  it("still works for the visit when storage throws", () => {
    const boom = () => {
      throw new Error("blocked");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    render(<Harness />);
    openMenu();
    fireEvent.click(screen.getByRole("checkbox", { name: /Outline new files/ }));
    expect(screen.getByRole("button", { name: "View · 1" })).toBeTruthy();
    vi.restoreAllMocks();
  });
  it("disables Wrap in split, and locks the layout for added files", () => {
    const { rerender } = render(
      <ViewMenu
        settings={VIEW_DEFAULTS}
        onChange={() => {}}
        mode="split"
        modeLocked={false}
        onMode={() => {}}
      />,
    );
    openMenu();
    expect(
      (screen.getByRole("checkbox", { name: /Wrap lines/ }) as HTMLInputElement).disabled,
    ).toBe(true);
    rerender(
      <ViewMenu
        settings={VIEW_DEFAULTS}
        onChange={() => {}}
        mode="unified"
        modeLocked
        onMode={() => {}}
      />,
    );
    expect((screen.getByRole("radio", { name: /Split/ }) as HTMLInputElement).disabled).toBe(true);
  });
});
