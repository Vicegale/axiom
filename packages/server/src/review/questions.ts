import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AxiomError, EFFORT_LEVELS, type ReviewSettings, type ReviewTarget } from "@axiom/core";
import type { T3Project } from "../providers/t3/reader.js";
import type { RepoCheckouts } from "./checkouts.js";
import { runReviewCall } from "./claude-call.js";
import type { LocalCopies } from "./local-copies.js";
import { type Citation, checkAnswer } from "./question-check.js";
import {
  ANSWER_SCHEMA,
  buildQuestionPrompt,
  buildT3FollowUp,
  type HistoryTurn,
  type LocalFolder,
  MAX_HISTORY_TURNS,
  MAX_QUESTION_CHARS,
  MAX_RANGE_LINES,
  MAX_TURNS,
  type PatchLine,
  patchLines,
  questionSystemPrompt,
  type Side,
  t3Rules,
} from "./question-prompt.js";
import type { ReviewCallQueue } from "./queue.js";
import type { ReviewDiff, ReviewFile, ReviewService } from "./service.js";
import { ensureT3Project, runT3Call } from "./t3-call.js";

/** The T3 provider instances the ask box offers (the Desk composer's: Claude models go through `claudeAgent`). */
export const T3_INSTANCES = ["claudeAgent"] as const;
/** The name of the one T3 project Axiom registers for its review checkouts. */
export const T3_PROJECT_TITLE = "Axiom review checkouts";
export const RESTART_MESSAGE = "Axiom restarted before the answer came";

export type QuestionTool = "claude-code" | "t3";
export type QuestionStatus = "running" | "done" | "failed";

/** What the API returns for one question (one turn of a thread). */
export interface Question {
  id: string;
  threadId: string;
  prId: string;
  headSha: string;
  path: string;
  side: Side;
  start: number;
  end: number;
  question: string;
  status: QuestionStatus;
  answer: string | null;
  citations: Citation[];
  tool: QuestionTool | null;
  model: string | null;
  effort: string | null;
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
  /** The T3 thread this turn lives in (T3 turns only). */
  t3ThreadId: string | null;
  /** `t3code://` link to that thread, when T3's environment is known. */
  t3Url: string | null;
  /** The clean-check found the checkout changed after this T3 turn, and reset it. */
  checkoutReset: boolean;
  /** Local reviews: asked with the worktree's uncommitted changes shown (the thread's folder choice). */
  uncommitted: boolean;
}

interface Row {
  id: string;
  pr_id: string;
  head_sha: string;
  path: string;
  side: Side;
  start_line: number;
  end_line: number;
  thread_id: string;
  question: string;
  status: QuestionStatus;
  answer: string | null;
  citations: string | null;
  runtime: QuestionTool | null;
  model: string | null;
  effort: string | null;
  cost_usd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_creation_tokens: number | null;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
  t3_thread_id: string | null;
  checkout_reset: number;
  uncommitted: number;
}

export interface AskInput {
  /** A new thread: where the lines are. */
  path?: string;
  side?: Side;
  start?: number;
  end?: number;
  /** A follow-up: the thread's id (its first question's id). */
  threadId?: string;
  question: string;
  tool: QuestionTool;
  model: string;
  effort: string;
  /** Local reviews: the page shows the worktree's uncommitted changes (a new thread; a follow-up keeps its thread's). */
  uncommitted?: boolean;
}

export interface ReviewQuestionsOptions {
  db: DatabaseSync;
  now: () => Date;
  service: ReviewService;
  queue: ReviewCallQueue;
  checkouts: RepoCheckouts;
  /** Throwaway copies for local reviews (`review/repos/local/...`). */
  copies: LocalCopies;
  settings: () => ReviewSettings;
  claudeCli: () => string;
  t3Cli: () => string;
  /** The live T3 projects; throws when T3 cannot be read. */
  t3Projects?: () => T3Project[];
  /** The instance T3 accepts in a project for the one asked for; `null` when none is on. */
  t3Instance?: (projectId: string | null, requested: string) => string | null;
  /** The `t3code://` link of a T3 thread. */
  t3Link?: (threadId: string) => string | null;
  env?: NodeJS.ProcessEnv;
}

/** Where a turn runs: a PR's checkout, or for a local review the owner's worktree or a copy (Decision 15). */
type Where =
  | { kind: "remote" }
  | { kind: "local"; repo: string; folder: LocalFolder; worktree: string | null };

