/** Changed-line counts. */

import type { DiffRow, Hunk } from "./patch";

/** Over this many changed lines a file starts collapsed behind "Load diff". */
export const LOAD_DIFF_THRESHOLD = 400;

/** Added plus deleted lines in the patch. Whitespace hiding does not change it. */
export function countChangedLines(hunks: readonly { rows: readonly DiffRow[] }[]): number {
  let n = 0;
  for (const h of hunks) for (const r of h.rows) if (r.kind !== "context") n++;
  return n;
}

/** True when the file's diff should wait for a click (strictly over 400 changed lines). */
export function needsLoadDiff(changedLines: number): boolean {
  return changedLines > LOAD_DIFF_THRESHOLD;
}

/**
 * How many changed lines sit inside the line range `[from, to]` (inclusive) of one side's
 * file, for a folded range's "N changed lines inside". On the `new` side an added line counts
 * when its number is in range and a deleted line counts when it sits before a line in range
 * (it is drawn just above that line); on the `old` side the same the other way round.
 */
export function changedLinesInRange(
  hunks: readonly Hunk[],
  side: "old" | "new",
  from: number,
  to: number,
): number {
  let n = 0;
  for (const h of hunks) {
    let next =
      side === "old"
        ? h.oldLines === 0
          ? h.oldStart + 1
          : h.oldStart
        : h.newLines === 0
          ? h.newStart + 1
          : h.newStart;
    for (const r of h.rows) {
      const own = side === "old" ? r.oldNo : r.newNo;
      if (own !== undefined) {
        if (r.kind !== "context" && own >= from && own <= to) n++;
        next = own + 1;
      } else if (next >= from && next <= to) {
        // A change from the other side, drawn above line `next` of this side.
        n++;
      }
    }
  }
  return n;
}
