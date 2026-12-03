import { describe, expect, it } from "vitest";
import {
  ADDED,
  CRLF,
  DELETED,
  MOVED_LINE,
  MULTI_HUNK,
  NO_NEWLINE,
  TABS,
  WHITESPACE_ONLY,
} from "./fixtures";
import {
  buildFileView,
  buildOutline,
  changeBlockStarts,
  changedLinesInRange,
  changedWords,
  chooseMode,
  countChangedLines,
  hideWhitespace,
  mergeTokens,
  needsLoadDiff,
  pairChanges,
  parsePatch,
  splitItems,
  splitLines,
  unifiedItems,
  viewRows,
} from "./index";

const summary = (rows: { kind: string; oldNo?: number; newNo?: number }[]) =>
  rows.map((r) => `${r.kind[0]}${r.oldNo ?? "-"}/${r.newNo ?? "-"}`);

describe("parsePatch", () => {
  it("gives no hunks for an empty patch (a pure rename)", () => {
    expect(parsePatch("")).toEqual([]);
    expect(parsePatch("\n")).toEqual([]);
  });

  it("reads headers, sections and numbered rows of several hunks", () => {
    const hunks = parsePatch(MULTI_HUNK);
    expect(hunks.map((h) => [h.oldStart, h.oldLines, h.newStart, h.newLines, h.section])).toEqual([
      [3, 5, 3, 6, 'import { a } from "./a";'],
      [40, 6, 41, 6, "class Parser {"],
    ]);
    expect(summary(hunks[0]?.rows ?? [])).toEqual([
      "c3/3",
      "c4/4",
      "d5/-",
      "a-/5",
      "a-/6",
      "c6/7",
      "c7/8",
    ]);
    expect(hunks[1]?.rows).toHaveLength(7);
  });

  it("reads an added file and a deleted file", () => {
    const [added] = parsePatch(ADDED);
    expect(added?.oldLines).toBe(0);
    expect(summary(added?.rows ?? [])).toEqual(["a-/1", "a-/2", "a-/3"]);
    const [deleted] = parsePatch(DELETED);
    expect(deleted?.newStart).toBe(0);
    expect(summary(deleted?.rows ?? [])).toEqual(["d1/-", "d2/-"]);
  });

  it("treats a missing count as 1", () => {
    const [h] = parsePatch("@@ -5 +5 @@\n-a\n+b\n");
    expect([h?.oldLines, h?.newLines, h?.rows.length]).toEqual([1, 1, 2]);
  });

  it("marks lines before a no-newline marker", () => {
    const [h] = parsePatch(NO_NEWLINE);
    expect(h?.rows.map((r) => [r.kind, r.text, r.noNewline ?? false])).toEqual([
      ["context", "keep", false],
      ["del", "last", true],
      ["add", "last", true],
    ]);
  });

  it("drops carriage returns from CRLF content", () => {
    const [h] = parsePatch(CRLF);
    expect(h?.rows.map((r) => r.text)).toEqual(["keep", "old", "new"]);
  });

  it("keeps tabs and a trimmed empty context line", () => {
    const [h] = parsePatch(`${TABS}@@ -9,3 +9,3 @@\n a\n\n-b\n+c\n`);
    expect(h?.rows.map((r) => r.text)).toEqual([
      "\tindent",
      "\treturn 1;",
      "\t\treturn 1;",
      "\tend",
    ]);
    const second = parsePatch(`@@ -9,3 +9,3 @@\n a\n\n-b\n+c\n`)[0];
    expect(second?.rows.map((r) => r.kind)).toEqual(["context", "context", "del", "add"]);
  });

  it("does not take a deleted line starting with dashes for a file header", () => {
    const [h] = parsePatch("@@ -1,2 +1,1 @@\n--- not a header\n keep\n");
    expect(h?.rows.map((r) => r.kind)).toEqual(["del", "context"]);
  });
});

describe("splitLines", () => {
  it.each([
    ["", []],
    ["a\nb\n", ["a", "b"]],
    ["a\nb", ["a", "b"]],
    ["a\r\nb\r\n", ["a", "b"]],
    ["a\n\n", ["a", ""]],
  ])("%j", (text, lines) => expect(splitLines(text)).toEqual(lines));
});

