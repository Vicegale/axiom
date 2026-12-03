import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { ViewedMap } from "./list/model";
import type { ReviewData, ReviewFile, ReviewViewName, ViewedMark } from "./types";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ReviewLoad {
  data: ReviewData | null;
  /** The first load failed: nothing to show but the error. */
  error: string | null;
  /** A later reload failed: the page keeps what it has. */
  reloadError: string | null;
  loading: boolean;
  reload: () => void;
}

/** GET /api/review/:id. A reload keeps the old page on screen until the new one arrives. */
export function useReviewData(id: string, view: ReviewViewName): ReviewLoad {
  const [data, setData] = useState<ReviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const has = useRef(false);
  has.current = data !== null;

  const load = useCallback(() => {
    const mine = ++seq.current;
    setLoading(true);
    api.review(id, view).then(
      (d) => {
        if (mine !== seq.current) return;
        setData(d);
        setError(null);
        setReloadError(null);
        setLoading(false);
      },
      (e) => {
        if (mine !== seq.current) return;
        if (has.current) setReloadError(message(e));
        else setError(message(e));
        setLoading(false);
      },
    );
  }, [id, view]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new PR or view starts from nothing.
  useEffect(() => {
    setData(null);
    setError(null);
    setReloadError(null);
    load();
    return () => {
      seq.current++;
    };
  }, [id, view]);

  return { data, error, reloadError, loading, reload: load };
}

export const NEW_COMMITS_EVERY_MS = 60_000;

/** True once the PR's head differs from the one the page loaded; checked every 60 s while visible. */
export function useNewCommits(id: string, headSha: string | undefined): boolean {
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    setMoved(false);
    if (!headSha) return;
    let live = true;
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      api.reviewHead(id).then(
        (h) => {
          if (live && h.headSha !== headSha) setMoved(true);
        },
        () => {
          // A failed check says nothing about the head; try again next time.
        },
      );
    };
    const timer = setInterval(tick, NEW_COMMITS_EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [id, headSha]);
  return moved;
}

export interface ViewedState {
  marks: ViewedMap;
  /** The first load has finished (successfully or not). */
  ready: boolean;
  toggle: (files: ReviewFile[], viewed: boolean) => void;
}

/**
 * The viewed ticks. A tick shows at once and is saved; if the save fails it is rolled back and
 * `onError` shows why (spec 10, Viewed marks).
 */
export function useViewed(
  id: string,
  refresh: unknown,
  onError: (message: string | null) => void,
): ViewedState {
  const [marks, setMarks] = useState<ReadonlyMap<string, string>>(new Map());
  const [ready, setReady] = useState(false);
  const current = useRef(marks);
  current.current = marks;
  const errorRef = useRef(onError);
  errorRef.current = onError;

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh re-reads after a reload.
  useEffect(() => {
    let live = true;
    api.reviewViewed(id).then(
      (list: ViewedMark[]) => {
        if (!live) return;
        setMarks(new Map(list.map((m) => [m.path, m.contentKey])));
        setReady(true);
      },
      (e) => {
        if (!live) return;
        setReady(true);
        errorRef.current(`Could not load the viewed marks: ${message(e)}`);
      },
    );
    return () => {
      live = false;
    };
  }, [id, refresh]);

  const toggle = useCallback(
    (files: ReviewFile[], viewed: boolean) => {
      if (files.length === 0) return;
      const before = new Map<string, string | undefined>();
      const next = new Map(current.current);
      for (const f of files) {
        before.set(f.path, next.get(f.path));
        if (viewed) next.set(f.path, f.contentKey);
        else next.delete(f.path);
      }
      errorRef.current(null);
      setMarks(next);
      api
        .setReviewViewed(
          id,
          viewed,
          files.map((f) => ({ path: f.path, contentKey: f.contentKey })),
        )
        .catch((e) => {
          // Put back what was there, unless a later click has already changed that file again.
          setMarks((now) => {
            const back = new Map(now);
            for (const f of files) {
              const mine = viewed ? f.contentKey : undefined;
              if (back.get(f.path) !== mine) continue;
              const prev = before.get(f.path);
              if (prev === undefined) back.delete(f.path);
              else back.set(f.path, prev);
            }
            return back;
          });
          errorRef.current(`Could not save the viewed marks: ${message(e)}`);
        });
    },
    [id],
  );

  return { marks, ready, toggle };
}
