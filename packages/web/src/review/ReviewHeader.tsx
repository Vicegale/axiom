import type { DiffMode } from "./diff";
import { sizeLabel } from "./lib/deepLink";
import { type RemoteReviewTarget, reviewFilesUrl, reviewWebUrl } from "./lib/review-id";
import type { ViewSettings } from "./lib/viewSettings";
import { ViewMenu } from "./pane/ViewMenu";
import type { ReviewData } from "./types";

function ShortcutsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="btn ghost rv-help"
      aria-label="Keyboard shortcuts"
      aria-haspopup="dialog"
      title="Keyboard shortcuts (?)"
      onClick={onClick}
    >
      ?
    </button>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The PR or MR: title, who and where, size, counts, and the ways out to the platform (B4). */
export function ReviewHeader({
  data,
  target,
  filesOpen,
  onToggleFiles,
  settings,
  onSettings,
  mode,
  modeLocked,
  onMode,
  onShortcuts,
}: {
  data: ReviewData;
  target: RemoteReviewTarget;
  filesOpen: boolean;
  onToggleFiles: () => void;
  settings: ViewSettings;
  onSettings: (patch: Partial<ViewSettings>) => void;
  mode: DiffMode;
  modeLocked: boolean;
  onMode: (mode: DiffMode) => void;
  onShortcuts: () => void;
}) {
  const { pr, diff } = data;
  const adds = diff.files.reduce((n, f) => n + f.additions, 0);
  const dels = diff.files.reduce((n, f) => n + f.deletions, 0);
  const fileCount =
    diff.truncated && pr.changedFiles !== null
      ? `${pr.changedFiles}${pr.changedFilesCapped ? "+" : ""}`
      : String(diff.files.length);
  const where = target.platform === "github" ? "GitHub" : "GitLab";
  const sign = target.platform === "github" ? "#" : "!";
  const size = sizeLabel(adds + dels);

  return (
    <section className="rv-head" aria-label={`${pr.title}`}>
      <div className="rv-head-main">
        <button
          type="button"
          className="btn ghost rv-files-toggle"
          aria-expanded={filesOpen}
          aria-controls="rv-files-list"
          title="Show or hide the file list ([)"
          onClick={onToggleFiles}
        >
          Files
        </button>
        <div className="rv-head-text">
          <h2 className="rv-title">
            <a href={reviewWebUrl(target)} target="_blank" rel="noreferrer">
              {pr.title}
            </a>
            {pr.draft ? <span className="rv-chip">draft</span> : null}
            {pr.state !== "open" ? <span className="rv-chip">{pr.state}</span> : null}
          </h2>
          <p className="rv-meta">
            <span>
              {pr.project} {sign}
              {pr.number}
            </span>
            <span>by {pr.author}</span>
            <span>
              {pr.headBranch} → {pr.baseBranch}
            </span>
          </p>
          <p className="rv-stats">
            <span className="rv-size" title={`${adds + dels} changed lines`}>
              {size}
            </span>
            <span>
              <span className="rv-add">+{adds}</span> <span className="rv-del">−{dels}</span>
            </span>
            <span>
              {fileCount} {fileCount === "1" ? "file" : "files"}
            </span>
            {diff.view === "effective" ? <span>· effective</span> : null}
            <span>{plural(pr.approvals, "approval")}</span>
          </p>
        </div>
      </div>
      <div className="rv-head-actions">
        <ViewMenu
          settings={settings}
          onChange={onSettings}
          mode={mode}
          modeLocked={modeLocked}
          onMode={onMode}
        />
        <a
          className="btn rv-ext-btn"
          href={reviewFilesUrl(target)}
          target="_blank"
          rel="noreferrer"
        >
          Comment or approve on {where} ↗
        </a>
        <ShortcutsButton onClick={onShortcuts} />
      </div>
    </section>
  );
}
