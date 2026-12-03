import type { AskSide } from "./types";

/** Baton 9.2: at most this many lines per question. */
export const MAX_LINES = 400;

/** The selected lines of one file: one side, an anchor (the first click) and the range. */
export interface Selection {
  side: AskSide;
  anchor: number;
  start: number;
  end: number;
}

/**
 * Baton 9.1: a click selects that line; shift-click another line on the same side extends the
 * range from the first click; clicking a lone selected line again clears it. A click on the other
 * side starts over. A range over 400 lines is refused (the selection stays as it was).
 */
export function pick(
  sel: Selection | null,
  side: AskSide,
  no: number,
  shift: boolean,
): Selection | null {
  if (shift && sel && sel.side === side) {
    const start = Math.min(sel.anchor, no);
    const end = Math.max(sel.anchor, no);
    if (end - start + 1 > MAX_LINES) return sel;
    return { side, anchor: sel.anchor, start, end };
  }
  if (sel && sel.side === side && sel.start === no && sel.end === no) return null;
  return { side, anchor: no, start: no, end: no };
}

export const isSelected = (sel: Selection | null, side: AskSide, no: number | undefined) =>
  sel !== null && no !== undefined && sel.side === side && no >= sel.start && no <= sel.end;

const dash = "–";

/** "line 12" or "lines 12–18". */
export function lineText(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}${dash}${end}`;
}
