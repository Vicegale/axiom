import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "wouter";
import { api } from "../api";
import { hrefs } from "../layouts/shared/routes";
import { ago } from "../lib/time";
import { useNow } from "../lib/useNow";
import { loadRepo, saveRepo } from "./lib/localPrefs";
import type { OpenPrItem, RecentPrItem, ReviewRepoItem } from "./types";

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Load<T> =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; data: T };

/**
 * The Repos tab (spec 10, Repos and Recent): the repos the owner looks for PRs in (added when a PR
 * is opened, or typed here), one picked, and its open PRs with their authors. Picking is
 * remembered per browser.
 */
export function ReposPanel() {
  const [repos, setRepos] = useState<Load<ReviewRepoItem[]>>({ state: "loading" });
  const [picked, setPicked] = useState<string | null>(loadRepo);
  const [text, setText] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const field = useId();
  const hint = useId();

  const reload = useCallback(() => {
    api.reviewRepos().then(
      (r) => setRepos({ state: "ready", data: r.repos }),
      (e) => setRepos({ state: "error", message: message(e) }),
    );
  }, []);
  useEffect(reload, [reload]);

  const list = repos.state === "ready" ? repos.data : [];
  // The remembered repo while it is still listed, else the most recently used one.
  const current = list.find((r) => r.key === picked) ?? list[0] ?? null;
  const pick = (key: string) => {
    setPicked(key);
    saveRepo(key);
  };

  return (
    <div className="rv-lists">
      <form
        className="rv-paste"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          api.addReviewRepo(text).then(
            (r) => {
              setText("");
              pick(r.repo.key);
              reload();
            },
            (err) => setAddError(message(err)),
          );
        }}
      >
        <label htmlFor={field}>Add a repo</label>
        <div className="rv-paste-row">
          <input
            id={field}
            type="text"
            value={text}
            autoComplete="off"
            spellCheck={false}
            placeholder="owner/repo, or a repo, PR or MR link"
            aria-invalid={addError !== null}
            aria-describedby={hint}
            onChange={(e) => {
              setText(e.target.value);
              setAddError(null);
            }}
          />
          <button type="submit" className="btn">
            Add
          </button>
        </div>
        <p id={hint} className="rv-paste-error" role="alert">
          {addError ?? ""}
        </p>
      </form>

      {repos.state === "loading" ? <p className="rv-list-note">Loading…</p> : null}
      {repos.state === "error" ? (
        <p className="rv-list-note err" role="alert">
          Could not load the repos: {repos.message}
        </p>
      ) : null}
      {repos.state === "ready" && list.length === 0 ? (
        <p className="rv-list-note">
          No repos yet. Opening a PR adds its repo here, or add one above.
        </p>
      ) : null}
      {list.length > 0 ? (
        <ul className="rv-repos" aria-label="Repos">
          {list.map((r) => (
            <li key={r.key} className="rv-repo" data-on={r.key === current?.key ? "" : undefined}>
              <button
                type="button"
                className="rv-repo-pick"
                aria-pressed={r.key === current?.key}
                title={r.platform === "gitlab" ? "GitLab" : "GitHub"}
                onClick={() => pick(r.key)}
              >
                {r.label}
              </button>
              <button
                type="button"
                className="rv-repo-x"
                aria-label={`Remove ${r.label} from the list`}
                title="Remove from the list"
                onClick={() =>
                  api.removeReviewRepo(r.key).then(reload, (e) => setAddError(message(e)))
                }
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {current ? <OpenPrs key={current.key} repo={current} /> : null}
    </div>
  );
}

/** The picked repo's open PRs, newest-updated first; each row opens its review. */
function OpenPrs({ repo }: { repo: ReviewRepoItem }) {
  const [prs, setPrs] = useState<Load<OpenPrItem[]>>({ state: "loading" });
  const now = useNow();
  const load = useCallback(() => {
    setPrs({ state: "loading" });
    api.reviewRepoPrs(repo.key).then(
      (r) => setPrs({ state: "ready", data: r.prs }),
      (e) => setPrs({ state: "error", message: message(e) }),
    );
  }, [repo.key]);
  useEffect(load, [load]);
  const noun = repo.platform === "gitlab" ? "MRs" : "PRs";

  return (
    <section
      className="rv-prlist"
      aria-label={`Open ${noun} of ${repo.label}`}
      aria-busy={prs.state === "loading"}
    >
      <header className="rv-prlist-h">
        <h2>
          Open {noun} <span>{repo.label}</span>
        </h2>
        {prs.state === "ready" ? <span className="rv-pl-count">{prs.data.length}</span> : null}
        <button type="button" className="btn ghost sm" onClick={load}>
          Refresh
        </button>
      </header>
      {prs.state === "loading" ? <p className="rv-list-note">Loading…</p> : null}
      {prs.state === "error" ? (
        <p className="rv-list-note err" role="alert">
          {prs.message}
        </p>
      ) : null}
      {prs.state === "ready" && prs.data.length === 0 ? (
        <p className="rv-list-note">No open {noun}.</p>
      ) : null}
      {prs.state === "ready" && prs.data.length > 0 ? (
        <ul className="rv-pl-rows">
          {prs.data.map((p) => (
            <li key={p.id} className="rv-pl-row">
              <Link href={hrefs.reviewOf(p.id)} className="rv-pl-title">
                <span className="rv-pl-n">#{p.number}</span> {p.title}
              </Link>
              <span className="rv-pl-meta">
                {p.draft ? <span className="rv-pl-tag">draft</span> : null}
                <span className="rv-pl-author">{p.author}</span>
                {p.updatedAt ? (
                  <time dateTime={p.updatedAt} title={`Updated ${p.updatedAt}`}>
                    {ago(p.updatedAt, now)}
                  </time>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** The Recent tab: the PRs and MRs the owner opened here, newest first. */
export function RecentPanel() {
  const [recent, setRecent] = useState<Load<RecentPrItem[]>>({ state: "loading" });
  const now = useNow();
  useEffect(() => {
    api.reviewRecent().then(
      (r) => setRecent({ state: "ready", data: r.recent }),
      (e) => setRecent({ state: "error", message: message(e) }),
    );
  }, []);

  return (
    <section
      className="rv-prlist rv-lists"
      aria-label="Recently opened"
      aria-busy={recent.state === "loading"}
    >
      {recent.state === "loading" ? <p className="rv-list-note">Loading…</p> : null}
      {recent.state === "error" ? (
        <p className="rv-list-note err" role="alert">
          Could not load recent PRs: {recent.message}
        </p>
      ) : null}
      {recent.state === "ready" && recent.data.length === 0 ? (
        <p className="rv-list-note">Nothing opened yet. PRs and MRs you open show up here.</p>
      ) : null}
      {recent.state === "ready" && recent.data.length > 0 ? (
        <ul className="rv-pl-rows">
          {recent.data.map((p) => (
            <li key={p.id} className="rv-pl-row">
              <Link href={hrefs.reviewOf(p.id)} className="rv-pl-title">
                {p.title}
              </Link>
              <span className="rv-pl-meta">
                <span className="rv-pl-repo">
                  {p.repoLabel} <span className="rv-pl-n">#{p.number}</span>
                </span>
                {p.draft ? <span className="rv-pl-tag">draft</span> : null}
                {p.state !== "open" ? <span className="rv-pl-tag">{p.state}</span> : null}
                <span className="rv-pl-author">{p.author}</span>
                <time dateTime={p.openedAt} title={`Opened here ${p.openedAt}`}>
                  {ago(p.openedAt, now)}
                </time>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
