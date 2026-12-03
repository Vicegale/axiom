import type { DatabaseSync } from "node:sqlite";
import { AxiomError, type ReviewSettings, type ReviewTarget } from "@axiom/core";
import { runReviewCall } from "./claude-call.js";
import { type CheckedPlan, checkPlan, type PlanAdjustments, type PlanTopic } from "./plan-check.js";
import { buildPlanPrompt, PLAN_SCHEMA, planSystemPrompt } from "./plan-prompt.js";
import type { ReviewCallQueue } from "./queue.js";
import type { ReviewDiff, ReviewFile, ReviewService } from "./service.js";

/** A stored reading plan (one per PR and head). */
export interface StoredPlan {
  headSha: string;
  topics: PlanTopic[];
  adjustments: PlanAdjustments;
  model: string | null;
  durationMs: number | null;
  createdAt: string;
}

export type PlanStatus = "none" | "running" | "ready" | "failed";

/** What GET and POST `/api/review/:id/plan` return. */
export interface PlanState {
  status: PlanStatus;
  plan: StoredPlan | null;
  /** The plan was made for an older head than the current one. */
  stale: boolean;
  error: string | null;
  startedAt: string | null;
  /** The model that made the plan, or the one making it now. */
  model: string | null;
  /** AI is on in Settings. */
  enabled: boolean;
}

interface Job {
  headSha: string;
  startedAt: string;
  model: string;
}

interface Failure {
  headSha: string;
  error: string;
}

interface PlanRow {
  head_sha: string;
  plan: string;
  adjustments: string | null;
  model: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface ReviewPlansOptions {
  db: DatabaseSync;
  now: () => Date;
  service: ReviewService;
  queue: ReviewCallQueue;
  settings: () => ReviewSettings;
  claudeCli: () => string;
  env?: NodeJS.ProcessEnv;
}

const isLock = (f: ReviewFile) => f.role === "lock";

/** The reading plan: one job per PR at a time, one stored plan per (PR, head). */
export class ReviewPlans {
  /** Running jobs and held failures live in memory (spec 10, Storage). */
  private readonly jobs = new Map<string, Job>();
  private readonly failures = new Map<string, Failure>();
  /** Test hook: resolves when no job is running. */
  private idle: Promise<void> = Promise.resolve();

  constructor(private readonly o: ReviewPlansOptions) {}

  /** Waits for the jobs running now (tests). */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  private row(prId: string, head: string): PlanRow | undefined {
    return this.o.db
      .prepare(
        "SELECT head_sha, plan, adjustments, model, duration_ms, created_at FROM review_plan WHERE pr_id = ? AND head_sha = ? AND status = 'ready'",
      )
      .get(prId, head) as PlanRow | undefined;
  }

