/** The hunk outline of one file: hunk frames and the gaps between them (spec 10 Decision 8). */

import type { DiffRow, Hunk } from "./patch";

/** The unchanged lines between two hunks (gap `index` sits before hunk `index`; the last sits after the last hunk). */
export interface GapBlock {
  type: "gap";
  /** 0 = before the first hunk; n = after the last of n hunks. */
  index: number;
  /** First base-side line of the gap. */
  oldStart: number;
  /** First head-side line of the gap. */
  newStart: number;
  /** Number of unchanged lines hidden. */
  count: number;
}

/** A framed run of rows with its header. After a gap is opened, the hunks around it are one frame. */
export interface HunkBlock {
  type: "hunk";
  /** Ranges and section text. For a merged frame: the extent of all it joins, the first hunk's section. */
  header: {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    section: string;
  };
  /** Indices (into the parsed hunks) of the hunks in this frame. */
  hunkIndexes: number[];
  rows: DiffRow[];
}

export type OutlineBlock = HunkBlock | GapBlock;

export interface OutlineOptions {
  /** The head file's lines (see `splitLines`). Needed to open gaps; also gives the after-last gap its size. */
  headLines?: readonly string[];
  /** Head line count when the lines themselves are not loaded: shows the after-last gap, which cannot open. */
  headLineCount?: number;
  /** Indices of gaps the reader opened. Ignored for gaps that cannot open (no `headLines`). */
  expandedGaps?: ReadonlySet<number>;
  /**
   * Gaps opened in part (Expand to method): `top` lines from the gap's start join the hunk above,
   * `bottom` lines from its end join the hunk below, and the rest stays a gap. Counts are of the
   * gap as first laid out. A gap in `expandedGaps` is open whatever is here.
   */
  partialGaps?: ReadonlyMap<number, { top: number; bottom: number }>;
}

/** First line of the hunk on each side (a zero-length range is anchored on the line before it). */
const firstOld = (h: Hunk) => (h.oldLines === 0 ? h.oldStart + 1 : h.oldStart);
const firstNew = (h: Hunk) => (h.newLines === 0 ? h.newStart + 1 : h.newStart);

/**
 * Lay a file out as an ordered list of blocks: gap, hunk, gap, hunk, ..., gap. Empty gaps are
 * left out. The gap before the first hunk is there only when that hunk does not start at line 1.
 * The gap after the last hunk is there only when the head line count is known. Base-side
 * numbers for gap lines come from the hunks' offsets. Expanding a gap turns it into context
 * rows and joins the hunks on either side into one `HunkBlock`; opening it in part moves the
 * lines next to each hunk into that hunk's frame and leaves a smaller gap between them.
 */
export function buildOutline(hunks: readonly Hunk[], opts: OutlineOptions = {}): OutlineBlock[] {
  const total = opts.headLines?.length ?? opts.headLineCount;
  const lines = opts.headLines;
  const blocks: OutlineBlock[] = [];
  let prevOldEnd = 1; // first base line after the previous hunk
  let prevNewEnd = 1;

  const joined = new Set<HunkBlock>();
  const contextRows = (oldStart: number, newStart: number, from: number, n: number): DiffRow[] => {
    const rows: DiffRow[] = [];
    for (let k = from; k < from + n; k++) {
      const text = lines?.[newStart - 1 + k];
      if (text === undefined) break;
      rows.push({ kind: "context", oldNo: oldStart + k, newNo: newStart + k, text });
    }
    return rows;
  };

  /**
   * Adds what the gap shows. `joinsNext` is true when the whole gap opened: the frame before it
   * then goes on into the next hunk. `carry` are rows that start the next hunk's frame.
   */
  const placeGap = (
    index: number,
    oldStart: number,
    newStart: number,
    count: number,
  ): { joinsNext: boolean; carry: DiffRow[] } => {
    if (count <= 0) return { joinsNext: false, carry: [] };
    let top = 0;
    let bottom = 0;
    if (lines) {
      if (opts.expandedGaps?.has(index)) {
        top = count;
      } else {
        const p = opts.partialGaps?.get(index);
        if (p) {
          top = Math.min(count, Math.max(0, p.top));
          bottom = Math.min(count - top, Math.max(0, p.bottom));
        }
      }
      if (top + bottom >= count) {
        top = count;
        bottom = 0;
      }
    }
    if (top > 0) {
      const rows = contextRows(oldStart, newStart, 0, top);
      const last = blocks[blocks.length - 1];
      if (last?.type === "hunk") {
        last.rows.push(...rows);
        joined.add(last);
      } else {
        const frame: HunkBlock = {
          type: "hunk",
          header: { oldStart, oldLines: rows.length, newStart, newLines: rows.length, section: "" },
          hunkIndexes: [],
          rows,
        };
        blocks.push(frame);
        joined.add(frame);
      }
    }
    const rest = count - top - bottom;
    if (rest > 0) {
      blocks.push({
        type: "gap",
        index,
        oldStart: oldStart + top,
        newStart: newStart + top,
        count: rest,
      });
    }
    return {
      joinsNext: rest === 0,
      carry: bottom > 0 ? contextRows(oldStart, newStart, count - bottom, bottom) : [],
    };
  };

  hunks.forEach((h, i) => {
    const { joinsNext, carry } = placeGap(i, prevOldEnd, prevNewEnd, firstNew(h) - prevNewEnd);
    const last = blocks[blocks.length - 1];
    if (joinsNext && last?.type === "hunk") {
      // Joined by an opened gap: extend the frame instead of starting another.
      last.hunkIndexes.push(i);
      last.rows.push(...h.rows);
    } else {
      const frame: HunkBlock = {
        type: "hunk",
        header: {
          oldStart: h.oldStart,
          oldLines: h.oldLines,
          newStart: h.newStart,
          newLines: h.newLines,
          section: h.section,
        },
        hunkIndexes: [i],
        rows: [...carry, ...h.rows],
      };
      blocks.push(frame);
      if (carry.length > 0) joined.add(frame);
    }
    prevOldEnd = firstOld(h) + h.oldLines;
    prevNewEnd = firstNew(h) + h.newLines;
  });
  if (hunks.length > 0 && total !== undefined) {
    placeGap(hunks.length, prevOldEnd, prevNewEnd, total - prevNewEnd + 1);
  }
  for (const b of joined) refreshHeader(b);
  return blocks;
}

/** A frame that joined hunks or took in an opened gap reports the extent of its rows. */
function refreshHeader(b: HunkBlock): void {
  const oldNo = b.rows.find((r) => r.oldNo !== undefined)?.oldNo;
  const newNo = b.rows.find((r) => r.newNo !== undefined)?.newNo;
  b.header.oldStart = oldNo ?? b.header.oldStart;
  b.header.newStart = newNo ?? b.header.newStart;
  b.header.oldLines = b.rows.filter((r) => r.kind !== "add").length;
  b.header.newLines = b.rows.filter((r) => r.kind !== "del").length;
}
