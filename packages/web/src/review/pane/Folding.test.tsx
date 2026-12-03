import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiffPane, type DiffPaneProps } from "../DiffPane";
import { MULTI_HUNK } from "../diff/fixtures";
import { parseReviewTarget, type RemoteReviewTarget } from "../lib/review-id";
import { VIEW_DEFAULTS } from "../lib/viewSettings";
import type { ReviewFile } from "../types";
import { clearContentCache } from "./content";
import type { FoldRange } from "./fold/ranges";

// Tree-sitter needs a real browser for its WASM; here the parse is faked and only what the pane
// does with the ranges is tested. The ranges themselves are tested against real grammars in
// fold/ranges.test.ts.
let ranges: FoldRange[] | null;
vi.mock("./fold/load", async (orig) => ({
  ...(await orig<typeof import("./fold/load")>()),
  loadFolds: vi.fn(async () => ranges),
}));

const HEAD = "a".repeat(40);
const gh = parseReviewTarget("github:acme/web#42") as RemoteReviewTarget;

/** The 60-line head file that agrees with MULTI_HUNK's new side (see DiffPane.test.tsx). */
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

const run: FoldRange = { kind: "method", name: "run", start: 7, open: 7, end: 20 };
const parse: FoldRange = { kind: "method", name: "parse", start: 41, open: 41, end: 44 };
const parser: FoldRange = { kind: "class", name: "Parser", start: 38, open: 40, end: 60 };

let text: string;
beforeEach(() => {
  clearContentCache();
  window.localStorage.clear();
  text = headText();
  ranges = [run, parse, parser];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(text, { status: 200 })),
  );
});
afterEach(() => vi.unstubAllGlobals());

function pane(over: Partial<DiffPaneProps> = {}, f: ReviewFile = file) {
  return render(
    <DiffPane
      file={f}
      target={gh}
      diff={{ headSha: HEAD, baseSha: "b".repeat(40), effectiveBase: null }}
      settings={VIEW_DEFAULTS}
      mode="unified"
      order={[f.path]}
      onSelect={() => {}}
      {...over}
    />,
  );
}

const foldRows = () => [...document.querySelectorAll(".rv-foldrow")].map((r) => r.textContent);
const shownText = (t: string) => document.body.textContent?.includes(t) ?? false;
const gapTexts = () => [...document.querySelectorAll(".rv-gapbtn")].map((b) => b.textContent);
const arrow = (name: string) => screen.getByRole("button", { name });

