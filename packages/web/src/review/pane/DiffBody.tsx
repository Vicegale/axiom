import type { CSSProperties, ReactNode } from "react";
import {
  type DiffMode,
  type LineToken,
  mergeTokens,
  type Range,
  type SplitRow,
  type ViewBlock,
  type ViewRow,
} from "../diff";

/** Tokens per line of a file; undefined while unknown or when the type has no grammar. */
export type FileTokens = LineToken[][] | null | undefined;

const BOLD = 2;
const ITALIC = 1;
const UNDERLINE = 4;

/** The tokens of one line, only when they spell exactly the line shown (a stale file never colours the wrong text). */
function tokensOf(src: FileTokens, no: number | undefined, text: string): LineToken[] | undefined {
  const line = src && no ? src[no - 1] : undefined;
  if (!line) return undefined;
  let spelled = "";
  for (const t of line) spelled += t.content;
  return spelled === text ? line : undefined;
}

function Code({
  text,
  tokens,
  marks,
  noNewline,
}: {
  text: string;
  tokens: LineToken[] | undefined;
  marks: readonly Range[] | undefined;
  noNewline?: boolean;
}) {
  const segs = mergeTokens(text, tokens, marks);
  return (
    <>
      {segs.map((s, i) => {
        const style: CSSProperties & Record<string, string> = {};
        if (s.light) style["--tl"] = s.light;
        if (s.dark) style["--td"] = s.dark;
        const fs = typeof s.fontStyle === "number" ? s.fontStyle : 0;
        if (fs & ITALIC) style.fontStyle = "italic";
        if (fs & BOLD) style.fontWeight = "600";
        if (fs & UNDERLINE) style.textDecoration = "underline";
        const cls = [s.light || s.dark ? "rv-t" : "", s.changed ? "rv-w" : ""]
          .filter(Boolean)
          .join(" ");
        const Tag = s.changed ? "mark" : "span";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reorder
          <Tag key={i} className={cls || undefined} style={style}>
            {s.text}
          </Tag>
        );
      })}
      {noNewline ? <span className="rv-nonl"> ⏎ no newline at end of file</span> : null}
    </>
  );
}

const sign = (r: ViewRow) => (r.kind === "add" ? "+" : r.kind === "del" ? "−" : " ");

export interface DiffBodyProps {
  blocks: readonly ViewBlock[];
  mode: DiffMode;
  wrap: boolean;
  head: FileTokens;
  base: FileTokens;
  /** Gap indices the reader opened and whose lines are still on the way. */
  pendingGaps: ReadonlySet<number>;
  onOpenGap: (index: number) => void;
  /** R8: the fold arrow in a head line-number cell. */
  gutter?: (row: ViewRow) => ReactNode;
}

/** Every hunk in its own frame (spec 10 Decision 8): a header row, the rows, a gap row between frames. */
export function DiffBody({
  blocks,
  mode,
  wrap,
  head,
  base,
  pendingGaps,
  onOpenGap,
  gutter,
}: DiffBodyProps) {
  let top = 0;
  for (const b of blocks) {
    top =
      b.type === "gap"
        ? Math.max(top, b.oldStart + b.count, b.newStart + b.count)
        : Math.max(
            top,
            b.header.oldStart + b.header.oldLines,
            b.header.newStart + b.header.newLines,
          );
  }
  const digits = Math.max(2, String(top).length);
  const tokensFor = (r: ViewRow) =>
    r.kind === "del" ? tokensOf(base, r.oldNo, r.text) : tokensOf(head, r.newNo, r.text);
  const unified = (r: ViewRow, i: number) => (
    <tr key={i} className={`rv-r rk-${r.kind}`}>
      <td className="rv-no">{r.oldNo}</td>
      <td className="rv-no rv-no-new">
        {gutter?.(r)}
        {r.newNo}
      </td>
      <td className="rv-sg" aria-hidden="true">
        {sign(r)}
      </td>
      <td className="rv-code">
        <Code text={r.text} tokens={tokensFor(r)} marks={r.marks} noNewline={r.noNewline} />
      </td>
    </tr>
  );
  const half = (r: ViewRow | undefined, side: "old" | "new") =>
    r ? (
      <>
        <td className={`rv-no rk-${r.kind}`}>{side === "old" ? r.oldNo : r.newNo}</td>
        <td className={`rv-code rk-${r.kind}`}>
          <Code text={r.text} tokens={tokensFor(r)} marks={r.marks} noNewline={r.noNewline} />
        </td>
      </>
    ) : (
      <>
        <td className="rv-no rv-empty" />
        <td className="rv-code rv-empty" />
      </>
    );
  const split = (r: SplitRow, i: number) => (
    <tr key={i} className="rv-r">
      {half(r.left, "old")}
      {half(r.right, "new")}
    </tr>
  );

  return (
    <div
      className="rv-blocks"
      data-mode={mode}
      data-wrap={wrap || mode === "split" ? "" : undefined}
      style={{ "--nw": `${digits}ch` } as CSSProperties}
    >
      {blocks.map((b) => {
        if (b.type === "gap") {
          const pending = pendingGaps.has(b.index);
          return (
            <div key={`g${b.index}`} className="rv-gaprow">
              <button
                type="button"
                className="rv-gapbtn"
                disabled={pending}
                aria-busy={pending || undefined}
                onClick={() => onOpenGap(b.index)}
              >
                {pending
                  ? "Loading the file…"
                  : `⋯ Show ${b.count} unchanged ${b.count === 1 ? "line" : "lines"}`}
              </button>
            </div>
          );
        }
        const h = b.header;
        return (
          <section
            key={`h${b.hunkIndexes[0] ?? `o${h.newStart}`}:${h.newStart}`}
            className="rv-frame"
            aria-label={`Lines ${h.newStart} to ${h.newStart + Math.max(0, h.newLines - 1)}`}
          >
            <div className="rv-hh">
              <span className="rv-hr">{`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`}</span>
              {h.section ? (
                <>
                  {" "}
                  <span className="rv-hs">{h.section}</span>
                </>
              ) : null}
            </div>
            <table className="rv-table">
              <tbody>{mode === "split" ? b.split.map(split) : b.rows.map(unified)}</tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
