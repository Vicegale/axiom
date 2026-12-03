import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type AskContext, useAskLayer } from "./ask/useAskLayer";
import {
  buildFileView,
  buildOutline,
  countChangedLines,
  type DiffMode,
  type Hunk,
  needsLoadDiff,
  parsePatch,
  type ViewBlock,
} from "./diff";
import { fileDeepLink } from "./lib/deepLink";
import { type ReviewTarget, reviewFilesUrl } from "./lib/review-id";
import type { ViewSettings } from "./lib/viewSettings";
import { useFileText } from "./pane/content";
import { DiffBody } from "./pane/DiffBody";
import { FileHeader } from "./pane/FileHeader";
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
  /** R8: Fold methods / Unfold all. */
  folding?: ReactNode;
  /** R7: questions about lines; absent when AI is off. */
  ask?: AskContext;
}

/**
 * The right pane: the sticky file header, the file's diff, and Previous / Next file (B8). The
 * page keys it by path, so choosing another file starts with every gap closed.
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
  folding,
  ask,
}: DiffPaneProps) {
  const askLayer = useAskLayer(ask, file);
  const [link, setLink] = useState(() => reviewFilesUrl(target));
  useEffect(() => {
    let live = true;
    setLink(reviewFilesUrl(target));
    void fileDeepLink(target, file.path).then((u) => {
      if (live) setLink(u);
    });
    return () => {
      live = false;
    };
  }, [target, file.path]);
  const where = target.platform === "github" ? "GitHub" : "GitLab";

  const hunks = useMemo(() => (file.patch ? parsePatch(file.patch) : []), [file.patch]);
  const changed = useMemo(() => countChangedLines(hunks), [hunks]);
  const big = needsLoadDiff(changed);
  const [opened, setOpened] = useState(false);
  const showDiff = hunks.length > 0 && (!big || opened);
  const removes = useMemo(() => hunks.some((h) => h.rows.some((r) => r.kind === "del")), [hunks]);

  const headSha = diff.headSha;
  const baseSha = diff.effectiveBase ?? diff.baseSha;
  const head = useFileText(target.id, file.path, headSha, showDiff && file.status !== "deleted");
  const base = useFileText(
    target.id,
    file.previousPath ?? file.path,
    baseSha,
    showDiff && removes && file.status !== "added",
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
  const view = useMemo(() => {
    const outline = buildOutline(hunks, { headLines, expandedGaps: expanded });
    const v = buildFileView(outline, { hideWhitespace: settings.ignoreWhitespace });
    const blocks: ViewBlock[] = gapsGone ? v.blocks.filter((b) => b.type !== "gap") : v.blocks;
    return { blocks, onlyWhitespace: v.onlyWhitespace };
  }, [hunks, headLines, expanded, settings.ignoreWhitespace, gapsGone]);

  // Gaps asked for before the file arrived: shown as loading, opened when the lines land.
  const pendingGaps = useMemo(
    () => (headLines ? new Set<number>() : expanded),
    [headLines, expanded],
  );
  const openGap = (index: number) => {
    setExpanded((s) => new Set(s).add(index));
    if (head.state === "error") head.retry();
  };

  const noHighlight = langOf(file.path) === null;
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
          : `${where} sent no diff for this file: it's binary, or too large to show here. See it on ${where}.`;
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
        folding={folding}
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