describe("arrows and folded rows", () => {
  it("puts an arrow in the head number cell of the line where a body opens, once the file is parsed", async () => {
    pane();
    await screen.findByRole("button", { name: "Fold run" });
    expect(arrow("Fold run").getAttribute("aria-expanded")).toBe("true");
    expect(arrow("Fold run").textContent).toBe("▾");
    expect(arrow("Fold run").closest("td")?.className).toContain("rv-no-new");
    expect(arrow("Fold parse").closest("tr")?.textContent).toContain("parse(input: string)");
    // The class opens on line 40, which is not drawn: no arrow.
    expect(screen.queryByRole("button", { name: "Fold Parser" })).toBeNull();
  });

  it("folds a body to one row with its line count and the changed lines inside, and unfolds on a click", async () => {
    pane();
    fireEvent.click(await screen.findByRole("button", { name: "Fold parse" }));
    expect(foldRows()).toEqual(["⋯ 3 lines folded · parse · 2 changed lines inside"]);
    // The opening line stays; the body (42-44, with the changed line) is hidden.
    expect(shownText("parse(input: string) {")).toBe(true);
    expect(shownText("this.build(tokens, true)")).toBe(false);
    expect(arrow("Unfold parse").textContent).toBe("▸");
    fireEvent.click(screen.getByRole("button", { name: /3 lines folded · parse/ }));
    expect(foldRows()).toEqual([]);
    expect(shownText("this.build(tokens, true)")).toBe(true);
  });

  it("leaves out the changed count when the fold hides no change", async () => {
    pane();
    fireEvent.click(await screen.findByRole("button", { name: "Fold run" }));
    expect(foldRows()).toEqual(["⋯ 13 lines folded · run"]);
    // Lines 9-20 sat in the gap below; the gap now starts after the fold.
    expect(gapTexts()).toContain("⋯ Show 20 unchanged lines");
  });

  it("counts changed lines from the base side too (a deleted line drawn inside the body)", async () => {
    ranges = [{ kind: "method", name: "tokens", start: 41, open: 42, end: 44 }];
    pane();
    fireEvent.click(await screen.findByRole("button", { name: "Fold tokens" }));
    expect(foldRows()).toEqual(["⋯ 2 lines folded · tokens · 2 changed lines inside"]);
  });

  it("never hides rows while its opening line is not on screen, and does once it is", async () => {
    ranges = [{ kind: "method", name: "far", start: 25, open: 25, end: 35 }, run, parse];
    pane();
    fireEvent.click(await screen.findByRole("button", { name: "Fold methods" }));
    // `far` opens at line 25, inside the 9-40 gap: nothing of it is drawn, no row is lost.
    await waitFor(() => expect(foldRows()).toHaveLength(2));
    expect(gapTexts()).toContain("⋯ Show 20 unchanged lines");
    expect(gapTexts()).toContain("⋯ Show 20 unchanged lines");
    // Open the gap (now lines 21-40): line 25 is on screen, so `far` folds.
    fireEvent.click(screen.getByRole("button", { name: "⋯ Show 20 unchanged lines" }));
    await waitFor(() => expect(shownText("// line 25")).toBe(true));
    expect(shownText("// line 26")).toBe(false);
    expect(shownText("// line 36")).toBe(true);
    expect(foldRows().some((r) => r?.includes("far"))).toBe(true);
  });

  it("hides a fold nested in another fold's body", async () => {
    ranges = [
      { kind: "method", name: "outer", start: 3, open: 4, end: 30 },
      { kind: "method", name: "inner", start: 7, open: 7, end: 20 },
    ];
    pane();
    fireEvent.click(await screen.findByRole("button", { name: "Fold methods" }));
    expect(foldRows()).toEqual(["⋯ 26 lines folded · outer · 3 changed lines inside"]);
  });

  it("folds in the split view as well", async () => {
    pane({ mode: "split" });
    fireEvent.click(await screen.findByRole("button", { name: "Fold parse" }));
    expect(foldRows()).toEqual(["⋯ 3 lines folded · parse · 2 changed lines inside"]);
    expect(shownText("this.build(tokens, true)")).toBe(false);
  });
});

