/** A whole file's view: outline blocks with their rows ready to draw. */

import type { GapBlock, HunkBlock, OutlineBlock } from "./outline";
import { type SplitRow, type ViewRow, viewRows } from "./rows";

/** A folded range as the view draws it: one row under the line where its body opens. */
export interface FoldMark {
  name: string;
  /** Lines hidden. */
  lines: number;
  /** Changed lines among them; null for a new file, where everything is new. */
  changed: number | null;
  /** The line where the body opens (the row above the fold row). */
  open: number;
}

export interface HunkView extends Omit<HunkBlock, "rows"> {
  rows: ViewRow[];
  split: SplitRow[];
  /** Fold rows, keyed by the head line they sit under. Set by `applyFolds`. */
  folds?: ReadonlyMap<number, FoldMark>;
  /** The frame this one was cut from by `applyFolds`. */
  source?: HunkView;
}

export type ViewBlock = HunkView | GapBlock;

export interface FileView {
  blocks: ViewBlock[];
  /** Hide whitespace is on, the file has changes, and every one merged away. */
  onlyWhitespace: boolean;
}

/**
 * Turn outline blocks into drawable blocks: pairs, word marks and split rows per frame
 * (runs of changes never cross a frame), whitespace merged when asked.
 */
export function buildFileView(
  blocks: readonly OutlineBlock[],
  opts: { hideWhitespace?: boolean } = {},
): FileView {
  let before = 0;
  let after = 0;
  const out: ViewBlock[] = blocks.map((b) => {
    if (b.type === "gap") return b;
    const v = viewRows(b.rows, opts);
    before += b.rows.filter((r) => r.kind !== "context").length;
    after += v.rows.filter((r) => r.kind !== "context").length;
    return { ...b, rows: v.rows, split: v.split };
  });
  return { blocks: out, onlyWhitespace: !!opts.hideWhitespace && before > 0 && after === 0 };
}

/** The unified items in order, for `changeBlockStarts`: a `header`, `gap` or row item per entry. */
export function unifiedItems(blocks: readonly ViewBlock[]): { kind: string; row?: ViewRow }[] {
  return blocks.flatMap((b) =>
    b.type === "gap"
      ? [{ kind: "gap" }]
      : [{ kind: "header" }, ...b.rows.map((row) => ({ kind: row.kind, row }))],
  );
}

/** The split items in order, for `changeBlockStarts`. */
export function splitItems(blocks: readonly ViewBlock[]): { kind: string; row?: SplitRow }[] {
  return blocks.flatMap((b) =>
    b.type === "gap"
      ? [{ kind: "gap" }]
      : [{ kind: "header" }, ...b.split.map((row) => ({ kind: row.kind, row }))],
  );
}
