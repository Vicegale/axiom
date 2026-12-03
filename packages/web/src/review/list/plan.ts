/** The file list's By reading plan grouping (Baton 7.2): pure, so it is easy to test. */
import type { FileKind } from "../lib/families";
import type { PlanTopic } from "../plan/types";
import type { ReviewFile } from "../types";
import { isLock } from "./model";

export type SectionKind = "code" | "test" | "documentation" | "configuration" | "other";

/** The sub-headings inside a topic, after its code. */
export const SECTION_LABELS: Record<Exclude<SectionKind, "code">, string> = {
  test: "Tests",
  documentation: "Documentation",
  configuration: "Configuration",
  other: "Other",
};
const SECTION_ORDER: SectionKind[] = ["code", "test", "documentation", "configuration", "other"];

export const sectionOf = (role: FileKind): SectionKind =>
  role === "test" || role === "documentation" || role === "configuration" || role === "other"
    ? role
    : "code";

export interface PlanSection {
  kind: SectionKind;
  /** Null for the code, which has no sub-heading. */
  label: string | null;
  files: ReviewFile[];
}

export interface TopicGroup {
  /** Position in the plan, from 0. */
  index: number;
  title: string;
  sections: PlanSection[];
  /** The topic's files in the order the list shows them. */
  files: ReviewFile[];
}

export interface PlanGroups {
  topics: TopicGroup[];
  /** Files the PR gained after the plan was made. */
  extra: ReviewFile[];
  /** Lock files: last, not counted. */
  locks: ReviewFile[];
}

/**
 * The plan's topics in order, each with its code first and then Tests, Documentation,
 * Configuration and Other (each in the plan's order). A path the PR no longer has is skipped and
 * a topic left with no file is dropped.
 */
export function groupByPlan(
  files: readonly ReviewFile[],
  topics: readonly PlanTopic[],
): PlanGroups {
  const byPath = new Map(files.filter((f) => !isLock(f)).map((f) => [f.path, f]));
  const placed = new Set<string>();
  const out: TopicGroup[] = [];
  for (const t of topics) {
    const own: ReviewFile[] = [];
    for (const p of t.paths) {
      const f = byPath.get(p);
      if (f && !placed.has(p)) {
        placed.add(p);
        own.push(f);
      }
    }
    if (own.length === 0) continue;
    const sections = SECTION_ORDER.map(
      (kind): PlanSection => ({
        kind,
        label: kind === "code" ? null : SECTION_LABELS[kind],
        files: own.filter((f) => sectionOf(f.role) === kind),
      }),
    ).filter((s) => s.files.length > 0);
    out.push({
      index: out.length,
      title: t.title,
      sections,
      files: sections.flatMap((s) => s.files),
    });
  }
  return {
    topics: out,
    extra: files.filter((f) => !isLock(f) && !placed.has(f.path)),
    locks: files.filter(isLock),
  };
}

/** Every file in the order By reading plan shows them. */
export const planOrder = (g: PlanGroups): ReviewFile[] => [
  ...g.topics.flatMap((t) => t.files),
  ...g.extra,
  ...g.locks,
];

/** The topic a file sits in; null for a file the plan does not have (and for lock files). */
export function topicIndexOf(g: PlanGroups, path: string): number | null {
  return g.topics.find((t) => t.files.some((f) => f.path === path))?.index ?? null;
}