interface LocalAsk {
  repoName: string;
  worktree: string | null;
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/;
const COLUMNS = `id, pr_id, head_sha, path, side, start_line, end_line, thread_id, question, status, answer,
  citations, runtime, model, effort, cost_usd, input_tokens, output_tokens, cache_read_tokens,
  cache_creation_tokens, started_at, finished_at, duration_ms, error, created_at, t3_thread_id, checkout_reset, uncommitted`;

const lineLabel = (start: number, end: number) => (start === end ? `${start}` : `${start}-${end}`);

/** Questions about selected lines (spec 10, Ask about lines; ADR 0009). */
export class ReviewQuestions {
  private idle: Promise<void> = Promise.resolve();
  private t3Project: string | null = null;

  constructor(private readonly o: ReviewQuestionsOptions) {
    // Running questions belong to a process that no longer exists.
    const now = o.now().toISOString();
    o.db
      .prepare(
        "UPDATE review_question SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'",
      )
      .run(RESTART_MESSAGE, now);
  }

  /** Waits for the turns running now (tests). */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  private toQuestion(r: Row): Question {
    let citations: Citation[] = [];
    try {
      if (r.citations) citations = JSON.parse(r.citations) as Citation[];
    } catch {}
    return {
      id: r.id,
      threadId: r.thread_id,
      prId: r.pr_id,
      headSha: r.head_sha,
      path: r.path,
      side: r.side,
      start: r.start_line,
      end: r.end_line,
      question: r.question,
      status: r.status,
      answer: r.answer,
      citations,
      tool: r.runtime,
      model: r.model,
      effort: r.effort,
      costUsd: r.cost_usd,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cacheReadTokens: r.cache_read_tokens,
      cacheCreationTokens: r.cache_creation_tokens,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      durationMs: r.duration_ms,
      error: r.error,
      createdAt: r.created_at,
      t3ThreadId: r.t3_thread_id,
      t3Url: r.t3_thread_id ? (this.o.t3Link?.(r.t3_thread_id) ?? null) : null,
      checkoutReset: r.checkout_reset === 1,
      uncommitted: r.uncommitted === 1,
    };
  }

  private row(id: string): Row | undefined {
    return this.o.db.prepare(`SELECT ${COLUMNS} FROM review_question WHERE id = ?`).get(id) as
      | Row
      | undefined;
  }

  /** Every question of the PR, oldest first. */
  list(prId: string): Question[] {
    return (
      this.o.db
        .prepare(
          `SELECT ${COLUMNS} FROM review_question WHERE pr_id = ? ORDER BY created_at, rowid`,
        )
        .all(prId) as unknown as Row[]
    ).map((r) => this.toQuestion(r));
  }

  /** The last answered turns of a thread, oldest first. */
  private history(threadId: string): HistoryTurn[] {
    const rows = this.o.db
      .prepare(
        "SELECT question, answer FROM review_question WHERE thread_id = ? AND status = 'done' AND answer IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT ?",
      )
      .all(threadId, MAX_HISTORY_TURNS) as unknown as Array<{ question: string; answer: string }>;
    return rows.reverse().map((r) => ({ question: r.question, answer: r.answer }));
  }

  /**
   * The selected lines, from the stored patch (never from the browser). Lines outside the patch
   * (the page can show unchanged lines around a hunk) come from the file at the same commit.
   */
  private async selectedLines(
    t: ReviewTarget,
    diff: ReviewDiff,
    file: ReviewFile,
    side: Side,
    start: number,
    end: number,
  ): Promise<PatchLine[]> {
    const fromPatch = patchLines(file.patch, side);
    let text: string[] | null | undefined;
    const out: PatchLine[] = [];
    for (let no = start; no <= end; no++) {
      let line = fromPatch.get(no);
      if (line === undefined) {
        if (text === undefined) {
          const path = side === "old" ? (file.previousPath ?? file.path) : file.path;
          const sha = side === "old" ? (diff.effectiveBase ?? diff.baseSha) : diff.headSha;
          const body = await this.o.service.content(t, path, sha);
          text = body === null ? null : body.split("\n");
          if (text && text[text.length - 1] === "") text.pop();
        }
        line = text?.[no - 1]?.replace(/\r$/, "");
      }
      if (line === undefined) {
        throw new AxiomError(
          "validation",
          `line ${no} is not in ${file.path}${side === "old" ? " before the change" : ""}`,
        );
      }
      out.push({ no, text: line });
    }
    return out;
  }

