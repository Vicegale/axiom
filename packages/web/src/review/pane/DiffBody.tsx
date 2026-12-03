import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import { isSelected, type Selection } from "../ask/selection";
import type { AskSide } from "../ask/types";
import type { AskLayer } from "../ask/useAskLayer";
import {
  type DiffMode,
  type FoldMark,
  type HunkView,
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

/**
 * The chat-bubble button at a line's right edge (R7). Hidden until the row is hovered or focused.
 * Every button is out of the tab order; DiffBody keeps exactly one of them tabbable and moves
 * between them with the arrow keys (a roving tabindex), so the diff is one tab stop, not one per line.
 */
function AskButton({ ask, side, no }: { ask: AskLayer; side: AskSide; no: number | undefined }) {
  if (no === undefined) return null;
  return (
    <button
      type="button"
      className="rv-askbtn"
      data-key={`${side}:${no}`}
      tabIndex={-1}
      aria-label={`Ask about line ${no}${side === "old" ? " (before the change)" : ""}`}
      aria-pressed={isSelected(ask.selection, side, no)}
      onClick={(e) => ask.onPick(side, no, e.shiftKey)}
    >
      <svg
        viewBox="0 0 16 16"
        width="12"
        height="12"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      >
        <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
      </svg>
    </button>
  );
}

const ASK = ".rv-askbtn";

/** Make `key`'s button (else the first) the one tab stop among the ask buttons under `root`. */
function rove(root: HTMLElement | null, key: string | null): HTMLButtonElement[] {
  const buttons = root ? [...root.querySelectorAll<HTMLButtonElement>(ASK)] : [];
  const stop = buttons.find((b) => b.dataset.key === key) ?? buttons[0];
  for (const b of buttons) b.tabIndex = b === stop ? 0 : -1;
  return buttons;
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The row a folded range leaves behind: click it to unfold. */
function FoldRow({ mark, onUnfold }: { mark: FoldMark; onUnfold: (open: number) => void }) {
  return (
    <tr className="rv-foldrow">
      <td colSpan={4}>
        <button type="button" className="rv-foldbtn" onClick={() => onUnfold(mark.open)}>
          {`⋯ ${plural(mark.lines, "line", "lines")} folded · ${mark.name}`}
          {mark.changed ? ` · ${plural(mark.changed, "changed line", "changed lines")} inside` : ""}
        </button>
      </td>
    </tr>
  );
}

/** Where each thread and the draft box hang: under the first row that shows their last line. */
function placeAsk(blocks: readonly ViewBlock[], mode: DiffMode, ask: AskLayer | undefined) {
  const under = new Map<object, ReactNode[]>();
  const above: ReactNode[] = [];
  if (!ask) return { under, above };
  const items: Array<{ key: string; side: AskSide; end: number; node: ReactNode }> =
    ask.threads.map((t) => ({ key: t.id, side: t.side, end: t.end, node: t.node }));
  if (ask.selection && ask.draft) {
    items.push({ key: "draft", side: ask.selection.side, end: ask.selection.end, node: ask.draft });
  }
  for (const it of items) {
    let row: object | undefined;
    outer: for (const b of blocks) {
      if (b.type === "gap") continue;
      if (mode === "split") {
        for (const r of b.split) {
          const hit = it.side === "new" ? r.right?.newNo === it.end : r.left?.oldNo === it.end;
          if (hit) {
            row = r;
            break outer;
          }
        }
      } else {
        for (const r of b.rows) {
          const hit =
            it.side === "new"
              ? r.newNo === it.end && r.kind !== "del"
              : r.oldNo === it.end && r.kind !== "add";
          if (hit) {
            row = r;
            break outer;
          }
        }
      }
    }
    const node = <Fragment key={it.key}>{it.node}</Fragment>;
    if (row) under.set(row, [...(under.get(row) ?? []), node]);
    else above.push(node);
  }
  return { under, above };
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
  /** R8: a folded row was clicked. */
  onUnfold?: (open: number) => void;
  /** R8: a control at the end of a frame's header (Expand to method), for the frame as it was before folding. */
  headerAction?: (frame: HunkView) => ReactNode;
  /** R7: line selection, the draft ask box and the threads. Absent when AI is off. */
  ask?: AskLayer;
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
  onUnfold,
  headerAction,
  ask,
}: DiffBodyProps) {
  const root = useRef<HTMLDivElement>(null);
  const stop = useRef<string | null>(null);
  const was = useRef<Selection | null>(null);
  const selection = ask?.selection ?? null;
  // One tab stop among the ask buttons, kept after every render; and when an ask box closes
  // while it held focus, focus goes back to the line it was asked about.
  useLayoutEffect(() => {
    const buttons = rove(root.current, stop.current);
    const before = was.current;
    was.current = selection;
    if (before && !selection && document.activeElement === document.body) {
      const back = buttons.find((b) => b.dataset.key === `${before.side}:${before.start}`);
      back?.focus();
    }
  });
  const onAskKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target;
    if (
      !(t instanceof HTMLButtonElement) ||
      !t.matches(ASK) ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    ) {
      return;
    }
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const buttons = rove(root.current, stop.current);
    const at = buttons.indexOf(t);
    const to =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? buttons.length - 1
          : Math.min(buttons.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
    e.preventDefault();
    buttons[to]?.focus();
  };
  const onAskFocus = (e: React.FocusEvent<HTMLDivElement>) => {
    const t = e.target;
    if (t instanceof HTMLButtonElement && t.matches(ASK)) {
      stop.current = t.dataset.key ?? null;
      rove(root.current, stop.current);
    }
  };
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
  const { under, above } = placeAsk(blocks, mode, ask);
  const askRow = (key: string, nodes: ReactNode[] | undefined) =>
    nodes ? (
      <tr key={key} className="rv-askrow">
        <td colSpan={4}>
          <div className="rv-ask-slot">{nodes}</div>
        </td>
      </tr>
    ) : null;
  const unifiedSide = (r: ViewRow): AskSide => (r.kind === "del" ? "old" : "new");
  const unified = (b: HunkView) => (r: ViewRow, i: number) => (
    <Fragment key={i}>
      <tr
        className={`rv-r rk-${r.kind}`}
        data-sel={
          ask &&
          isSelected(ask.selection, unifiedSide(r), unifiedSide(r) === "old" ? r.oldNo : r.newNo)
            ? ""
            : undefined
        }
      >
        <td className="rv-no">{r.oldNo}</td>
        <td className="rv-no rv-no-new">
          {gutter?.(r)}
          {r.newNo}
        </td>
        <td className="rv-sg" aria-hidden="true">
          {sign(r)}
        </td>
        <td className="rv-code">
          {ask ? (
            <AskButton
              ask={ask}
              side={unifiedSide(r)}
              no={unifiedSide(r) === "old" ? r.oldNo : r.newNo}
            />
          ) : null}
          <Code text={r.text} tokens={tokensFor(r)} marks={r.marks} noNewline={r.noNewline} />
        </td>
      </tr>
      {askRow(`a${i}`, under.get(r))}
      {r.kind !== "del" && r.newNo !== undefined && b.folds?.get(r.newNo) && onUnfold ? (
        <FoldRow mark={b.folds.get(r.newNo) as FoldMark} onUnfold={onUnfold} />
      ) : null}
    </Fragment>
  );
  const half = (r: ViewRow | undefined, side: "old" | "new") =>
    r ? (
      <>
        <td className={`rv-no rk-${r.kind}`}>
          {side === "new" ? gutter?.(r) : null}
          {side === "old" ? r.oldNo : r.newNo}
        </td>
        <td
          className={`rv-code rk-${r.kind}`}
          data-sel={
            ask && isSelected(ask.selection, side, side === "old" ? r.oldNo : r.newNo)
              ? ""
              : undefined
          }
        >
          {ask ? <AskButton ask={ask} side={side} no={side === "old" ? r.oldNo : r.newNo} /> : null}
          <Code text={r.text} tokens={tokensFor(r)} marks={r.marks} noNewline={r.noNewline} />
        </td>
      </>
    ) : (
      <>
        <td className="rv-no rv-empty" />
        <td className="rv-code rv-empty" />
      </>
    );
  const split = (b: HunkView) => (r: SplitRow, i: number) => (
    <Fragment key={i}>
      <tr className="rv-r">
        {half(r.left, "old")}
        {half(r.right, "new")}
      </tr>
      {askRow(`a${i}`, under.get(r))}
      {r.right && r.right.kind !== "del" && r.right.newNo !== undefined && onUnfold ? (
        b.folds?.get(r.right.newNo) ? (
          <FoldRow mark={b.folds.get(r.right.newNo) as FoldMark} onUnfold={onUnfold} />
        ) : null
      ) : null}
    </Fragment>
  );

  return (
    <>
      {above.length > 0 ? <div className="rv-ask-above">{above}</div> : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the ask buttons inside */}
      <div
        ref={root}
        onKeyDown={onAskKey}
        onFocus={onAskFocus}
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
                {headerAction?.(b.source ?? b)}
              </div>
              <table className="rv-table">
                <tbody>{mode === "split" ? b.split.map(split(b)) : b.rows.map(unified(b))}</tbody>
              </table>
            </section>
          );
        })}
      </div>
    </>
  );
}
