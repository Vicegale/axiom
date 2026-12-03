/** What /api/review/settings and /api/review/:id/plan return (packages/server/src/review/plan.ts). */
export interface PlanTopic {
  title: string;
  paths: string[];
}

export interface PlanAdjustments {
  invented: string[];
  repeated: string[];
  emptyTopics: number;
  leftOut: string[];
  titlesCut: number;
}

export interface StoredPlan {
  headSha: string;
  topics: PlanTopic[];
  adjustments: PlanAdjustments;
  model: string | null;
  durationMs: number | null;
  createdAt: string;
}

export type PlanStatus = "none" | "running" | "ready" | "failed";

export interface PlanState {
  status: PlanStatus;
  plan: StoredPlan | null;
  /** Made for an older head than the current one. */
  stale: boolean;
  error: string | null;
  startedAt: string | null;
  model: string | null;
  enabled: boolean;
}

export interface AskOptions {
  tools: ("claude-code" | "t3")[];
  claudeCode: { models: string[]; efforts: string[] };
  t3: { instances: string[]; models: string[]; efforts: string[] };
  default: { tool: "claude-code" | "t3"; model: string; effort: string };
}

export interface ReviewSettingsView {
  ai: boolean;
  plan: { model: string; effort: string };
  timeoutMs: number;
  /** What the ask box offers (spec 10, Picking who answers). */
  ask?: AskOptions;
}
