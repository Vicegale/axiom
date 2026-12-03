import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type AskContext, useAskLayer } from "./ask/useAskLayer";
import {
  applyFolds,
  buildFileView,
  buildOutline,
  countChangedLines,
  type DiffMode,
  expandPlan,
  type FoldSpan,
  type Hunk,
  type HunkView,
  methodOfChanges,
  needsLoadDiff,
  parsePatch,
  type ViewBlock,
  type ViewRow,
} from "./diff";
import { fileDeepLink } from "./lib/deepLink";
import { type ReviewTarget, reviewFilesUrl } from "./lib/review-id";
import type { ViewSettings } from "./lib/viewSettings";
import { useFileText } from "./pane/content";
import { DiffBody } from "./pane/DiffBody";
import { FileHeader } from "./pane/FileHeader";
import { useFoldRanges } from "./pane/fold/useFoldRanges";
import { langOf } from "./pane/langs";
import type { ReviewDiff, ReviewFile } from "./types";

/** True when every context and added line of the patch is where the head file says it is. */
function matchesHead(hunks: readonly Hunk[], lines: readonly string[]): boolean {
  for (const h of hunks) {
    for (const r of h.rows) {
      if (r.kind !== "del" && r.newNo !== undefined && lines[r.newNo - 1] !== r.text) return false;
    }
  }
  return true;
}

const lineCount = (n: number) =>
  `${n.toLocaleString("en-US")} changed ${n === 1 ? "line" : "lines"}`;

export interface DiffPaneProps {
  file: ReviewFile;
  target: ReviewTarget;
  /** The diff the page loaded: which commits the two sides of a patch are read from. */
  diff: Pick<ReviewDiff, "headSha" | "baseSha" | "effectiveBase">;
  settings: ViewSettings;
  /** Split or unified, already decided by the page (saved choice, width rule, added/deleted). */
  mode: DiffMode;
  /** Paths in the order the file list shows them, for Previous and Next. */
  order: readonly string[];
  onSelect: (path: string) => void;
  /** R4: the file changed since it was ticked. */
  changedSince?: boolean;
  /** R4: the Viewed checkbox. */
  viewed?: { checked: boolean; onChange: (checked: boolean) => void };
  /** R7: questions about lines; absent when AI is off. */
  ask?: AskContext;
}

/**
 * The right pane: the sticky file header, the file's diff, and Previous / Next file (B8). The
 * page keys it by path and content, so choosing another file, or a changed one, starts with every
 * gap closed, nothing folded and no line selected.
 *
 * Text loading: once a diff is on screen, the head file is fetched (and the base file when the
 * patch removes lines), so the after-last gap and full-file highlighting are there without a
 * click. Until it arrives the patch is drawn plain; then the file's tokens replace it.
 */