describe("buildOutline", () => {
  const head = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);

  it("shows a gap before, between and (with the line count) after hunks", () => {
    const blocks = buildOutline(parsePatch(MULTI_HUNK), { headLineCount: 60 });
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap", "hunk", "gap"]);
    const gaps = blocks.filter((b) => b.type === "gap");
    expect(gaps.map((g) => [g.oldStart, g.newStart, g.count])).toEqual([
      [1, 1, 2],
      [8, 9, 32],
      [46, 47, 14],
    ]);
  });

  it("leaves out the after-last gap when the head file is unknown", () => {
    const blocks = buildOutline(parsePatch(MULTI_HUNK));
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap", "hunk"]);
  });

  it("has no gap before a hunk starting at line 1, none after a hunk reaching the end", () => {
    const blocks = buildOutline(parsePatch(ADDED), { headLineCount: 3 });
    expect(blocks.map((b) => b.type)).toEqual(["hunk"]);
    expect(buildOutline(parsePatch(DELETED), { headLineCount: 0 }).map((b) => b.type)).toEqual([
      "hunk",
    ]);
  });

  it("gives a rename with no hunks no blocks", () => {
    expect(buildOutline([], { headLines: head })).toEqual([]);
  });

  it("keeps the hunk header verbatim", () => {
    const hunk = buildOutline(parsePatch(MULTI_HUNK)).find((b) => b.type === "hunk");
    expect(hunk?.type === "hunk" && hunk.header).toEqual({
      oldStart: 3,
      oldLines: 5,
      newStart: 3,
      newLines: 6,
      section: 'import { a } from "./a";',
    });
  });

  it("opens a gap into context rows with base-side numbers from the offset", () => {
    const blocks = buildOutline(parsePatch(MULTI_HUNK), {
      headLines: head,
      expandedGaps: new Set([1]),
    });
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap"]);
    const frame = blocks[1];
    if (frame?.type !== "hunk") throw new Error("expected a frame");
    expect(frame.hunkIndexes).toEqual([0, 1]);
    // Added lines make the head 1 ahead of the base inside the gap.
    const inGap = frame.rows.filter((r) => r.text.startsWith("line "));
    expect(inGap).toHaveLength(32);
    expect(inGap[0]).toMatchObject({ oldNo: 8, newNo: 9, text: "line 9" });
    expect(inGap.at(-1)).toMatchObject({ oldNo: 39, newNo: 40, text: "line 40" });
    expect(frame.rows[0]).toMatchObject({ oldNo: 3, newNo: 3 });
    expect(frame.rows.at(-1)?.newNo).toBe(46);
    expect(frame.header).toMatchObject({ oldStart: 3, newStart: 3, oldLines: 43, newLines: 44 });
    // The section of the first hunk stays on the header.
    expect(frame.header.section).toBe('import { a } from "./a";');
  });

  it("opens the first and last gaps into the neighbouring frame", () => {
    const blocks = buildOutline(parsePatch(MULTI_HUNK), {
      headLines: head,
      expandedGaps: new Set([0, 2]),
    });
    expect(blocks.map((b) => b.type)).toEqual(["hunk", "gap", "hunk"]);
    const first = blocks[0];
    if (first?.type !== "hunk") throw new Error("frame");
    expect(first.rows[0]).toMatchObject({ oldNo: 1, newNo: 1 });
    expect(first.header.oldStart).toBe(1);
    const last = blocks[2];
    if (last?.type !== "hunk") throw new Error("frame");
    expect(last.rows.at(-1)).toMatchObject({ newNo: 60, oldNo: 59 });
  });

  it("cannot open a gap without the file text", () => {
    const blocks = buildOutline(parsePatch(MULTI_HUNK), {
      headLineCount: 60,
      expandedGaps: new Set([0, 1, 2]),
    });
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap", "hunk", "gap"]);
  });
});

describe("pairChanges", () => {
  const rows = (s: string) =>
    s
      .split("")
      .map((c) => ({ kind: c === "-" ? "del" : c === "+" ? "add" : "context", text: c }) as const);

  it.each([
    ["-+", [1, 0]],
    ["--++", [2, 3, 0, 1]],
    ["--+", [2, undefined, 0]],
    ["-++", [1, 0, undefined]],
    ["-+.-+", [1, 0, undefined, 4, 3]],
    ["+-", [1, 0]],
    ["---", [undefined, undefined, undefined]],
  ])("%s", (shape, expected) => expect(pairChanges(rows(shape))).toEqual(expected));
});

