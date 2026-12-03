/** Word-level marks inside a paired line. */

/** Half-open character range `[start, end)` in a line's text (UTF-16 offsets). */
export type Range = readonly [start: number, end: number];

export interface WordMarks {
  old: Range[];
  new: Range[];
}

/** Lines longer than this get no word marks (Baton: lines over 8,000 chars stay plain). */
export const MAX_WORD_LINE = 8000;
/** Largest token product (old tokens x new tokens) the LCS table may reach after trimming. */
export const MAX_TOKEN_PRODUCT = 250_000;

const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

interface Token {
  text: string;
  start: number;
}

function tokenise(line: string): Token[] {
  const out: Token[] = [];
  for (const m of line.matchAll(TOKEN)) out.push({ text: m[0], start: m.index });
  return out;
}

function pushRange(ranges: Range[], start: number, end: number): void {
  const last = ranges[ranges.length - 1];
  if (last && last[1] === start) ranges[ranges.length - 1] = [last[0], end];
  else ranges.push([start, end]);
}

/**
 * Tokenised LCS diff of two lines. Tokens are runs of word characters, runs of whitespace
 * and single punctuation characters. Returns the changed character ranges on each side,
 * adjacent changed tokens merged. Identical lines give no ranges; lines too long, or too
 * costly to compare, give none either (the caller shows the plain line pair).
 */
export function changedWords(oldLine: string, newLine: string): WordMarks {
  const none: WordMarks = { old: [], new: [] };
  if (oldLine === newLine) return none;
  if (oldLine.length > MAX_WORD_LINE || newLine.length > MAX_WORD_LINE) return none;
  const a = tokenise(oldLine);
  const b = tokenise(newLine);
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo]?.text === b[lo]?.text) lo++;
  let hiA = a.length;
  let hiB = b.length;
  while (hiA > lo && hiB > lo && a[hiA - 1]?.text === b[hiB - 1]?.text) {
    hiA--;
    hiB--;
  }
  const n = hiA - lo;
  const m = hiB - lo;
  if ((n + 1) * (m + 1) > MAX_TOKEN_PRODUCT) return none;

  // lcs[i][j]: LCS length of a[lo+i..hiA) and b[lo+j..hiB).
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] =
        a[lo + i]?.text === b[lo + j]?.text
          ? (lcs[(i + 1) * w + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * w + j] ?? 0, lcs[i * w + j + 1] ?? 0);
    }
  }
  const out: WordMarks = { old: [], new: [] };
  const mark = (side: Range[], t: Token | undefined) => {
    if (t) pushRange(side, t.start, t.start + t.text.length);
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[lo + i]?.text === b[lo + j]?.text) {
      i++;
      j++;
    } else if (j >= m || (i < n && (lcs[(i + 1) * w + j] ?? 0) >= (lcs[i * w + j + 1] ?? 0))) {
      mark(out.old, a[lo + i]);
      i++;
    } else {
      mark(out.new, b[lo + j]);
      j++;
    }
  }
  return out;
}
