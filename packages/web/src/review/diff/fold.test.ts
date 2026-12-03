import { describe, expect, it } from "vitest";
import { ADDED, MULTI_HUNK } from "./fixtures";
import {
  applyFolds,
  buildFileView,
  buildOutline,
  expandPlan,
  methodOfChanges,
  parsePatch,
  type ViewBlock,
} from "./index";

const head = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
const hunks = parsePatch(MULTI_HUNK);

function view(opts: Parameters<typeof buildOutline>[1] = {}): ViewBlock[] {
  return buildFileView(buildOutline(hunks, { headLines: head, ...opts })).blocks;
}
const all = () => view({ expandedGaps: new Set([0, 1, 2]) });
const frame = (b: ViewBlock | undefined) => {
  if (b?.type !== "hunk") throw new Error("expected a frame");
  return b;
};
const shown = (b: ViewBlock | undefined) => frame(b).rows.map((r) => r.newNo);

describe("partial gaps", () => {
  it("moves the lines next to each hunk into its frame and leaves a smaller gap", () => {
    const blocks = view({ partialGaps: new Map([[1, { top: 3, bottom: 2 }]]) });
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap", "hunk", "gap"]);
    const above = frame(blocks[1]);
    expect(above.rows.at(-1)).toMatchObject({ newNo: 11, oldNo: 10, text: "line 11" });
    expect(above.header).toMatchObject({ newStart: 3, newLines: 9 });
    const gap = blocks[2];
    expect(gap).toMatchObject({ type: "gap", index: 1, newStart: 12, oldStart: 11, count: 27 });
    const below = frame(blocks[3]);
    expect(below.rows[0]).toMatchObject({ newNo: 39, text: "line 39" });
    expect(below.header.newStart).toBe(39);
    expect(below.hunkIndexes).toEqual([1]);
  });

  it("opens the gap whole when top and bottom cover it", () => {
    const blocks = view({ partialGaps: new Map([[1, { top: 20, bottom: 12 }]]) });
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap"]);
    expect(frame(blocks[1]).hunkIndexes).toEqual([0, 1]);
  });

  it("opens only from the bottom for the first gap and only from the top for the last", () => {
    const blocks = view({
      partialGaps: new Map([
        [0, { top: 0, bottom: 1 }],
        [2, { top: 2, bottom: 0 }],
      ]),
    });
    expect(blocks[0]).toMatchObject({ type: "gap", index: 0, newStart: 1, count: 1 });
    expect(shown(blocks[1])[0]).toBe(2);
    expect(blocks.at(-1)).toMatchObject({ type: "gap", index: 2, newStart: 49, count: 12 });
    expect(shown(blocks.at(-2)).at(-1)).toBe(48);
  });

  it("cannot open without the file text", () => {
    const blocks = buildOutline(hunks, {
      headLineCount: 60,
      partialGaps: new Map([[1, { top: 3, bottom: 3 }]]),
    });
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "gap", "hunk", "gap"]);
  });
});

