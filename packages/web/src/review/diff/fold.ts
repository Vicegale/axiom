/** Folding and Expand to method on the drawn view (spec 10, Folding; Baton 8.4). Pure: line numbers in, blocks out. */

import { changedLinesInRange } from "./counts";
import type { GapBlock } from "./outline";
import type { Hunk } from "./patch";
import type { ViewRow } from "./rows";
import type { FoldMark, HunkView, ViewBlock } from "./view";

/** A body that can fold: the line where it opens stays, `open + 1 .. end` is hidden. Head-side line numbers. */
export interface FoldSpan {
  name: string;
  open: number;
  end: number;
}

/** A method or function with its signature: lines `start .. end`. */
export interface MethodSpan {
  name: string;
  start: number;
  end: number;
}

const inZone = (zones: readonly FoldSpan[], n: number) =>
  zones.some((z) => n > z.open && n <= z.end);

/**
 * Which items sit inside a folded body. An item with a head line number is hidden when that line
 * is. An item with none (a deleted line, or a split row with only a left cell) is drawn above the
 * next head line and hides with it; at the end of a frame it hides with the line after the last.
 */
function hiddenFlags(
  newNos: readonly (number | undefined)[],
  zones: readonly FoldSpan[],
): boolean[] {
  const next: (number | undefined)[] = new Array(newNos.length);
  let n: number | undefined;
  for (let i = newNos.length - 1; i >= 0; i--) {
    n = newNos[i] ?? n;
    next[i] = n;
  }
  const out: boolean[] = [];
  let prev: number | undefined;
  for (let i = 0; i < newNos.length; i++) {
    const own = newNos[i];
    if (own !== undefined) {
      out.push(inZone(zones, own));
      prev = own;
    } else {
      const at = next[i] ?? (prev !== undefined ? prev + 1 : undefined);
      out.push(at !== undefined && inZone(zones, at));
    }
  }
  return out;
}

/** The frame's header after its leading rows went (its first lines are what the header names). */
function retitle(b: HunkView, rows: ViewRow[]): HunkView["header"] {
  const oldNo = rows.find((r) => r.oldNo !== undefined)?.oldNo;
  const newNo = rows.find((r) => r.newNo !== undefined)?.newNo;
  return {
    ...b.header,
    oldStart: oldNo ?? b.header.oldStart,
    newStart: newNo ?? b.header.newStart,
    oldLines: rows.filter((r) => r.kind !== "add").length,
    newLines: rows.filter((r) => r.kind !== "del").length,
  };
}

/**
 * Hide the bodies of the folded spans. A span whose opening line is not drawn, or is itself
 * inside another folded body, hides nothing. Each frame that draws an opening line gets a fold
 * mark under it; frames left empty go, and a gap that starts inside a folded body loses those lines.
 */
export function applyFolds(
  blocks: readonly ViewBlock[],
  hunks: readonly Hunk[],
  folded: readonly FoldSpan[],
  opts: { newFile?: boolean } = {},
): ViewBlock[] {
  if (folded.length === 0) return [...blocks];
  const shown = new Set<number>();
  for (const b of blocks) {
    if (b.type === "hunk") for (const r of b.rows) if (r.newNo !== undefined) shown.add(r.newNo);
  }
  const zones: FoldSpan[] = [];
  for (const s of [...folded].sort((a, b) => a.open - b.open || b.end - a.end)) {
    if (!shown.has(s.open) || s.end <= s.open) continue;
    if (zones.some((z) => z.open === s.open || inZone([z], s.open))) continue;
    zones.push(s);
  }
  if (zones.length === 0) return [...blocks];

  const out: ViewBlock[] = [];
  for (const b of blocks) {
    if (b.type === "gap") {
      let gap: GapBlock | null = b;
      for (const z of zones) {
        if (!gap || gap.newStart <= z.open || gap.newStart > z.end) continue;
        const cut: number = z.end + 1 - gap.newStart;
        gap =
          cut >= gap.count
            ? null
            : {
                ...gap,
                newStart: gap.newStart + cut,
                oldStart: gap.oldStart + cut,
                count: gap.count - cut,
              };
      }
      if (gap) out.push(gap);
      continue;
    }
    const hide = hiddenFlags(
      b.rows.map((r) => r.newNo),
      zones,
    );
    const hideSplit = hiddenFlags(
      b.split.map((r) => r.right?.newNo),
      zones,
    );
    if (!hide.some(Boolean) && !hideSplit.some(Boolean)) {
      out.push(markOpens(b, b.rows, zones, hunks, opts));
      continue;
    }
    const rows = b.rows.filter((_, i) => !hide[i]);
    const split = b.split.filter((_, i) => !hideSplit[i]);
    if (rows.length === 0) continue;
    const header = hide[0] ? retitle(b, rows) : b.header;
    out.push(markOpens({ ...b, header, rows, split }, rows, zones, hunks, opts, b));
  }
  return out;
}

