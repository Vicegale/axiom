import { useEffect, useState } from "react";
import { modelName } from "../../lib/desk";
import type { PlanState } from "./types";
import "../../styles/review-plan.css";

export interface PlanBarProps {
  /** Null while the first answer is on its way. */
  state: PlanState | null;
  /** The plan is what the list is grouped by. */
  shown: boolean;
  /** A failure of the request itself (409 and the like), shown like a failed plan. */
  requestError: string | null;
  onSuggest: (force: boolean) => void;
  onShow: () => void;
}

/** Seconds since `startedAt`, ticking every second while `live`. */
function useElapsed(startedAt: string | null, live: boolean): number {
  const since = () =>
    startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000)) : 0;
  const [n, setN] = useState(since);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `since` only reads startedAt.
  useEffect(() => {
    setN(since());
    if (!live) return;
    const t = setInterval(() => setN(since()), 1000);
    return () => clearInterval(t);
  }, [startedAt, live]);
  return n;
}

/** The reading plan bar at the top of the file list (Baton 7.1). */
export function PlanBar({ state, shown, requestError, onSuggest, onShow }: PlanBarProps) {
  const running = state?.status === "running";
  const elapsed = useElapsed(state?.startedAt ?? null, running);
  if (!state || !state.enabled) return null;

  if (running) {
    return (
      <p className="rv-plan" role="status" data-state="running">
        <span className="rv-spin" aria-hidden="true" />
        Planning the reading order… {elapsed}s
      </p>
    );
  }
  const error = requestError ?? (state.status === "failed" ? state.error : null);
  if (error !== null) {
    return (
      <div className="rv-plan" role="alert" data-state="failed">
        <span className="rv-plan-error">{error || "The plan failed."}</span>
        <button type="button" className="btn sm" onClick={() => onSuggest(true)}>
          Try again
        </button>
      </div>
    );
  }
  const plan = state.plan;
  if (!plan) {
    return (
      <div className="rv-plan" data-state="none">
        <button
          type="button"
          className="btn sm rv-suggest"
          title="Runs only when you ask: one Claude Code call reads the changed files and groups them into topics."
          onClick={() => onSuggest(false)}
        >
          ✨ Suggest a reading order
        </button>
      </div>
    );
  }
  const stale = state.stale ? " · made before the latest push" : "";
  if (!shown) {
    return (
      <div className="rv-plan" data-state="ready">
        <button type="button" className="btn sm" onClick={onShow}>
          Show the reading plan ({plan.topics.length}{" "}
          {plan.topics.length === 1 ? "topic" : "topics"})
        </button>
        {state.stale ? (
          <>
            <span className="rv-plan-note">made before the latest push</span>
            <button type="button" className="rv-link" onClick={() => onSuggest(true)}>
              Update
            </button>
          </>
        ) : null}
      </div>
    );
  }
  return (
    <p className="rv-plan" data-state={state.stale ? "stale" : "ready"}>
      <span>
        Grouped by {plan.model ? modelName(plan.model) : "the reading plan"}
        {stale} ·{" "}
      </span>
      <button type="button" className="rv-link" onClick={() => onSuggest(true)}>
        {state.stale ? "Update" : "Redo"}
      </button>
    </p>
  );
}