describe("changedWords", () => {
  const marked = (a: string, b: string) => {
    const w = changedWords(a, b);
    return [w.old.map(([s, e]) => a.slice(s, e)), w.new.map(([s, e]) => b.slice(s, e))];
  };

  it.each([
    ["const z = 3;", "const z = 30;", [["3"], ["30"]]],
    ["this.build(tokens)", "this.build(tokens, true)", [[], [", true"]]],
    ["foo(a, b)", "foo(a, c)", [["b"], ["c"]]],
    ["a  b", "a b", [["  "], [" "]]],
    ["same", "same", [[], []]],
    ["x = foo_bar", "x = fooBar", [["foo_bar"], ["fooBar"]]],
  ])("%j -> %j", (a, b, expected) => expect(marked(a as string, b as string)).toEqual(expected));

  it("marks tab changes", () => {
    expect(marked("\treturn 1;", "\t\treturn 1;")).toEqual([["\t"], ["\t\t"]]);
  });

  it("skips lines over 8,000 characters and huge token products", () => {
    const long = "word ".repeat(2000);
    expect(changedWords(long, `${long}x`)).toEqual({ old: [], new: [] });
    const a = Array.from({ length: 700 }, (_, i) => `a${i}`).join(" ");
    const b = Array.from({ length: 700 }, (_, i) => `b${i}`).join(" ");
    expect(a.length).toBeLessThan(8000);
    expect(changedWords(a, b)).toEqual({ old: [], new: [] });
  });

  it("handles astral characters by UTF-16 offsets", () => {
    const w = changedWords("a 😀 b", "a 😃 b");
    expect(w.old).toEqual([[2, 4]]);
    expect(w.new).toEqual([[2, 4]]);
  });
});

describe("viewRows and split", () => {
  it("marks the same pairs and words in unified and split", () => {
    const [h] = parsePatch(MULTI_HUNK);
    const v = viewRows(h?.rows ?? []);
    const del = v.rows.findIndex((r) => r.kind === "del");
    expect(v.rows[del]?.pair).toBe(del + 1);
    expect(v.rows[del + 1]?.pair).toBe(del);
    expect(v.rows[del]?.marks).toEqual([[10, 11]]);
    expect(v.rows[del + 2]?.pair).toBeUndefined();
    const change = v.split.filter((s) => s.kind === "change");
    expect(change).toHaveLength(2);
    expect(change[0]?.left).toBe(v.rows[del]);
    expect(change[0]?.right).toBe(v.rows[del + 1]);
    expect(change[1]?.left).toBeUndefined();
    expect(change[1]?.right?.text).toBe("const w = 4;");
    // Context rows sit on both sides.
    expect(v.split[0]?.left).toBe(v.split[0]?.right);
  });

  it("pairs a three-for-two change in order and leaves the extra deletion one-sided", () => {
    const rows = parsePatch("@@ -1,3 +1,2 @@\n-a1\n-a2\n-a3\n+b1\n+b2\n")[0]?.rows ?? [];
    const v = viewRows(rows);
    expect(v.split.map((s) => [s.left?.text, s.right?.text])).toEqual([
      ["a1", "b1"],
      ["a2", "b2"],
      ["a3", undefined],
    ]);
  });
});

