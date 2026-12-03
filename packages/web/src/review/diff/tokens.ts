/** Merge highlighter tokens with changed-word ranges. */

import type { Range } from "./words";

/** A highlighter token already cut to one line (Shiki-like, both themes). */
export interface LineToken {
  content: string;
  light?: string;
  dark?: string;
  fontStyle?: number | string;
}

export interface Segment {
  text: string;
  light?: string;
  dark?: string;
  fontStyle?: number | string;
  /** Inside a changed word. */
  changed: boolean;
}

/**
 * Cut a line into segments at every token edge and every edge of a changed range, by
 * character position. With no tokens the line is plain text (colours undefined). Tokens that
 * fall short of `text` leave the rest plain; tokens past its end are cut. Ranges may be
 * unsorted or overlap. An empty line gives no segments.
 */
export function mergeTokens(
  text: string,
  tokens: readonly LineToken[] | undefined,
  ranges: readonly Range[] = [],
): Segment[] {
  if (text === "") return [];
  const toks: LineToken[] = tokens && tokens.length > 0 ? [...tokens] : [{ content: text }];
  const covered = toks.reduce((n, t) => n + t.content.length, 0);
  if (covered < text.length) toks.push({ content: text.slice(covered) });

  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Segment[] = [];
  let pos = 0;
  for (const tok of toks) {
    const end = Math.min(pos + tok.content.length, text.length);
    let at = pos;
    while (at < end) {
      let inRange = false;
      let next = end;
      for (const [rs, re] of sorted) {
        if (re <= at) continue;
        if (rs <= at) {
          inRange = true;
          next = Math.min(next, re);
          break;
        }
        next = Math.min(next, rs);
        break;
      }
      const seg: Segment = { text: text.slice(at, next), changed: inRange };
      if (tok.light !== undefined) seg.light = tok.light;
      if (tok.dark !== undefined) seg.dark = tok.dark;
      if (tok.fontStyle !== undefined) seg.fontStyle = tok.fontStyle;
      out.push(seg);
      at = next;
    }
    pos = end;
    if (pos >= text.length) break;
  }
  return out;
}
