/** Pairing, whitespace hiding, split rows and change blocks over a run of rows. */

import type { DiffRow } from "./patch";
import { changedWords, type Range } from "./words";

/** A row ready to draw: the patch row plus its pair and word marks. */
export interface ViewRow extends DiffRow {
  /** Index (in the same row list) of the row this one is paired with, when paired. */
  pair?: number;
  /** Changed character ranges in `text`, only on paired rows. */
  marks?: Range[];
}

/** One line of split view. `left` is the base side, `right` the head side; a one-sided change has the other empty. */
export interface SplitRow {
  kind: "context" | "change";
  left?: ViewRow;
  right?: ViewRow;
}

const isChange = (r: { kind: string }) => r.kind === "add" || r.kind === "del";
const stripWs = (s: string) => s.replace(/\s+/g, "");

/**
 * Within each run of consecutive changes, pair the k-th deletion with the k-th addition.
 * Returns, per row index, the partner's index (or undefined). Leftovers have no partner.
 */
export function pairChanges(rows: readonly DiffRow[]): (number | undefined)[] {
  const partner: (number | undefined)[] = new Array(rows.length).fill(undefined);
  let i = 0;
  while (i < rows.length) {
    if (!isChange(rows[i] as DiffRow)) {
      i++;
      continue;
    }
    const dels: number[] = [];
    const adds: number[] = [];
    for (; i < rows.length && isChange(rows[i] as DiffRow); i++) {
      (rows[i]?.kind === "del" ? dels : adds).push(i);
    }
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      partner[dels[k] as number] = adds[k] as number;
      partner[adds[k] as number] = dels[k] as number;
    }
  }
  return partner;
}

/**
 * `git diff -w` in the browser. In each run of changes, a deletion and the addition paired
 * with it that differ only in whitespace become one context row with the new text. Lines
 * pair in order, so a moved line stays a change. Returns the new rows and how many pairs merged.
 */
export function hideWhitespace(rows: readonly DiffRow[]): { rows: DiffRow[]; merged: number } {
  const out: DiffRow[] = [];
  let merged = 0;
  let i = 0;
  while (i < rows.length) {
    const row = rows[i] as DiffRow;
    if (!isChange(row)) {
      out.push(row);
      i++;
      continue;
    }
    const dels: DiffRow[] = [];
    const adds: DiffRow[] = [];
    for (; i < rows.length && isChange(rows[i] as DiffRow); i++) {
      const r = rows[i] as DiffRow;
      (r.kind === "del" ? dels : adds).push(r);
    }
    let pendDel: DiffRow[] = [];
    let pendAdd: DiffRow[] = [];
    const flush = () => {
      out.push(...pendDel, ...pendAdd);
      pendDel = [];
      pendAdd = [];
    };
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      const d = dels[k];
      const a = adds[k];
      if (d && a && stripWs(d.text) === stripWs(a.text)) {
        flush();
        merged++;
        const ctx: DiffRow = { kind: "context", oldNo: d.oldNo, newNo: a.newNo, text: a.text };
        if (a.noNewline) ctx.noNewline = true;
        out.push(ctx);
      } else {
        if (d) pendDel.push(d);
        if (a) pendAdd.push(a);
      }
    }
    flush();
  }
  return { rows: out, merged };
}

/** Rows of one hunk frame, ready to draw: optional whitespace merge, pairs and word marks. */
export function viewRows(rows: readonly DiffRow[], opts: { hideWhitespace?: boolean } = {}) {
  const base = opts.hideWhitespace ? hideWhitespace(rows) : { rows: [...rows], merged: 0 };
  const partner = pairChanges(base.rows);
  const view: ViewRow[] = base.rows.map((r, i) => {
    const v: ViewRow = { ...r };
    const p = partner[i];
    if (p !== undefined) v.pair = p;
    return v;
  });
  partner.forEach((p, i) => {
    const r = view[i];
    const other = view[p ?? -1];
    if (r?.kind !== "del" || !other) return;
    const w = changedWords(r.text, other.text);
    r.marks = w.old;
    other.marks = w.new;
  });
  return { rows: view, split: toSplit(view), merged: base.merged };
}

/** Split view of already paired rows: the same pairs as unified, a one-sided row where there is no partner. */
export function toSplit(rows: readonly ViewRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i] as ViewRow;
    if (!isChange(row)) {
      out.push({ kind: "context", left: row, right: row });
      i++;
      continue;
    }
    const dels: ViewRow[] = [];
    const adds: ViewRow[] = [];
    for (; i < rows.length && isChange(rows[i] as DiffRow); i++) {
      const r = rows[i] as ViewRow;
      (r.kind === "del" ? dels : adds).push(r);
    }
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      const line: SplitRow = { kind: "change" };
      const d = dels[k];
      const a = adds[k];
      if (d) line.left = d;
      if (a) line.right = a;
      out.push(line);
    }
  }
  return out;
}

/**
 * Indices of the rows that start a block of changes: a change whose previous item is not a
 * change. Pass the visible items in order; put anything that separates two frames (a hunk
 * header, a gap row, a folded row) in the list as an item of another kind so two blocks on
 * either side of it stay two. Works on unified rows (`add`/`del`) and split rows (`change`).
 */
export function changeBlockStarts(items: readonly { kind: string }[]): number[] {
  const starts: number[] = [];
  const change = (x: { kind: string } | undefined) =>
    x !== undefined && (x.kind === "add" || x.kind === "del" || x.kind === "change");
  items.forEach((item, i) => {
    if (change(item) && !change(items[i - 1])) starts.push(i);
  });
  return starts;
}