describe("hideWhitespace", () => {
  it("merges whitespace-only pairs into context lines with the new text", () => {
    const [h] = parsePatch(WHITESPACE_ONLY);
    const { rows, merged } = hideWhitespace(h?.rows ?? []);
    expect(merged).toBe(2);
    expect(rows.map((r) => r.kind)).toEqual(["context", "context", "context", "context"]);
    expect(rows[1]).toMatchObject({ text: "    return 1;", oldNo: 2, newNo: 2 });
    expect(rows[3]).toMatchObject({ text: "const a = [1, 2];", oldNo: 4, newNo: 4 });
  });

  it("merges tab changes", () => {
    const [h] = parsePatch(TABS);
    expect(hideWhitespace(h?.rows ?? []).merged).toBe(1);
  });

  it("keeps a moved line as a change", () => {
    const [h] = parsePatch(MOVED_LINE);
    const { rows, merged } = hideWhitespace(h?.rows ?? []);
    expect(merged).toBe(0);
    expect(rows.filter((r) => r.kind !== "context")).toHaveLength(2);
  });

  it("pairs in order: a real change in the middle stays, whitespace pairs around it merge", () => {
    const rows = parsePatch("@@ -1,3 +1,3 @@\n- a\n-b\n-c \n+a\n+B\n+c\n")[0]?.rows ?? [];
    const out = hideWhitespace(rows).rows;
    expect(out.map((r) => `${r.kind[0]}:${r.text}`)).toEqual(["c:a", "d:b", "a:B", "c:c"]);
  });

  it("reports when only whitespace changed in the file, without touching the counts", () => {
    const hunks = parsePatch(WHITESPACE_ONLY);
    const outline = buildOutline(hunks);
    expect(buildFileView(outline, { hideWhitespace: true }).onlyWhitespace).toBe(true);
    expect(buildFileView(outline).onlyWhitespace).toBe(false);
    expect(countChangedLines(hunks)).toBe(4);
    const mixed = buildOutline(parsePatch(MULTI_HUNK));
    expect(buildFileView(mixed, { hideWhitespace: true }).onlyWhitespace).toBe(false);
    expect(buildFileView(buildOutline([]), { hideWhitespace: true }).onlyWhitespace).toBe(false);
  });

  it("recomputes pairs after merging", () => {
    const rows = parsePatch("@@ -1,3 +1,3 @@\n-x\n- a\n-y\n+p\n+a\n+q\n")[0]?.rows ?? [];
    const v = viewRows(rows, { hideWhitespace: true });
    expect(v.rows.map((r) => `${r.kind[0]}:${r.text}`)).toEqual([
      "d:x",
      "a:p",
      "c:a",
      "d:y",
      "a:q",
    ]);
    expect(v.rows[0]?.pair).toBe(1);
    expect(v.rows[3]?.pair).toBe(4);
  });
});

describe("mergeTokens", () => {
  const toks = [
    { content: "const", light: "#a", dark: "#b", fontStyle: 1 },
    { content: " z = " },
    { content: "30", light: "#c", dark: "#d" },
    { content: ";" },
  ];

  it("works without tokens", () => {
    expect(mergeTokens("abc", undefined)).toEqual([{ text: "abc", changed: false }]);
    expect(mergeTokens("abc", [], [[1, 2]])).toEqual([
      { text: "a", changed: false },
      { text: "b", changed: true },
      { text: "c", changed: false },
    ]);
    expect(mergeTokens("", undefined)).toEqual([]);
  });

  it("splits tokens at range edges and keeps their colours", () => {
    const segs = mergeTokens("const z = 30;", toks, [[10, 12]]);
    expect(segs.map((s) => [s.text, s.changed])).toEqual([
      ["const", false],
      [" z = ", false],
      ["30", true],
      [";", false],
    ]);
    expect(segs[0]).toEqual({
      text: "const",
      light: "#a",
      dark: "#b",
      fontStyle: 1,
      changed: false,
    });
    const split = mergeTokens("const z = 30;", toks, [[3, 7]]);
    expect(split.map((s) => [s.text, s.changed, s.light])).toEqual([
      ["con", false, "#a"],
      ["st", true, "#a"],
      [" z", true, undefined],
      [" = ", false, undefined],
      ["30", false, "#c"],
      [";", false, undefined],
    ]);
  });

  it("covers the whole text when tokens run short or long, and joins back exactly", () => {
    expect(
      mergeTokens("abcdef", [{ content: "abc" }])
        .map((s) => s.text)
        .join(""),
    ).toBe("abcdef");
    expect(
      mergeTokens("ab", [{ content: "abcdef" }])
        .map((s) => s.text)
        .join(""),
    ).toBe("ab");
  });

  it("handles overlapping and unsorted ranges", () => {
    const segs = mergeTokens("abcdef", undefined, [
      [3, 5],
      [0, 2],
      [1, 4],
    ]);
    expect(
      segs
        .filter((s) => s.changed)
        .map((s) => s.text)
        .join(""),
    ).toBe("abcde");
  });
});

