import { useEffect, useState } from "react";
import { fileDeepLink } from "./lib/deepLink";
import { type ReviewTarget, reviewFilesUrl } from "./lib/review-id";
import type { ReviewFile } from "./types";

/**
 * The right pane. R2 shows the file's header and its raw patch; R3 replaces this component with
 * the diff view (same props), so nothing else in the page depends on what is drawn here.
 */
export function DiffPane({ file, target }: { file: ReviewFile; target: ReviewTarget }) {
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

  return (
    <section className="rv-diff" aria-label={`Diff of ${file.path}`}>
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
        <a className="rv-ext" href={link} target="_blank" rel="noreferrer">
          Open on {where} ↗
        </a>
      </header>
      {file.patch ? (
        <pre className="rv-patch">{file.patch}</pre>
      ) : (
        <p className="empty">
          {where} sent no diff for this file (it may be binary, too large or only renamed). Open it
          on {where} to see it.
        </p>
      )}
    </section>
  );
}