export function DiffPane({
  file,
  target,
  diff,
  settings,
  mode,
  order,
  onSelect,
  changedSince,
  viewed,
  ask,
}: DiffPaneProps) {
  const askLayer = useAskLayer(ask, file);
  const [link, setLink] = useState(() =>
    target.platform === "local" ? null : reviewFilesUrl(target),
  );
  useEffect(() => {
    if (target.platform === "local") {
      setLink(null);
      return;
    }
    let live = true;
    setLink(reviewFilesUrl(target));
    void fileDeepLink(target, file.path).then((u) => {
      if (live) setLink(u);
    });
    return () => {
      live = false;
    };
  }, [target, file.path]);
  const where =
    target.platform === "github" ? "GitHub" : target.platform === "gitlab" ? "GitLab" : null;

  const hunks = useMemo(() => (file.patch ? parsePatch(file.patch) : []), [file.patch]);
  const changed = useMemo(() => countChangedLines(hunks), [hunks]);
  const big = needsLoadDiff(changed);
  const [opened, setOpened] = useState(false);
  const showDiff = hunks.length > 0 && (!big || opened);
  const removes = useMemo(() => hunks.some((h) => h.rows.some((r) => r.kind === "del")), [hunks]);

  const headSha = diff.headSha;
  const baseSha = diff.effectiveBase ?? diff.baseSha;
  const uncommitted = target.platform === "local" && settings.uncommitted;
  const head = useFileText(
    target.id,
    file.path,
    headSha,
    showDiff && file.status !== "deleted",
    uncommitted,
  );
  const base = useFileText(
    target.id,
    file.previousPath ?? file.path,
    baseSha,
    showDiff && removes && file.status !== "added",
    uncommitted,
  );

  // A head file that is not the one the patch was cut from (the effective diff's new side is the
  // test merge) is not used for gaps or the after-last line count; colours check each line anyway.
  const headLines = useMemo(
    () => (head.lines && matchesHead(hunks, head.lines) ? head.lines : undefined),
    [head.lines, hunks],
  );
  const headMismatch = head.state === "ready" && head.lines !== undefined && !headLines;
  const gapsGone = head.state === "too-large" || head.state === "missing" || headMismatch;

  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  /** Gaps opened in part by Expand to method, counted from the gap as first laid out. */
  const [partial, setPartial] = useState<ReadonlyMap<number, { top: number; bottom: number }>>(
    new Map(),
  );
  const lang = langOf(file.path);
  const ranges = useFoldRanges(headSha, file.path, headLines, lang);
  const methods = useMemo(() => (ranges ?? []).filter((r) => r.kind === "method"), [ranges]);
  const isNew = file.status === "added";
  /** Folded bodies, by the line they open on. */
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const outlined = useRef(false);
  // Outline new files: an added file opens with its methods folded and its classes open, once.
  useEffect(() => {
    if (!ranges || outlined.current) return;
    outlined.current = true;
    if (isNew && settings.outlineNewFiles) setFolded(new Set(methods.map((m) => m.open)));
  }, [ranges, methods, isNew, settings.outlineNewFiles]);

  const view = useMemo(() => {
    const outline = buildOutline(hunks, {
      headLines,
      expandedGaps: expanded,
      partialGaps: partial,
    });
    const v = buildFileView(outline, { hideWhitespace: settings.ignoreWhitespace });
    const plain: ViewBlock[] = gapsGone ? v.blocks.filter((b) => b.type !== "gap") : v.blocks;
    const spans: FoldSpan[] = (ranges ?? []).filter((r) => folded.has(r.open));
    const blocks = spans.length > 0 ? applyFolds(plain, hunks, spans, { newFile: isNew }) : plain;
    return { blocks, plain, onlyWhitespace: v.onlyWhitespace };
  }, [
    hunks,
    headLines,
    expanded,
    partial,
    settings.ignoreWhitespace,
    gapsGone,
    ranges,
    folded,
    isNew,
  ]);

  // Gaps asked for before the file arrived: shown as loading, opened when the lines land.
  const pendingGaps = useMemo(
    () => (headLines ? new Set<number>() : expanded),
    [headLines, expanded],
  );
  const openGap = (index: number) => {
    setExpanded((s) => new Set(s).add(index));
    if (head.state === "error") head.retry();
  };

  const toggleFold = (open: number) =>
    setFolded((s) => {
      const n = new Set(s);
      if (!n.delete(open)) n.add(open);
      return n;
    });
  const byOpen = useMemo(() => {
    const m = new Map<number, (typeof methods)[number] | NonNullable<typeof ranges>[number]>();
    for (const r of ranges ?? []) if (!m.has(r.open)) m.set(r.open, r);
    return m;
  }, [ranges]);
  const gutter = (row: ViewRow): ReactNode => {
    const r = row.kind !== "del" && row.newNo !== undefined ? byOpen.get(row.newNo) : undefined;
    if (!r) return null;
    const isFolded = folded.has(r.open);
    return (
      <button
        type="button"
        className="rv-foldarrow"
        aria-expanded={!isFolded}
        aria-label={`${isFolded ? "Unfold" : "Fold"} ${r.name}`}
        title={`${isFolded ? "Unfold" : "Fold"} ${r.name}`}
        onClick={() => toggleFold(r.open)}
      >
        {isFolded ? "▸" : "▾"}
      </button>
    );
  };

  // Expand to method: for a frame whose changes all sit in one method that is not fully drawn.
  const expandFor = useMemo(() => {
    const out = new Map<HunkView, { name: string; run: () => void }>();
    if (!headLines || methods.length === 0) return out;
    for (const b of view.plain) {
      if (b.type !== "hunk") continue;
      const m = methodOfChanges(b, methods);
      if (!m) continue;
      const plan = expandPlan(view.plain, m);
      if (plan.length === 0) continue;
      out.set(b, {
        name: m.name,
        run: () => {
          setExpanded((s) => {
            const n = new Set(s);
            for (const g of plan) if (g.all) n.add(g.index);
            return n;
          });
          setPartial((p) => {
            const n = new Map(p);
            for (const g of plan) {
              if (g.all) continue;
              const was = n.get(g.index) ?? { top: 0, bottom: 0 };
              n.set(g.index, { top: was.top + g.top, bottom: was.bottom + g.bottom });
            }
            return n;
          });
        },
      });
    }
    return out;
  }, [view.plain, methods, headLines]);

  const noHighlight = lang === null;
  const at = order.indexOf(file.path);
  const prev = at > 0 ? order[at - 1] : undefined;
  const next = at >= 0 && at < order.length - 1 ? order[at + 1] : undefined;
  const wrap = mode === "split" || settings.wrap;

  let body: ReactNode;
  let notice: string | null = null;
  if (!file.patch) {
    notice =
      file.additions + file.deletions === 0 && file.status === "renamed"
        ? "Renamed with no content changes."
        : file.additions + file.deletions === 0 && file.status === "added"
          ? "An empty file."
          : where
            ? `${where} sent no diff for this file: it's binary, or too large to show here. See it on ${where}.`
            : "No diff for this file: it's binary, or too large to show here.";
  } else if (hunks.length === 0) {
    notice = "No content changes in this file.";
  } else if (big && !opened) {
    body = (
      <p className="rv-big">
        <span>{lineCount(changed)}.</span>{" "}
        <button type="button" className="btn" onClick={() => setOpened(true)}>
          Load diff
        </button>
      </p>
    );
  } else if (view.onlyWhitespace) {
    notice = "Only whitespace changed in this file.";
  } else {
    body = (
      <DiffBody
        blocks={view.blocks}
        mode={mode}
        wrap={wrap}
        head={head.tokens}
        base={base.tokens}
        pendingGaps={pendingGaps}
        onOpenGap={openGap}
        gutter={gutter}
        onUnfold={toggleFold}
        headerAction={(frame) => {
          const x = expandFor.get(frame);
          return x ? (
            <button type="button" className="rv-expand" onClick={x.run}>
              {`↕ Expand to method ${x.name}`}
            </button>
          ) : null;
        }}
        ask={askLayer}
      />
    );
  }

  const notes: string[] = [];
  if (showDiff) {
    if (head.state === "too-large" || base.state === "too-large") {
      notes.push(
        "This file is over 1,000,000 characters: the patch is shown without highlighting or expanding.",
      );
    } else if (noHighlight) {
      notes.push("No highlighting for this file type.");
    }
    if (headMismatch) {
      notes.push(
        "The file at the head commit differs from the diff's new side (the diff comes from the test merge), so lines cannot be expanded.",
      );
    }
  }

  return (
    <section className="rv-diff" aria-label={`Diff of ${file.path}`}>
      <FileHeader
        file={file}
        where={where}
        link={link}
        changedSince={changedSince}
        viewed={viewed}
        folding={
          showDiff && methods.length > 0 ? (
            <>
              <button
                type="button"
                className="btn sm ghost"
                title="Fold the body of every method and function; classes stay open"
                onClick={() => setFolded(new Set(methods.map((m) => m.open)))}
              >
                Fold methods
              </button>
              {folded.size > 0 ? (
                <button type="button" className="btn sm ghost" onClick={() => setFolded(new Set())}>
                  Unfold all
                </button>
              ) : null}
            </>
          ) : null
        }
      />
      {notes.map((n) => (
        <p key={n} className="rv-note">
          {n}
        </p>
      ))}
      {showDiff && (head.state === "error" || base.state === "error") ? (
        <p className="rv-note rv-note-error" role="alert">
          {head.error ?? base.error}{" "}
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              if (head.state === "error") head.retry();
              if (base.state === "error") base.retry();
            }}
          >
            Retry
          </button>
        </p>
      ) : null}
      {notice ? <p className="empty rv-empty-note">{notice}</p> : null}
      {body}
      <nav className="rv-nav" aria-label="Move between files">
        <button
          type="button"
          className="btn"
          disabled={!prev}
          onClick={() => prev && onSelect(prev)}
        >
          ← Previous file <kbd>k</kbd>
        </button>
        <button
          type="button"
          className="btn"
          disabled={!next}
          onClick={() => next && onSelect(next)}
        >
          Next file <kbd>j</kbd> →
        </button>
      </nav>
    </section>
  );
}