describe("chooseMode", () => {
  it.each([
    [{ paneWidth: 1200 }, "split"],
    [{ paneWidth: 960 }, "split"],
    [{ paneWidth: 959, previous: "unified" }, "unified"],
    [{ paneWidth: 959, previous: "split" }, "split"],
    [{ paneWidth: 900, previous: "split" }, "split"],
    [{ paneWidth: 899, previous: "split" }, "unified"],
    [{ paneWidth: 500, previous: "split" }, "unified"],
    [{ paneWidth: 0, previous: "split" }, "split"],
    [{ paneWidth: 1400, saved: "unified" }, "unified"],
    [{ paneWidth: 400, saved: "split" }, "split"],
    [{ paneWidth: 1400, saved: "split", status: "added" }, "unified"],
    [{ paneWidth: 1400, status: "deleted" }, "unified"],
    [{ paneWidth: 1400, status: "renamed" }, "split"],
  ] as const)("%j -> %s", (input, mode) => expect(chooseMode(input)).toBe(mode));

  it("follows a resize through the hysteresis band", () => {
    let mode = chooseMode({ paneWidth: 700 });
    const seen: string[] = [];
    for (const w of [700, 920, 970, 920, 890, 920]) {
      mode = chooseMode({ paneWidth: w, previous: mode });
      seen.push(mode);
    }
    expect(seen).toEqual(["unified", "unified", "split", "split", "unified", "unified"]);
  });
});

describe("changeBlockStarts", () => {
  it("finds the first row of each run of changes", () => {
    const [h] = parsePatch(MULTI_HUNK);
    const v = viewRows(h?.rows ?? []);
    expect(changeBlockStarts(v.rows)).toEqual([2]);
    expect(changeBlockStarts(v.split)).toEqual([2]);
  });

  it("keeps blocks on either side of a gap or header separate", () => {
    const outline = buildOutline(parsePatch("@@ -1,1 +1,1 @@\n-a\n+b\n@@ -9,1 +9,1 @@\n-c\n+d\n"));
    const { blocks } = buildFileView(outline);
    const items = unifiedItems(blocks);
    expect(items.map((i) => i.kind)).toEqual([
      "header",
      "del",
      "add",
      "gap",
      "header",
      "del",
      "add",
    ]);
    expect(changeBlockStarts(items)).toEqual([1, 5]);
    expect(changeBlockStarts(splitItems(blocks))).toEqual([1, 4]);
  });

  it("counts a change at the very start and adjacent frames", () => {
    expect(
      changeBlockStarts([{ kind: "add" }, { kind: "add" }, { kind: "context" }, { kind: "del" }]),
    ).toEqual([0, 3]);
    expect(changeBlockStarts([])).toEqual([]);
  });
});

describe("counts", () => {
  it("counts changed lines and the Load diff threshold", () => {
    expect(countChangedLines(parsePatch(MULTI_HUNK))).toBe(5);
    expect(countChangedLines(parsePatch(""))).toBe(0);
    expect(needsLoadDiff(400)).toBe(false);
    expect(needsLoadDiff(401)).toBe(true);
  });

  it("counts changes inside a line range on either side", () => {
    const hunks = parsePatch(MULTI_HUNK);
    // New side: first hunk changes sit at new lines 5 (z = 30), 6 (w = 4); the deletion is before new line 5.
    expect(changedLinesInRange(hunks, "new", 1, 100)).toBe(5);
    expect(changedLinesInRange(hunks, "new", 5, 6)).toBe(3);
    expect(changedLinesInRange(hunks, "new", 6, 6)).toBe(1);
    expect(changedLinesInRange(hunks, "new", 7, 40)).toBe(0);
    expect(changedLinesInRange(hunks, "new", 41, 50)).toBe(2);
    // Old side: the deletion is old line 5; additions sit before old line 6.
    expect(changedLinesInRange(hunks, "old", 5, 5)).toBe(1);
    expect(changedLinesInRange(hunks, "old", 6, 6)).toBe(2);
    expect(changedLinesInRange(hunks, "old", 1, 4)).toBe(0);
  });
});

describe("whole file", () => {
  it("renders an added file as one unified-only frame", () => {
    const { blocks } = buildFileView(buildOutline(parsePatch(ADDED), { headLineCount: 3 }));
    expect(blocks).toHaveLength(1);
    expect(chooseMode({ paneWidth: 2000, status: "added" })).toBe("unified");
  });
});
