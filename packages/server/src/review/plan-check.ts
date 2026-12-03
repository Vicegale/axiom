import { z } from "zod";
import { PLAN_TITLE_MAX } from "./plan-prompt.js";

export interface PlanTopic {
  title: string;
  paths: string[];
}

export interface PlanAdjustments {
  /** Paths the model named that are not files of the PR. */
  invented: string[];
  /** Paths the model put in more than one topic (or twice in one). */
  repeated: string[];
  /** Topics left with no real file. */
  emptyTopics: number;
  /** Files the model left out; they went into the last "Other changes" topic. */
  leftOut: string[];
  /** Titles cut to 80 characters. */
  titlesCut: number;
}

export interface CheckedPlan {
  topics: PlanTopic[];
  adjustments: PlanAdjustments;
}

const reply = z.object({
  topics: z.array(z.object({ title: z.string(), paths: z.array(z.string()) })),
});

export const OTHER_CHANGES = "Other changes";

/** The most topics a plan may have: min(files, max(5, ceil(files / 3))). */
export const maxTopics = (files: number): number =>
  Math.min(files, Math.max(5, Math.ceil(files / 3)));

/**
 * Checks the model's reply against the PR's real (non-lock) files, in reading order (Baton 7.3).
 * Throws with the reason when the plan can't be used.
 */
export function checkPlan(raw: unknown, realPaths: readonly string[]): CheckedPlan {
  const parsed = reply.safeParse(raw);
  if (!parsed.success) throw new Error("The plan was not in the expected shape.");
  if (parsed.data.topics.length === 0) throw new Error("The plan has no topics.");

  const real = new Set(realPaths);
  const seen = new Set<string>();
  const adj: PlanAdjustments = {
    invented: [],
    repeated: [],
    emptyTopics: 0,
    leftOut: [],
    titlesCut: 0,
  };
  const topics: PlanTopic[] = [];
  for (const t of parsed.data.topics) {
    const paths: string[] = [];
    for (const p of t.paths) {
      if (!real.has(p)) adj.invented.push(p);
      else if (seen.has(p)) adj.repeated.push(p);
      else {
        seen.add(p);
        paths.push(p);
      }
    }
    if (paths.length === 0) {
      adj.emptyTopics++;
      continue;
    }
    let title = t.title.trim().replace(/\s+/g, " ") || `Topic ${topics.length + 1}`;
    if (title.length > PLAN_TITLE_MAX) {
      title = title.slice(0, PLAN_TITLE_MAX);
      adj.titlesCut++;
    }
    topics.push({ title, paths });
  }
  if (seen.size === 0) throw new Error("The plan names none of the PR's files.");
  const cap = maxTopics(realPaths.length);
  if (topics.length > cap) {
    throw new Error(`The plan has too many topics (${topics.length}; at most ${cap}).`);
  }
  adj.leftOut = realPaths.filter((p) => !seen.has(p));
  if (adj.leftOut.length) topics.push({ title: OTHER_CHANGES, paths: adj.leftOut });
  return { topics, adjustments: adj };
}
