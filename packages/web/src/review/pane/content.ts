/** File text and its highlighting, cached in memory per `sha:path` for the visit (ADR 0008). */
import { useCallback, useEffect, useState } from "react";
import { type LineToken, splitLines } from "../diff";
import { highlightLines } from "./highlight";
import { type LangId, langOf } from "./langs";

export type TextResult =
  | { kind: "text"; lines: string[] }
  | { kind: "missing" }
  | { kind: "too-large" };

const texts = new Map<string, Promise<TextResult>>();
const marks = new Map<string, Promise<LineToken[][] | null>>();

async function fetchText(
  id: string,
  path: string,
  sha: string,
  uncommitted: boolean,
): Promise<TextResult> {
  const res = await fetch(
    `/api/review/${encodeURIComponent(id)}/content?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(sha)}${uncommitted ? "&uncommitted=1" : ""}`,
  );
  if (res.status === 404) return { kind: "missing" };
  if (res.status === 413) return { kind: "too-large" };
  if (!res.ok) {
    let message = `Could not load ${path} (${res.status})`;
    try {
      const j = (await res.json()) as { error?: { message?: string } };
      if (j.error?.message) message = j.error.message;
    } catch {}
    throw new Error(message);
  }
  return { kind: "text", lines: splitLines(await res.text()) };
}

/** The file's text at a commit. Successes are kept for the visit; a failure is retried next time. */
export function loadText(
  id: string,
  path: string,
  sha: string,
  uncommitted = false,
): Promise<TextResult> {
  const key = `${sha}:${path}`;
  let p = texts.get(key);
  if (!p) {
    p = fetchText(id, path, sha, uncommitted);
    texts.set(key, p);
    p.catch(() => texts.delete(key));
  }
  return p;
}

/** Tokens for the file's lines; null when the type has no grammar or the highlighter fails. */
export function loadTokens(
  sha: string,
  path: string,
  lines: readonly string[],
  lang: LangId | null,
): Promise<LineToken[][] | null> {
  if (!lang) return Promise.resolve(null);
  const key = `${sha}:${path}`;
  let p = marks.get(key);
  if (!p) {
    p = highlightLines(lines, lang).catch(() => null);
    marks.set(key, p);
  }
  return p;
}

/** Forget everything (tests). */
export function clearContentCache(): void {
  texts.clear();
  marks.clear();
}

export interface FileText {
  state: "idle" | "loading" | "ready" | "missing" | "too-large" | "error";
  lines?: string[];
  /** Per line; null when the type has no grammar or highlighting failed; undefined until known. */
  tokens?: LineToken[][] | null;
  error?: string;
  retry: () => void;
}

/** Loads a file's text (when `enabled`), then its tokens. */
export function useFileText(
  id: string,
  path: string,
  sha: string,
  enabled: boolean,
  uncommitted = false,
): FileText {
  const [attempt, setAttempt] = useState(0);
  const [value, setValue] = useState<Omit<FileText, "retry">>({ state: "idle" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the load (Retry).
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setValue({ state: "loading" });
    loadText(id, path, sha, uncommitted).then(
      (r) => {
        if (!live) return;
        if (r.kind !== "text") return setValue({ state: r.kind });
        setValue({ state: "ready", lines: r.lines });
        void loadTokens(sha, path, r.lines, langOf(path)).then((tokens) => {
          if (live) setValue({ state: "ready", lines: r.lines, tokens });
        });
      },
      (e) => {
        if (live) setValue({ state: "error", error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [id, path, sha, enabled, uncommitted, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...value, retry };
}