  private newest(prId: string): PlanRow | undefined {
    return this.o.db
      .prepare(
        "SELECT head_sha, plan, adjustments, model, duration_ms, created_at FROM review_plan WHERE pr_id = ? AND status = 'ready' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(prId) as PlanRow | undefined;
  }

  private stored(r: PlanRow): StoredPlan {
    const parsed = JSON.parse(r.plan) as { topics: PlanTopic[] };
    return {
      headSha: r.head_sha,
      topics: parsed.topics,
      adjustments: r.adjustments ? (JSON.parse(r.adjustments) as PlanAdjustments) : emptyAdj(),
      model: r.model,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
    };
  }

  /** The current head is the head of the newest stored diff: the commit the page last showed. */
  private currentHead(t: ReviewTarget, uncommitted: boolean): string | null {
    // A local review's diff is not stored: the page's last read of it (with this switch) stands in.
    if (t.platform === "local") return this.o.service.shownHead(t.id, uncommitted);
    return this.o.service.latestDiff(t.id)?.headSha ?? null;
  }

  state(t: ReviewTarget, uncommitted = false): PlanState {
    const enabled = this.o.settings().ai;
    const none: PlanState = {
      status: "none",
      plan: null,
      stale: false,
      error: null,
      startedAt: null,
      model: null,
      enabled,
    };
    if (!enabled) return none;
    const head = this.currentHead(t, uncommitted);
    const forHead = head ? this.row(t.id, head) : undefined;
    const row = forHead ?? this.newest(t.id);
    const plan = row ? this.stored(row) : null;
    const stale = plan !== null && plan.headSha !== head;
    const job = this.jobs.get(t.id);
    const failure = this.failures.get(t.id);
    const base = { plan, stale, model: plan?.model ?? null, enabled };
    if (job) {
      return {
        ...base,
        status: "running",
        error: null,
        startedAt: job.startedAt,
        model: job.model,
      };
    }
    if (failure && failure.headSha === head) {
      return { ...base, status: "failed", error: failure.error, startedAt: null };
    }
    if (plan) return { ...base, status: "ready", error: null, startedAt: null };
    return none;
  }

  /**
   * Starts a plan job unless one is running or (without `force`) the current head already has a
   * plan. Returns the state; the job runs on its own.
   */
  async start(t: ReviewTarget, force: boolean, uncommitted = false): Promise<PlanState> {
    if (!this.o.settings().ai) throw new AxiomError("conflict", "AI is off here");
    const running = this.jobs.get(t.id);
    if (running) return this.state(t, uncommitted);

    // The diff the page last showed, so the plan matches what the owner sees; read one first when
    // this PR was never opened. A local review has no stored diff: the page's last read of it with
    // the same "uncommitted" switch (the head is then the snapshot commit), else one now.
    let details: { title: string; headBranch: string; baseBranch: string };
    let diff: ReviewDiff;
    let repoName = t.platform === "local" ? "" : t.project;
    let hasUncommitted = false;
    if (t.platform === "local") {
      const view = await this.o.service.localView(t, uncommitted);
      details = { title: "", headBranch: view.pr.branch, baseBranch: view.pr.base };
      diff = view.diff;
      repoName = view.pr.repoName;
      hasUncommitted = view.pr.uncommitted.on && view.pr.uncommitted.hasChanges;
    } else {
      details = await this.o.service.call(t, (p) => p.details());
      diff = this.o.service.latestDiff(t.id) ?? (await this.o.service.read(t, "effective")).diff;
    }
    const files = diff.files.filter((f) => !isLock(f));
    if (files.length === 0) throw new AxiomError("conflict", "Nothing to plan");

    // The awaits above let another request start a job meanwhile.
    if (this.jobs.has(t.id)) return this.state(t, uncommitted);
    const held = this.failures.get(t.id);
    if (!force && this.row(t.id, diff.headSha) && !(held && held.headSha === diff.headSha)) {
      return this.state(t, uncommitted);
    }

    const settings = this.o.settings();
    const job: Job = {
      headSha: diff.headSha,
      startedAt: this.o.now().toISOString(),
      model: settings.plan.model,
    };
    this.jobs.set(t.id, job);
    const prompt = buildPlanPrompt({
      repo: repoName,
      number: t.platform === "local" ? 0 : t.number,
      title: details.title,
      headBranch: details.headBranch,
      baseBranch: details.baseBranch,
      files,
      ...(t.platform === "local" ? { local: { uncommitted: hasUncommitted } } : {}),
    });
    const run = this.run(t.id, job, files, prompt, settings, t.platform === "local").finally(() => {
      this.jobs.delete(t.id);
    });
    this.idle = Promise.all([this.idle, run.catch(() => {})]).then(() => {});
    return this.state(t, uncommitted);
  }

  private async run(
    prId: string,
    job: Job,
    files: ReviewFile[],
    prompt: string,
    settings: ReviewSettings,
    local: boolean,
  ): Promise<void> {
    const began = Date.now();
    try {
      const result = await this.o.queue.run(() =>
        runReviewCall({
          cli: this.o.claudeCli(),
          model: settings.plan.model,
          effort: settings.plan.effort,
          prompt,
          systemPrompt: planSystemPrompt(local),
          schema: PLAN_SCHEMA,
          timeoutMs: settings.timeoutMin * 60_000,
          env: this.o.env,
        }),
      );
      const checked: CheckedPlan = checkPlan(
        result.data,
        files.map((f) => f.path),
      );
      this.o.db
        .prepare(
          `INSERT OR REPLACE INTO review_plan
             (pr_id, head_sha, status, plan, adjustments, error, model, cost_usd, input_tokens,
              output_tokens, cache_read_tokens, cache_creation_tokens, duration_ms, created_at)
           VALUES (?, ?, 'ready', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          prId,
          job.headSha,
          JSON.stringify({ topics: checked.topics }),
          JSON.stringify(checked.adjustments),
          result.model,
          result.costUsd,
          result.usage.inputTokens,
          result.usage.outputTokens,
          result.usage.cacheReadTokens,
          result.usage.cacheCreationTokens,
          Date.now() - began,
          this.o.now().toISOString(),
        );
      this.failures.delete(prId);
    } catch (e) {
      this.failures.set(prId, {
        headSha: job.headSha,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

function emptyAdj(): PlanAdjustments {
  return { invented: [], repeated: [], emptyTopics: 0, leftOut: [], titlesCut: 0 };
}
