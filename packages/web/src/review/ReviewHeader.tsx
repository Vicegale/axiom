import { useEffect, useId, useState } from "react";
import { useLocation } from "wouter";
import { api } from "../api";
import { hrefs } from "../layouts/shared/routes";
import type { DiffMode } from "./diff";
import { sizeLabel } from "./lib/deepLink";
import { localId, saveBase } from "./lib/localPrefs";
import { type RemoteReviewTarget, reviewFilesUrl, reviewWebUrl } from "./lib/review-id";
import type { ViewSettings } from "./lib/viewSettings";
import { ViewMenu } from "./pane/ViewMenu";
import { type AnyReviewData, isLocalData, type LocalReviewData, type ReviewData } from "./types";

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

export interface ReviewHeaderProps {
  data: AnyReviewData;
  filesOpen: boolean;
  onToggleFiles: () => void;
  settings: ViewSettings;
  onSettings: (patch: Partial<ViewSettings>) => void;
  mode: DiffMode;
  modeLocked: boolean;
  onMode: (mode: DiffMode) => void;
  onShortcuts: () => void;
}

/** The header of a PR, an MR or a local branch. */
export function ReviewHeader({ data, ...rest }: ReviewHeaderProps) {
  return isLocalData(data) ? (
    <LocalHeader data={data} {...rest} />
  ) : (
    <RemoteHeader data={data} {...rest} />
  );
}

/** The PR or MR: title, who and where, size, counts, and the ways out to the platform (B4). */
function RemoteHeader({
  data,
  filesOpen,
  onToggleFiles,
  settings,
  onSettings,
  mode,
  modeLocked,
  onMode,
  onShortcuts,
}: ReviewHeaderProps & { data: ReviewData }) {
  const { pr, diff } = data;
  const target: RemoteReviewTarget = {
    id: pr.id,
    platform: pr.platform,
    host: pr.host,
    project: pr.project,
    number: pr.number,
  };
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

/**
 * A local branch (spec 10, Local reviews: Header): the repo's folder name, the branch and a
 * Compared with picker, where it is checked out, the head, size and counts. No author, approvals,
 * state or link out. The picker lists the repo's branches; choosing one routes to its id.
 */
function LocalHeader({
  data,
  filesOpen,
  onToggleFiles,
  settings,
  onSettings,
  mode,
  modeLocked,
  onMode,
  onShortcuts,
}: ReviewHeaderProps & { data: LocalReviewData }) {
  const { pr, diff } = data;
  const [, navigate] = useLocation();
  const baseId = useId();
  const [branches, setBranches] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    api.localRepo(pr.repo).then(
      (r) => live && setBranches(r.branches.map((b) => b.name)),
      () => {
        // The picker keeps the current base only; the page itself already loaded.
      },
    );
    return () => {
      live = false;
    };
  }, [pr.repo]);
  const options = [...new Set([pr.base, ...branches])].filter(
    (b) => b === pr.base || b !== pr.branch,
  );
  const adds = diff.files.reduce((n, f) => n + f.additions, 0);
  const dels = diff.files.reduce((n, f) => n + f.deletions, 0);

  return (
    <section className="rv-head" aria-label={`${pr.repoName}: ${pr.branch}`}>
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
            <span title={pr.repo}>{pr.repoName}</span>
            {pr.uncommitted.on ? (
              <span
                className="rv-chip rv-uncommitted"
                title={
                  pr.uncommitted.hasChanges
                    ? "Includes the worktree's uncommitted changes"
                    : "The worktree has no uncommitted changes right now"
                }
              >
                + uncommitted
              </span>
            ) : null}
          </h2>
          <p className="rv-meta rv-meta-local">
            <span className="rv-compare">
              <span className="rv-ref" title="The branch under review">
                {pr.branch}
              </span>
              <span aria-hidden="true">→</span>
              <label htmlFor={baseId}>Compared with</label>
              <select
                id={baseId}
                className="rv-base"
                value={pr.base}
                onChange={(e) => {
                  saveBase(pr.repo, e.target.value);
                  navigate(hrefs.reviewOf(localId(pr.repo, pr.branch, e.target.value)));
                }}
              >
                {options.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </span>
            {pr.worktree ? (
              <span className="rv-ref" title="Where the branch is checked out">
                {pr.worktree}
              </span>
            ) : (
              <span>not checked out</span>
            )}
            <span className="rv-ref" title={`Head ${pr.headSha}`}>
              {pr.headSha.slice(0, 7)}
            </span>
          </p>
          <p className="rv-stats">
            <span className="rv-size" title={`${adds + dels} changed lines`}>
              {sizeLabel(adds + dels)}
            </span>
            <span>
              <span className="rv-add">+{adds}</span> <span className="rv-del">−{dels}</span>
            </span>
            <span>
              {diff.files.length} {diff.files.length === 1 ? "file" : "files"}
            </span>
            {diff.view === "effective" ? <span>· effective</span> : null}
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
          local={{ available: pr.uncommitted.available }}
        />
        <ShortcutsButton onClick={onShortcuts} />
      </div>
    </section>
  );
}