describe("applyFolds", () => {
  it("hides the rows under the opening line and leaves a mark with the counts", () => {
    const blocks = applyFolds(all(), hunks, [{ name: "run", open: 4, end: 20 }]);
    const f = frame(blocks[0]);
    expect(f.rows.map((r) => r.newNo ?? "-")).toEqual([
      1,
      2,
      3,
      4,
      ...range(21, 42),
      "-",
      ...range(43, 60),
    ]);
    expect(f.folds?.get(4)).toEqual({ name: "run", open: 4, lines: 16, changed: 3 });
    expect(f.split.map((r) => r.right?.newNo ?? r.left?.oldNo)).not.toContain(10);
  });

  it("hides deleted lines inside the fold and keeps those just above its opening line", () => {
    // The deleted `const z = 3` is drawn above new line 5.
    const inside = frame(applyFolds(all(), hunks, [{ name: "a", open: 4, end: 20 }])[0]);
    expect(inside.rows.some((r) => r.kind === "del")).toBe(true); // the one in hunk two
    expect(inside.rows.filter((r) => r.kind === "del").map((r) => r.text)).toEqual([
      "    return this.build(tokens);",
    ]);
    const above = frame(applyFolds(all(), hunks, [{ name: "a", open: 5, end: 20 }])[0]);
    expect(above.rows.filter((r) => r.kind === "del")).toHaveLength(2);
  });

  it("counts no changes for a new file", () => {
    const blocks = applyFolds(all(), hunks, [{ name: "a", open: 4, end: 20 }], { newFile: true });
    expect(frame(blocks[0]).folds?.get(4)?.changed).toBeNull();
  });

  it("never hides rows when its first line is not on screen", () => {
    const before = view();
    const blocks = applyFolds(before, hunks, [{ name: "a", open: 20, end: 45 }]);
    expect(blocks).toEqual(before);
    // The opening line of a fold is hidden by an outer fold too.
    const nested = applyFolds(all(), hunks, [
      { name: "outer", open: 4, end: 30 },
      { name: "inner", open: 10, end: 20 },
    ]);
    expect(frame(nested[0]).folds?.size).toBe(1);
    expect(frame(nested[0]).folds?.has(10)).toBe(false);
  });

  it("drops a gap inside a folded body and cuts the start off one that runs past it", () => {
    // Fold from line 8 to 45: the gap 9..40 goes, hunk two keeps only line 46.
    const blocks = applyFolds(view(), hunks, [{ name: "a", open: 8, end: 45 }]);
    expect(blocks.map((b) => b.type)).toEqual(["gap", "hunk", "hunk", "gap"]);
    const second = frame(blocks[2]);
    expect(second.rows.map((r) => r.newNo)).toEqual([46]);
    expect(second.header).toMatchObject({ newStart: 46, newLines: 1 });
    // Fold to line 52 across the last gap (47..60): the gap loses lines up to 52.
    const cut = applyFolds(view(), hunks, [{ name: "a", open: 46, end: 52 }]);
    expect(cut.at(-1)).toMatchObject({
      type: "gap",
      index: 2,
      newStart: 53,
      oldStart: 52,
      count: 8,
    });
  });

  it("keeps a source for each frame it cuts", () => {
    const base = all();
    const blocks = applyFolds(base, hunks, [{ name: "a", open: 4, end: 20 }]);
    expect(frame(blocks[0]).source).toBe(base[0]);
  });

  it("folds the same lines in the split view", () => {
    const f = frame(applyFolds(all(), hunks, [{ name: "a", open: 4, end: 20 }])[0]);
    const nums = f.split.map((r) => r.right?.newNo);
    expect(nums).not.toContain(10);
    expect(nums).toContain(4);
    expect(nums).toContain(21);
  });

  it("folds a whole new file's body", () => {
    const added = parsePatch(ADDED);
    const v = buildFileView(buildOutline(added)).blocks;
    const out = applyFolds(v, added, [{ name: "f", open: 1, end: 3 }], { newFile: true });
    expect(shown(out[0])).toEqual([1]);
    expect(frame(out[0]).folds?.get(1)).toMatchObject({ lines: 2, changed: null });
  });
});

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe("Expand to method", () => {
  const f1 = () => frame(view()[1]);
  const f2 = () => frame(view()[3]);

  it("finds the innermost method that holds every change", () => {
    const methods = [
      { name: "outer", start: 2, end: 60 },
      { name: "inner", start: 4, end: 9 },
    ];
    expect(methodOfChanges(f1(), methods)?.name).toBe("inner");
    expect(methodOfChanges(f1(), [methods[0] as (typeof methods)[0]])?.name).toBe("outer");
  });

  it("finds none when the changes leave the method or no method is there", () => {
    expect(methodOfChanges(f1(), [{ name: "m", start: 6, end: 9 }])).toBeNull();
    expect(methodOfChanges(f1(), [])).toBeNull();
    expect(methodOfChanges(f2(), [{ name: "m", start: 41, end: 50 }])?.name).toBe("m");
  });

  it("counts a deleted line as between the two lines it sits between", () => {
    // The deleted line in hunk two lies between 42 and 43: a method starting at 43 does not hold it.
    expect(methodOfChanges(f2(), [{ name: "m", start: 43, end: 50 }])).toBeNull();
  });

  it("opens the gap above from the bottom up and the gap below from the top down", () => {
    expect(expandPlan(view(), { name: "m", start: 30, end: 50 })).toEqual([
      { index: 1, top: 0, bottom: 11, all: false },
      { index: 2, top: 4, bottom: 0, all: false },
    ]);
  });

  it("opens a gap inside the method whole, and nothing when the method is on screen", () => {
    expect(expandPlan(view(), { name: "m", start: 8, end: 42 })).toEqual([
      { index: 1, top: 32, bottom: 0, all: true },
    ]);
    expect(expandPlan(view(), { name: "m", start: 41, end: 46 })).toEqual([]);
  });

  it("shows the whole method after the plan is applied, and then offers nothing", () => {
    const m = { name: "m", start: 30, end: 50 };
    const partial = new Map<number, { top: number; bottom: number }>();
    for (const g of expandPlan(view(), m)) partial.set(g.index, { top: g.top, bottom: g.bottom });
    const after = view({ partialGaps: partial });
    const lines = new Set(
      after.flatMap((b) => (b.type === "hunk" ? b.rows.map((r) => r.newNo) : [])),
    );
    for (let n = 30; n <= 50; n++) expect(lines.has(n), `line ${n}`).toBe(true);
    expect(lines.has(29)).toBe(false);
    expect(lines.has(51)).toBe(false);
    expect(expandPlan(after, m)).toEqual([]);
  });
});
