import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "wouter";
import { api } from "../api";
import { SkipLink } from "../components";
import { hrefs } from "../layouts/shared/routes";
import { useShell } from "../layouts/shared/useShell";
import { loadBase, loadMode, localId, type StartMode, saveBase, saveMode } from "./lib/localPrefs";
import { parseReviewTarget } from "./lib/review-id";
import { ReviewBar } from "./ReviewBar";
import { RecentPanel, ReposPanel } from "./StartLists";
import type { LocalRepo, LocalSuggestion } from "./types";
import "../styles/review.css";

/**
 * `/review`: the ways in (spec 10, Local reviews: Way in; Repos and Recent). A PR or MR link (or
 * a raw id, `local:` ones too) opens its review; Repos lists a repo's open PRs; Recent, the PRs
 * opened here; a Local repo is a path, a branch and the branch it is compared with. The mode is
 * remembered per browser.
 */
export function ReviewStartPage() {
  useShell();
  const [mode, setMode] = useState<StartMode>(loadMode);
  const choose = (m: StartMode) => {
    setMode(m);
    saveMode(m);
  };
  const group = useId();

  return (
    <div className="rv-app rv-start">
      <SkipLink />
      <ReviewBar />
      <main
        className={`rv-start-main${mode === "repos" || mode === "recent" ? " lists" : ""}`}
        id="main"
        tabIndex={-1}
        aria-label="Open a review"
      >
        <div className="rv-start-box">
          <fieldset className="rv-modes">
            <legend className="sr-only">What to open</legend>
            {(
              [
                ["link", "PR or MR link"],
                ["repos", "Repos"],
                ["recent", "Recent"],
                ["local", "Local repo"],
              ] as const
            ).map(([m, label]) => (
              <label key={m} className="rv-mode" data-on={mode === m ? "" : undefined}>
                <input
                  type="radio"
                  name={`${group}-mode`}
                  checked={mode === m}
                  onChange={() => choose(m)}
                />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
          {mode === "link" ? (
            <LinkForm />
          ) : mode === "repos" ? (
            <ReposPanel />
          ) : mode === "recent" ? (
            <RecentPanel />
          ) : (
            <LocalForm />
          )}
        </div>
      </main>
    </div>
  );
}

/** One field. A good PR or MR link, or a raw id, opens its review; nothing else is here. */
function LinkForm() {
  const [, navigate] = useLocation();
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const field = useId();
  const hint = useId();

  return (
    <form
      className="rv-paste"
      onSubmit={(e) => {
        e.preventDefault();
        const target = parseReviewTarget(text);
        if (!target) {
          setBad(true);
          return;
        }
        navigate(hrefs.reviewOf(target.id));
      }}
    >
      <label htmlFor={field}>Paste a GitHub PR or GitLab MR link</label>
      <div className="rv-paste-row">
        <input
          id={field}
          type="text"
          value={text}
          ref={input}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://github.com/owner/repo/pull/12"
          aria-invalid={bad}
          aria-describedby={bad ? hint : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
        />
        <button type="submit" className="btn primary">
          Open
        </button>
      </div>
      <p id={hint} className="rv-paste-error" role="alert">
        {bad ? "Not a PR or MR link." : ""}
      </p>
    </form>
  );
}

/** How long typing in the path field waits before the repo is read. */
export const REPO_LOOKUP_MS = 350;

/** The branch to offer first: the newest one that is not the base. */
function firstBranch(repo: LocalRepo, base: string): string {
  return (repo.branches.find((b) => b.name !== base) ?? repo.branches[0])?.name ?? "";
}

/** The base to start from: the one remembered for this repo if it still exists, else the default branch. */
function startBase(repo: LocalRepo): string {
  const names = new Set(repo.branches.map((b) => b.name));
  const kept = loadBase(repo.repo);
  if (kept && names.has(kept)) return kept;
  if (repo.defaultBase && names.has(repo.defaultBase)) return repo.defaultBase;
  return repo.branches[0]?.name ?? "";
}

type Lookup =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; repo: LocalRepo };

function LocalForm() {
  const [, navigate] = useLocation();
  const [path, setPath] = useState("");
  const [suggestions, setSuggestions] = useState<LocalSuggestion[]>([]);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const pathId = useId();
  const branchId = useId();
  const baseId = useId();
  const hint = useId();
  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    let live = true;
    api.localSuggestions().then(
      (r) => live && setSuggestions(r.repos),
      () => {
        // Suggestions are a convenience; typing a path still works.
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // Reads the repo once the path stops changing.
  useEffect(() => {
    const p = path.trim();
    if (p === "") {
      setLookup({ state: "idle" });
      return;
    }
    let live = true;
    setLookup({ state: "loading" });
    const timer = setTimeout(() => {
      api.localRepo(p).then(
        (repo) => {
          if (!live) return;
          const b = startBase(repo);
          setBase(b);
          setBranch(firstBranch(repo, b));
          setLookup({ state: "ready", repo });
        },
        (e) =>
          live &&
          setLookup({ state: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    }, REPO_LOOKUP_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [path]);

  const ready = lookup.state === "ready" ? lookup.repo : null;
  const error = bad ?? (lookup.state === "error" ? lookup.message : null);

  return (
    <form
      className="rv-paste rv-local"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || !branch || !base) return;
        const id = localId(ready.repo, branch, base);
        if (parseReviewTarget(id)?.id !== id) {
          setBad("That path or branch name cannot be used in a review link.");
          return;
        }
        saveBase(ready.repo, base);
        navigate(hrefs.reviewOf(id));
      }}
    >
      <label htmlFor={pathId}>Repo path</label>
      <input
        id={pathId}
        type="text"
        value={path}
        ref={input}
        list={listId}
        autoComplete="off"
        spellCheck={false}
        placeholder="/home/you/projects/app"
        aria-invalid={error !== null}
        aria-describedby={hint}
        onChange={(e) => {
          setPath(e.target.value);
          setBad(null);
        }}
      />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s.repo} value={s.repo}>
            {s.name}
          </option>
        ))}
      </datalist>
      <p id={hint} className="rv-paste-error" role="alert">
        {error ?? ""}
      </p>
      {ready ? (
        <>
          <p className="rv-local-repo" role="status">
            <strong>{ready.name}</strong> <span title={ready.repo}>{ready.repo}</span>
          </p>
          <div className="rv-local-pickers">
            <div className="rv-local-field">
              <label htmlFor={branchId}>Branch</label>
              <select
                id={branchId}
                value={branch}
                onChange={(e) => {
                  setBranch(e.target.value);
                  setBad(null);
                }}
              >
                {ready.branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.worktree ? `${b.name} — ${b.worktree}` : b.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="rv-local-field">
              <label htmlFor={baseId}>Compared with</label>
              <select
                id={baseId}
                value={base}
                onChange={(e) => {
                  setBase(e.target.value);
                  setBad(null);
                }}
              >
                {ready.branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                    {b.name === ready.defaultBase ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="btn primary" disabled={!branch || !base}>
              Open
            </button>
          </div>
        </>
      ) : (
        <p className="rv-local-wait" role="status">
          {lookup.state === "loading" ? "Reading the repo…" : ""}
        </p>
      )}
    </form>
  );
}