describe("Fold methods and Unfold all", () => {
  it("folds every method and leaves classes open; Unfold all shows once something is folded", async () => {
    ranges = [run, parse, { ...parser, open: 41, end: 60, name: "Parser" }];
    pane();
    const fold = await screen.findByRole("button", { name: "Fold methods" });
    expect(screen.queryByRole("button", { name: "Unfold all" })).toBeNull();
    fireEvent.click(fold);
    expect(foldRows()).toHaveLength(2);
    // The class on the same line as `parse` stays open: the arrow there is the class's.
    expect(screen.getByRole("button", { name: "Unfold run" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unfold all" }));
    expect(foldRows()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Unfold all" })).toBeNull();
  });

  it("is not offered when the file has no foldable method, or does not fold at all", async () => {
    ranges = [parser];
    const { unmount } = pane();
    await waitFor(() => expect(document.querySelector(".rv-foldarrow")).toBeNull());
    expect(screen.queryByRole("button", { name: "Fold methods" })).toBeNull();
    unmount();
    clearContentCache();
    ranges = null;
    pane();
    await screen.findByRole("button", { name: /Show 14 unchanged lines/ });
    expect(screen.queryByRole("button", { name: "Fold methods" })).toBeNull();
  });
});

describe("Outline new files", () => {
  const added: ReviewFile = {
    ...file,
    path: "src/K.ts",
    status: "added",
    additions: 6,
    deletions: 0,
    patch: `@@ -0,0 +1,6 @@
+class K {
+  f() {
+    a();
+    b();
+  }
+}
`,
  };
  const k: FoldRange = { kind: "class", name: "K", start: 1, open: 1, end: 6 };
  const f: FoldRange = { kind: "method", name: "f", start: 2, open: 2, end: 5 };
  beforeEach(() => {
    text = "class K {\n  f() {\n    a();\n    b();\n  }\n}\n";
    ranges = [k, f];
  });

  it("opens an added file with its methods folded and its classes open, with no changed count", async () => {
    pane({ settings: { ...VIEW_DEFAULTS, outlineNewFiles: true } }, added);
    await waitFor(() => expect(foldRows()).toEqual(["⋯ 3 lines folded · f"]));
    expect(shownText("class K {")).toBe(true);
    expect(shownText("    a();")).toBe(false);
    expect(shownText("}")).toBe(true);
    expect(screen.getByRole("button", { name: "Fold K" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Unfold all" }));
    expect(shownText("    a();")).toBe(true);
  });

  it("leaves the file open when the option is off, and a modified file open when it is on", async () => {
    pane({}, added);
    await screen.findByRole("button", { name: "Fold f" });
    expect(foldRows()).toEqual([]);
    document.body.innerHTML = "";
    clearContentCache();
    text = headText();
    ranges = [run, parse];
    pane({ settings: { ...VIEW_DEFAULTS, outlineNewFiles: true } });
    await screen.findByRole("button", { name: "Fold run" });
    expect(foldRows()).toEqual([]);
  });
});

describe("Expand to method", () => {
  const outer: FoldRange = { kind: "method", name: "outer", start: 30, open: 30, end: 50 };
  const expandBtn = () => screen.queryByRole("button", { name: /Expand to method/ });

  it("is on the hunk header whose changes all sit in one method, and opens the gaps just enough", async () => {
    ranges = [outer];
    pane();
    const btn = await screen.findByRole("button", { name: "↕ Expand to method outer" });
    // Only the second hunk's changes (43-ish) are inside; the first hunk has none there.
    expect(screen.getAllByRole("button", { name: /Expand to method/ })).toHaveLength(1);
    expect(btn.closest(".rv-hh")?.textContent).toContain("@@ -40,6 +41,6 @@");
    fireEvent.click(btn);
    await waitFor(() => expect(shownText("// line 30")).toBe(true));
    expect(shownText("// line 29")).toBe(false);
    expect(shownText("// line 50")).toBe(true);
    expect(shownText("// line 51")).toBe(false);
    // The gaps above and below shrank instead of vanishing.
    expect(gapTexts()).toEqual([
      "⋯ Show 2 unchanged lines",
      "⋯ Show 21 unchanged lines",
      "⋯ Show 10 unchanged lines",
    ]);
    // Fully on screen: the button is gone.
    expect(expandBtn()).toBeNull();
  });

  it("is not there when the whole method is already drawn or the changes span methods", async () => {
    ranges = [{ kind: "method", name: "parse", start: 41, open: 41, end: 46 }];
    pane();
    await screen.findByRole("button", { name: "Fold parse" });
    expect(expandBtn()).toBeNull();
  });

  it("reaches the whole method over both gaps and joins the frames when the method holds them", async () => {
    ranges = [{ kind: "method", name: "big", start: 4, open: 4, end: 55 }];
    pane();
    const btns = await screen.findAllByRole("button", { name: "↕ Expand to method big" });
    expect(btns.length).toBeGreaterThan(0);
    fireEvent.click(btns[0] as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll(".rv-frame")).toHaveLength(1));
    expect(shownText("// line 55")).toBe(true);
    expect(shownText("// line 56")).toBe(false);
    expect(within(document.body).queryByRole("button", { name: /Expand to method/ })).toBeNull();
  });
});
