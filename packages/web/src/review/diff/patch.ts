/** Unified patch parsing (the per-file `patch` GitHub and GitLab return). */

export type RowKind = "context" | "add" | "del";

export interface DiffRow {
  kind: RowKind;
  /** Line number in the base file (context and del rows). */
  oldNo?: number;
  /** Line number in the head file (context and add rows). */
  newNo?: number;
  /** The line without its line ending (a trailing CR is dropped). */
  text: string;
  /** The patch marked this line `\ No newline at end of file`. */
  noNewline?: boolean;
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** The text after the closing `@@` (the enclosing function or class), "" when none. */
  section: string;
  rows: DiffRow[];
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Split file text into lines: LF or CRLF, no empty last element for a final newline. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/**
 * Parse a unified patch into hunks. Lines before the first `@@` (such as `diff --git`,
 * `---`, `+++`) are ignored. A missing count in a header means 1. An empty or hunk-less
 * patch (a pure rename, a mode change) gives no hunks.
 */
export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let hunk: Hunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  const lines = patch.split("\n");
  if (lines[lines.length - 1] === "") lines.pop(); // the patch's final newline
  for (const rawLine of lines) {
    const raw = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const header = HEADER.exec(raw);
    if (header) {
      const oldStart = Number(header[1]);
      const newStart = Number(header[3]);
      hunk = {
        oldStart,
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart,
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        section: (header[5] ?? "").trimEnd(),
        rows: [],
      };
      hunks.push(hunk);
      oldNo = hunk.oldLines === 0 ? oldStart + 1 : oldStart;
      newNo = hunk.newLines === 0 ? newStart + 1 : newStart;
      continue;
    }
    if (!hunk) continue;
    const text = raw;
    const sign = text[0];
    if (sign === "\\") {
      const last = hunk.rows[hunk.rows.length - 1];
      if (last) last.noNewline = true;
    } else if (sign === "+") {
      hunk.rows.push({ kind: "add", newNo: newNo++, text: text.slice(1) });
    } else if (sign === "-") {
      hunk.rows.push({ kind: "del", oldNo: oldNo++, text: text.slice(1) });
    } else if (sign === " " || text === "") {
      // A bare empty line is a context line whose leading space was trimmed.
      hunk.rows.push({ kind: "context", oldNo: oldNo++, newNo: newNo++, text: text.slice(1) });
    }
  }
  return hunks;
}
