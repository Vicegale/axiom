import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import type { ViewSettings } from "../lib/viewSettings";
import { isViewed, type ViewedMap } from "../list/model";
import { groupByPlan, topicIndexOf } from "../list/plan";
import type { ReviewFile } from "../types";
import { PlanBar } from "./PlanBar";
import type { PlanState, PlanTopic } from "./types";

export const PLAN_POLL_MS = 2500;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What the file list needs from the reading plan. */
export interface PlanView {
  /** The plan bar, for the top of the list. */
  bar: ReactNode;
  /** The plan's topics once one exists (and AI is on); null otherwise. */
  topics: PlanTopic[] | null;
  /** The picker's choice: a topic's index, or null for all topics. */
  topic: number | null;
  /** Picks a topic (or all), and opens its first unviewed file. */
  onTopic: (index: number | null) => void;
}

interface Input {
  id: string;
  headSha: string | undefined;
  files: ReviewFile[] | undefined;
  viewed: ViewedMap;
  settings: ViewSettings;
  onSettings: (patch: Partial<ViewSettings>) => void;
  /** The file the page has open. When it lands in another topic the picker follows (R4's j/k/v). */
  selectedPath: string | null;
  select: (path: string) => void;
  /** Local reviews: the page shows the worktree's uncommitted changes (the plan is about that snapshot). */
  uncommitted?: boolean;
}

/**
 * The reading plan on the review page (Baton 7): the plan's state, its polling while a job runs,
 * the bar, the topic picker. Returns the settings the list should use, with By reading plan
 * falling back to By type until a plan exists, without touching what is saved.
 */
export function usePlanView(i: Input): { view: PlanView; settings: ViewSettings } {
  const { id, headSha, files, viewed, settings, onSettings, selectedPath, select } = i;
  const uncommitted = i.uncommitted === true;
  const uncommittedRef = useRef(uncommitted);
  uncommittedRef.current = uncommitted;
  const [ai, setAi] = useState<boolean | null>(null);
  const [state, setState] = useState<PlanState | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [topic, setTopic] = useState<number | null>(null);
  // Set when the owner asked for a plan: the list switches to it as soon as it is ready.
  const switchWhenReady = useRef(false);

  // The page learns whether AI is on from its own settings call.
  useEffect(() => {
    let live = true;
    api.reviewSettings().then(
      (s) => live && setAi(s.ai),
      () => live && setAi(false),
    );
    return () => {
      live = false;
    };
  }, []);

  // The plan's state: read on load and after a new head, polled every 2.5 s while it runs.
  const [poll, setPoll] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: headSha re-reads, poll chains the next read.
  useEffect(() => {
    if (!ai || !headSha) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    api.reviewPlan(id, uncommittedRef.current).then(
      (s) => {
        if (!live) return;
        setState(s);
        if (s.status === "running") timer = setTimeout(() => setPoll((n) => n + 1), PLAN_POLL_MS);
      },
      () => {
        // A failed read says nothing about the plan; a running job is read again.
        if (live && stateRef.current?.status === "running") {
          timer = setTimeout(() => setPoll((n) => n + 1), PLAN_POLL_MS);
        }
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, ai, headSha, poll]);
  const stateRef = useRef(state);
  stateRef.current = state;

  const suggest = useCallback(
    (force: boolean) => {
      setRequestError(null);
      switchWhenReady.current = true;
      api.startReviewPlan(id, force, uncommittedRef.current).then(
        (s) => {
          setState(s);
          setPoll((n) => n + 1);
        },
        (e) => {
          switchWhenReady.current = false;
          setRequestError(message(e));
        },
      );
    },
    [id],
  );

  const topics = ai && state?.plan ? state.plan.topics : null;
  const groups = useMemo(
    () => (files && topics ? groupByPlan(files, topics) : null),
    [files, topics],
  );
  const planned = groups !== null && groups.topics.length > 0;

  // Suggest (or Redo, Update) switches the list to the plan once it is ready.
  const ready = state?.status === "ready" && planned;
  const readyAt = state?.plan?.createdAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a plan becomes ready.
  useEffect(() => {
    if (!ready || !switchWhenReady.current) return;
    switchWhenReady.current = false;
    onSettings({ groupBy: "plan" });
  }, [ready, readyAt]);

  const shown = settings.groupBy === "plan" && planned;
  const count = groups?.topics.length ?? 0;
  // A plan with fewer topics than the picker's choice (after a Redo) shows all.
  const topicNow = topic !== null && topic < count ? topic : null;

  const onTopic = useCallback(
    (index: number | null) => {
      setTopic(index);
      if (index === null || !groups) return;
      const list = groups.topics[index]?.files ?? [];
      const first = list.find((f) => !isViewed(f, viewed)) ?? list[0];
      if (first) select(first.path);
    },
    [groups, viewed, select],
  );

  // The picker follows the open file: when j, k or v lands in another topic, the picker moves.
  const topicRef = useRef(topicNow);
  topicRef.current = topicNow;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of the open file moves the picker.
  useEffect(() => {
    const g = groupsRef.current;
    if (!g || !selectedPath || topicRef.current === null) return;
    const at = topicIndexOf(g, selectedPath);
    if (at !== topicRef.current) setTopic(at);
  }, [selectedPath]);

  const effective: ViewSettings =
    settings.groupBy === "plan" && !planned ? { ...settings, groupBy: "type" } : settings;

  return {
    settings: effective,
    view: {
      bar: ai ? (
        <PlanBar
          state={state}
          shown={shown}
          requestError={requestError}
          onSuggest={suggest}
          onShow={() => onSettings({ groupBy: "plan" })}
        />
      ) : null,
      topics: planned ? (topics as PlanTopic[]) : null,
      topic: topicNow,
      onTopic,
    },
  };
}
