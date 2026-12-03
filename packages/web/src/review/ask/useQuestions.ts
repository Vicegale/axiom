import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import type { AskOptions } from "../plan/types";
import type { AskBody, ReviewQuestion } from "./types";

export const QUESTION_POLL_MS = 3000;

export interface QuestionsState {
  options: AskOptions;
  questions: ReviewQuestion[];
  /** Asks, adds the running turn to the page and starts polling; rejects with the server's message. */
  send: (body: AskBody) => Promise<void>;
}

/**
 * The page's questions (spec 10, Ask about lines). Null while the settings are unknown and when AI
 * is off: the ask box is hidden entirely. Polls every 3 s while a turn runs.
 */
export function useQuestions(id: string, uncommitted = false): QuestionsState | null {
  const [options, setOptions] = useState<AskOptions | null>(null);
  const [questions, setQuestions] = useState<ReviewQuestion[]>([]);
  const [poll, setPoll] = useState(0);
  const running = useRef(false);

  useEffect(() => {
    let live = true;
    api.reviewSettings().then(
      (s) => live && setOptions(s.ai && s.ask ? s.ask : null),
      () => live && setOptions(null),
    );
    return () => {
      live = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `poll` chains the next read.
  useEffect(() => {
    if (!options) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      timer = setTimeout(() => setPoll((n) => n + 1), QUESTION_POLL_MS);
    };
    api.reviewQuestions(id).then(
      (list) => {
        if (!live) return;
        setQuestions(list);
        running.current = list.some((q) => q.status === "running");
        if (running.current) again();
      },
      () => {
        // A failed read says nothing about the turns; a running one is read again.
        if (live && running.current) again();
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, options, poll]);

  const send = useCallback(
    async (body: AskBody) => {
      // A new thread of a local review says whether the page shows uncommitted changes (a follow-up keeps its thread's).
      const asked =
        uncommitted && body.threadId === undefined ? { ...body, uncommitted: true } : body;
      const q = await api.askReview(id, asked);
      running.current = true;
      setQuestions((prev) => [...prev.filter((p) => p.id !== q.id), q]);
      setPoll((n) => n + 1);
    },
    [id, uncommitted],
  );

  return useMemo(() => (options ? { options, questions, send } : null), [options, questions, send]);
}