/** Attach the fold marks of the zones whose opening line this frame draws. */
function markOpens(
  b: HunkView,
  rows: readonly ViewRow[],
  zones: readonly FoldSpan[],
  hunks: readonly Hunk[],
  opts: { newFile?: boolean },
  source: HunkView = b,
): HunkView {
  const folds = new Map<number, FoldMark>();
  for (const z of zones) {
    if (!rows.some((r) => r.newNo === z.open)) continue;
    const changed = opts.newFile ? null : changedLinesInRange(hunks, "new", z.open + 1, z.end);
    folds.set(z.open, { name: z.name, lines: z.end - z.open, changed, open: z.open });
  }
  return folds.size > 0 || source !== b ? { ...b, folds, source } : b;
}

/** Where a frame's changes sit in the head file: each as the lines it lies between, `lo` and `hi`. */
function changeSpans(rows: readonly ViewRow[]): Array<{ lo: number; hi: number }> {
  const spans: Array<{ lo: number; hi: number }> = [];
  rows.forEach((r, i) => {
    if (r.kind === "context") return;
    if (r.kind === "add" && r.newNo !== undefined) {
      spans.push({ lo: r.newNo, hi: r.newNo });
      return;
    }
    // A deleted line lies between head lines: the one drawn below it and the one above.
    let next: number | undefined;
    for (let k = i + 1; k < rows.length && next === undefined; k++) next = rows[k]?.newNo;
    let prev: number | undefined;
    for (let k = i - 1; k >= 0 && prev === undefined; k--) prev = rows[k]?.newNo;
    if (next !== undefined) spans.push({ lo: next - 1, hi: next });
    else if (prev !== undefined) spans.push({ lo: prev, hi: prev + 1 });
  });
  return spans;
}

/**
 * The innermost method that holds every change of a frame, signature and annotations included;
 * null when the frame has no changes or they are not all inside one method.
 */
export function methodOfChanges(
  frame: Pick<HunkView, "rows">,
  methods: readonly MethodSpan[],
): MethodSpan | null {
  const spans = changeSpans(frame.rows);
  if (spans.length === 0) return null;
  const lo = Math.min(...spans.map((s) => s.lo));
  const hi = Math.max(...spans.map((s) => s.hi));
  let best: MethodSpan | null = null;
  for (const m of methods) {
    if (m.start > lo || m.end < hi) continue;
    if (!best || m.end - m.start < best.end - best.start) best = m;
  }
  return best;
}

/** What to open in one gap, counted from the gap as it is drawn now. */
export interface GapOpening {
  index: number;
  /** Lines from the start of the gap (they join the frame above). */
  top: number;
  /** Lines from the end of the gap (they join the frame below). */
  bottom: number;
  /** The whole gap is inside the method. */
  all: boolean;
}

/**
 * Gaps to open so lines `start .. end` are all drawn, no more than needed: the gap that starts
 * above the method opens from its bottom up, the gap that ends below it opens from its top down,
 * and a gap inside it opens whole. Empty when the method is already fully there.
 */
export function expandPlan(blocks: readonly ViewBlock[], method: MethodSpan): GapOpening[] {
  const out: GapOpening[] = [];
  for (const b of blocks) {
    if (b.type !== "gap") continue;
    const from = b.newStart;
    const to = b.newStart + b.count - 1;
    if (to < method.start || from > method.end) continue;
    if (from >= method.start && to <= method.end) {
      out.push({ index: b.index, top: b.count, bottom: 0, all: true });
    } else if (from < method.start && to <= method.end) {
      out.push({ index: b.index, top: 0, bottom: to - method.start + 1, all: false });
    } else if (from >= method.start && to > method.end) {
      out.push({ index: b.index, top: method.end - from + 1, bottom: 0, all: false });
    }
  }
  return out;
}