  /**
   * Starts one turn (a new thread, or a follow-up) and returns it running; the answer arrives on
   * its own (poll `list`). Throws validation, not-found and conflict errors.
   */
  async ask(t: ReviewTarget, input: AskInput): Promise<Question> {
    if (!this.o.settings().ai) throw new AxiomError("conflict", "AI is off here");
    const question = input.question.trim();
    if (!question) throw new AxiomError("validation", "question is required");
    if (question.length > MAX_QUESTION_CHARS) {
      throw new AxiomError("validation", `a question is at most ${MAX_QUESTION_CHARS} characters`);
    }
    if (input.tool !== "claude-code" && input.tool !== "t3") {
      throw new AxiomError("validation", "tool must be claude-code or t3");
    }
    if (!MODEL.test(input.model)) throw new AxiomError("validation", "not a model name");
    if (!(EFFORT_LEVELS as readonly string[]).includes(input.effort)) {
      throw new AxiomError("validation", `effort must be one of ${EFFORT_LEVELS.join(", ")}`);
    }

    let threadId: string;
    let path: string;
    let side: Side;
    let start: number;
    let end: number;
    let head: string;
    /** Local reviews: the worktree's uncommitted changes are shown (the thread's folder choice). */
    let shownUncommitted = input.uncommitted === true;
    if (input.threadId !== undefined) {
      const first = this.row(input.threadId);
      if (!first || first.pr_id !== t.id || first.thread_id !== first.id) {
        throw new AxiomError("not-found", "no such thread");
      }
      const running = this.o.db
        .prepare("SELECT 1 FROM review_question WHERE thread_id = ? AND status = 'running'")
        .get(first.id);
      if (running) throw new AxiomError("conflict", "this thread is still working on a question");
      shownUncommitted = first.uncommitted === 1;
      ({
        thread_id: threadId,
        path,
        side,
        start_line: start,
        end_line: end,
        head_sha: head,
      } = first);
    } else {
      if (
        input.path === undefined ||
        input.side === undefined ||
        input.start === undefined ||
        input.end === undefined
      ) {
        throw new AxiomError("validation", "path, side, start and end are required");
      }
      ({ path, side, start, end } = input as Required<
        Pick<AskInput, "path" | "side" | "start" | "end">
      >);
      if (side !== "old" && side !== "new")
        throw new AxiomError("validation", "side must be old or new");
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
        throw new AxiomError("validation", "start and end must be line numbers, start first");
      }
      if (end - start + 1 > MAX_RANGE_LINES) {
        throw new AxiomError("validation", `ask about at most ${MAX_RANGE_LINES} lines at a time`);
      }
      threadId = "";
      head = "";
    }

    let details: { title: string; headBranch: string; baseBranch: string };
    let diff: ReviewDiff | null;
    let local: LocalAsk | null = null;
    if (t.platform === "local") {
      // No stored diff: what the page shows for this switch (a follow-up uses its thread's switch).
      const view = await this.o.service.localView(t, shownUncommitted);
      details = { title: "", headBranch: view.pr.branch, baseBranch: view.pr.base };
      diff = view.diff;
      if (input.threadId === undefined) {
        head = diff.headSha;
        // Only a head that is a snapshot has uncommitted changes in it.
        shownUncommitted = view.pr.uncommitted.on && view.pr.uncommitted.hasChanges;
      }
      local = { repoName: view.pr.repoName, worktree: view.pr.worktree };
    } else {
      details = await this.o.service.call(t, (p) => p.details());
      if (input.threadId !== undefined) {
        diff = this.o.service.diffForHead(t.id, head) ?? this.o.service.latestDiff(t.id);
      } else {
        diff = this.o.service.latestDiff(t.id) ?? (await this.o.service.read(t, "effective")).diff;
        head = diff.headSha;
      }
    }
    const file = diff?.files.find((f) => f.path === path);
    if (!diff || !file) {
      throw new AxiomError(
        "validation",
        `${path} is not a file this ${t.platform === "github" ? "PR" : t.platform === "local" ? "branch" : "MR"} changes`,
      );
    }
    let lines: PatchLine[];
    if (input.threadId === undefined) {
      lines = await this.selectedLines(t, diff, file, side, start, end);
    } else {
      try {
        lines = await this.selectedLines(t, diff, file, side, start, end);
      } catch {
        lines = [];
      }
    }

