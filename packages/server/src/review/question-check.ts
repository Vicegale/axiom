import { isFileInside } from "./checkouts.js";
import { MAX_ANSWER_CHARS, MAX_CITATIONS, MAX_RANGE_LINES } from "./question-prompt.js";

export interface Citation {
  path: string;
  start: number;
  end: number;
}

export interface CheckedAnswer {
  answer: string;
  citations: Citation[];
  /** Citations dropped: not a real file, repeated, over the cap. */
  dropped: number;
}

/**
 * Checks the model's reply (Baton 9.2): an answer of at most 12,000 characters; citations kept
 * once each, only for real files inside the checkout, at most 8, each spanning at most 400 lines
 * (a longer span is cut to its first 400).
 */
export function checkAnswer(data: unknown, checkoutRoot: string): CheckedAnswer {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("the reply is not a JSON object");
  }
  const o = data as { answer?: unknown; citations?: unknown };
  if (typeof o.answer !== "string" || o.answer.trim() === "") {
    throw new Error("the reply has no answer");
  }
  if (o.answer.length > MAX_ANSWER_CHARS) {
    throw new Error(`the answer is over ${MAX_ANSWER_CHARS.toLocaleString("en-US")} characters`);
  }
  const raw = Array.isArray(o.citations) ? o.citations : [];
  const kept: Citation[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const c of raw) {
    const r = (c ?? {}) as Record<string, unknown>;
    const path = typeof r.path === "string" ? r.path.replace(/^\.\//, "") : "";
    const start = typeof r.start === "number" ? Math.trunc(r.start) : Number.NaN;
    let end = typeof r.end === "number" ? Math.trunc(r.end) : Number.NaN;
    if (!path || !Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
      dropped++;
      continue;
    }
    if (end - start + 1 > MAX_RANGE_LINES) end = start + MAX_RANGE_LINES - 1;
    const key = `${path}:${start}-${end}`;
    if (seen.has(key) || kept.length >= MAX_CITATIONS || !isFileInside(checkoutRoot, path)) {
      dropped++;
      continue;
    }
    seen.add(key);
    kept.push({ path, start, end });
  }
  return { answer: o.answer, citations: kept, dropped };
}
