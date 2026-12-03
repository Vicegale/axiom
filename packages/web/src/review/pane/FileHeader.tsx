import type { ReactNode } from "react";
import type { ReviewFile } from "../types";

/** The sticky header of the diff pane (B8.1). The slots marked R4 and R8 are filled by those slices. */
export function FileHeader({
  file,
  where,
  link,
  changedSince,
  viewed,
  folding,
}: {
  file: ReviewFile;
  /** The platform's name; null for a local review, which has no page to open. */
  where: "GitHub" | "GitLab" | null;
  link: string | null;
  /** R4: the file changed since the reader ticked it as viewed. */
  changedSince?: boolean;
  /** R4: the Viewed checkbox. */
  viewed?: { checked: boolean; onChange: (checked: boolean) => void };
  /** R8: Fold methods / Unfold all. */
  folding?: ReactNode;
}) {
  return (
    <header className="rv-diff-head">
      <h2 className="rv-diff-path" title={file.path}>
        {file.path}
      </h2>
      {file.status !== "modified" ? (
        <span className={`rv-chip rv-${file.status}`}>{file.status}</span>
      ) : null}
      {file.previousPath ? <span className="meta">from {file.previousPath}</span> : null}
      <span className="rv-pm">
        <span className="rv-add">+{file.additions}</span>{" "}
        <span className="rv-del">−{file.deletions}</span>
      </span>
      {file.uncommitted ? (
        <span
          className="rv-chip rv-uncommitted"
          title="This file's change includes uncommitted edits"
        >
          uncommitted
        </span>
      ) : null}
      {changedSince ? (
        <span className="rv-chip rv-changed">changed since you viewed it</span>
      ) : null}
      <span className="rv-diff-tools">
        {folding}
        {viewed ? (
          <label className="rv-viewed">
            <input
              type="checkbox"
              checked={viewed.checked}
              onChange={(e) => viewed.onChange(e.target.checked)}
            />
            Viewed <kbd>v</kbd>
          </label>
        ) : null}
        {where && link ? (
          <a className="rv-ext" href={link} target="_blank" rel="noreferrer">
            Open on {where} ↗
          </a>
        ) : null}
      </span>
    </header>
  );
}