    const id = randomUUID();
    if (input.threadId === undefined) threadId = id;
    const history = input.threadId === undefined ? [] : this.history(threadId);
    const now = this.o.now().toISOString();
    this.o.db
      .prepare(
        `INSERT INTO review_question
           (id, pr_id, head_sha, path, side, start_line, end_line, thread_id, question, status,
            runtime, model, effort, started_at, created_at, uncommitted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        t.id,
        head,
        path,
        side,
        start,
        end,
        threadId,
        question,
        input.tool,
        input.model,
        input.effort,
        now,
        now,
        shownUncommitted ? 1 : 0,
      );

    const folder: LocalFolder | null = local
      ? input.tool === "claude-code" && shownUncommitted && local.worktree
        ? "worktree"
        : "copy"
      : null;
    const prompt = buildQuestionPrompt({
      target: t,
      title: details.title,
      headBranch: details.headBranch,
      baseBranch: details.baseBranch,
      files: diff.files,
      path,
      side,
      start,
      end,
      lines,
      patch: file.patch,
      history,
      question,
      ...(local && folder
        ? { local: { folder, uncommitted: shownUncommitted, repoName: local.repoName } }
        : {}),
    });
    const where: Where =
      t.platform === "local" && local && folder
        ? {
            kind: "local",
            repo: t.repo,
            folder,
            worktree: local.worktree,
          }
        : { kind: "remote" };
    const run = this.run(t, id, threadId, head, input, prompt, question, where).catch(() => {});
    this.idle = Promise.all([this.idle, run]).then(() => {});
    const row = this.row(id);
    if (!row) throw new Error("the question was not stored");
    return this.toQuestion(row);
  }

  private async run(
    t: ReviewTarget,
    id: string,
    threadId: string,
    head: string,
    input: AskInput,
    prompt: string,
    question: string,
    where: Where,
  ): Promise<void> {
    const began = Date.now();
    const settings = this.o.settings();
    const timeoutMs = settings.timeoutMin * 60_000;
    let worktree: string | null = null;
    let reset = false;
    try {
      if (where.kind === "local") {
        // Claude Code in the owner's worktree only when the question was asked with uncommitted
        // changes shown (Decision 15); everything else, T3 always, in the copy of the commit.
        worktree =
          where.folder === "worktree" && where.worktree
            ? where.worktree
            : await this.o.copies.ensure(where.repo, head);
      } else if (t.platform === "local") {
        throw new Error("a local review has no folder");
      } else {
        worktree = await this.o.checkouts.ensure(t, head);
      }
      const wt = worktree;
      let data: unknown;
      let t3Thread: string | null = null;
      let usage: {
        costUsd: number | null;
        input: number;
        output: number;
        cacheRead: number;
        cacheCreation: number;
        model: string;
      } | null = null;
      if (input.tool === "claude-code") {
        const r = await this.o.queue.run(() =>
          runReviewCall({
            cli: this.o.claudeCli(),
            model: input.model,
            effort: input.effort as (typeof EFFORT_LEVELS)[number],
            prompt,
            systemPrompt: questionSystemPrompt(where.kind === "local" ? where.folder : undefined),
            schema: ANSWER_SCHEMA,
            timeoutMs,
            toolArgs: [
              "--tools",
              "Read,Grep,Glob",
              "--permission-mode",
              "dontAsk",
              "--max-turns",
              String(MAX_TURNS),
            ],
            cwd: wt,
            env: this.o.env,
          }),
        );
        data = r.data;
        usage = {
          costUsd: r.costUsd,
          input: r.usage.inputTokens,
          output: r.usage.outputTokens,
          cacheRead: r.usage.cacheReadTokens,
          cacheCreation: r.usage.cacheCreationTokens,
          model: r.model,
        };
      } else {
        const project = await ensureT3Project({
          t3Cli: this.o.t3Cli(),
          root: this.o.checkouts.root,
          title: T3_PROJECT_TITLE,
          existing: () => this.existingT3Project(),
        });
        this.t3Project = project;
        const projectId = this.t3ProjectId();
        const instance = this.o.t3Instance
          ? this.o.t3Instance(projectId, T3_INSTANCES[0])
          : T3_INSTANCES[0];
        if (instance === null) {
          throw new Error(
            `T3 has "${T3_INSTANCES[0]}" turned off for the "${T3_PROJECT_TITLE}" project, and no other instance of it is on. Turn it on in T3 (Settings → Providers).`,
          );
        }
        const reuse = this.t3ThreadFor(threadId, input.model, input.effort);
        const r = await runT3Call({
          t3Cli: this.o.t3Cli(),
          project,
          schema: ANSWER_SCHEMA,
          timeoutMs,
          ...(reuse
            ? { threadId: reuse, prompt: buildT3FollowUp(question, wt) }
            : {
                prompt:
                  where.kind === "local"
                    ? `${t3Rules(true)}\n\n${prompt}\n\nCheckout (a plain copy of the branch's files at the commit shown, not the reviewer's own folder; read only): ${wt}`
                    : `${t3Rules()}\n\n${prompt}\n\nCheckout: ${wt}`,
                start: {
                  title: this.title(t, id, threadId),
                  instance,
                  model: input.model,
                  effort: input.effort,
                },
              }),
        });
        data = r.data;
        t3Thread = r.threadId;
        this.o.db
          .prepare("UPDATE review_question SET t3_thread_id = ? WHERE id = ?")
          .run(t3Thread, id);
      }
      const checked = checkAnswer(data, wt);
      if (input.tool === "t3") reset = await this.cleanCheck(where, wt);
      const done = this.o.now().toISOString();
      this.o.db
        .prepare(
          `UPDATE review_question SET status = 'done', answer = ?, citations = ?, model = ?, cost_usd = ?,
             input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?,
             finished_at = ?, duration_ms = ?, checkout_reset = ?, error = NULL WHERE id = ?`,
        )
        .run(
          checked.answer,
          JSON.stringify(checked.citations),
          usage?.model ?? input.model,
          usage?.costUsd ?? null,
          usage?.input ?? null,
          usage?.output ?? null,
          usage?.cacheRead ?? null,
          usage?.cacheCreation ?? null,
          done,
          Date.now() - began,
          reset ? 1 : 0,
          id,
        );
    } catch (e) {
      if (worktree && input.tool === "t3") {
        reset = await this.cleanCheck(where, worktree).catch(() => false);
      }
      this.o.db
        .prepare(
          "UPDATE review_question SET status = 'failed', error = ?, finished_at = ?, duration_ms = ?, checkout_reset = ? WHERE id = ?",
        )
        .run(
          e instanceof Error ? e.message : String(e),
          this.o.now().toISOString(),
          Date.now() - began,
          reset ? 1 : 0,
          id,
        );
    }
  }

  /**
   * The T3 clean-check. A local review's folder is a copy (T3 never gets the owner's worktree), and
   * the copies' own check refuses any path that is not `review/repos/local/<hash>/<sha>`.
   */
  private cleanCheck(where: Where, folder: string): Promise<boolean> {
    if (where.kind === "local") return this.o.copies.cleanCheck(folder);
    return this.o.checkouts.cleanCheck(folder);
  }

  /** `Review <id> · <path>:<lines>` (ADR 0009). */
  private title(t: ReviewTarget, id: string, threadId: string): string {
    const first = this.row(threadId) ?? this.row(id);
    if (!first) return `Review ${t.id}`;
    return `Review ${t.id} · ${first.path}:${lineLabel(first.start_line, first.end_line)}`;
  }

  /** The T3 thread of this thread's newest answered T3 turn with the same model and effort. */
  private t3ThreadFor(threadId: string, model: string, effort: string): string | null {
    const r = this.o.db
      .prepare(
        "SELECT t3_thread_id FROM review_question WHERE thread_id = ? AND runtime = 't3' AND status = 'done' AND t3_thread_id IS NOT NULL AND model = ? AND effort = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(threadId, model, effort) as { t3_thread_id: string } | undefined;
    return r?.t3_thread_id ?? null;
  }

  private existingT3Project(): string | null {
    const root = this.o.checkouts.root.replace(/(.)\/+$/, "$1");
    try {
      const p = this.o
        .t3Projects?.()
        .find((x) => x.workspaceRoot.replace(/(.)\/+$/, "$1") === root);
      if (p) {
        this.t3Project = p.id;
        return p.id;
      }
    } catch {}
    return this.t3Project;
  }

  private t3ProjectId(): string | null {
    try {
      const root = this.o.checkouts.root.replace(/(.)\/+$/, "$1");
      return (
        this.o.t3Projects?.().find((x) => x.workspaceRoot.replace(/(.)\/+$/, "$1") === root)?.id ??
        this.t3Project
      );
    } catch {
      return this.t3Project;
    }
  }
}
