import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type Actor,
  AXIOM_VERSION,
  type Axiom,
  AxiomError,
  type Epic,
  effortSchema,
  notificationKindSchema,
  OWNER_MEMORY_TEXT_MAX,
  providerSchema,
  type ReviewSettings,
  reviewSettingsSchema,
  STEWARD_ITEM_KINDS,
  STEWARD_ITEM_STATES,
  STEWARD_LEVELS,
  type StewardWake,
  type Subagent,
  slugSchema,
  stewardSettingsSchema,
  type Thread,
  type Ticket,
  TOPIC_STATUSES,
  type TopicDetail,
  type TopicSummary,
  taskSizeSchema,
  taskStatusSchema,
  topicStatusSchema,
  VIEWS,
  workItemStatusSchema,
} from "@axiom/core";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { backupDir, newestBackupMs } from "./backup.js";
import {
  artifactMeta,
  DocsError,
  readDoc,
  readImage,
  readReplyImage,
  resolveArtifact,
} from "./docs.js";
import type { ChangeBus } from "./events.js";
import { registerNewTopicRoutes } from "./newtopic.js";
import type { T3Provider } from "./providers/t3/provider.js";
import { defaultT3Cli } from "./providers/t3/replies.js";
import { livePendingApprovals, registerRequestRoutes } from "./requests.js";
import { RepoCheckouts } from "./review/checkouts.js";
import { findGlab } from "./review/glab.js";
import { LocalCopies } from "./review/local-copies.js";
import { ReviewPlans } from "./review/plan.js";
import { ReviewQuestions } from "./review/questions.js";
import { ReviewCallQueue } from "./review/queue.js";
import { registerReviewRoutes } from "./review/routes.js";
import { ReviewService } from "./review/service.js";
import { registerSendRoutes, threadPermissionMode } from "./sending.js";
import { serveWeb } from "./static.js";
import { type ChatTurnOptions, ChatTurns, type RequestWake, runChatTurn } from "./steward/chat.js";
import { adoptFix, discardFix, fixDiff } from "./steward/fixes.js";
import { adoptRebase, isRebaseCopy, rebaseDiff, undoRebase } from "./steward/freshen.js";
import { findGh } from "./steward/gh.js";
import { buildMemoryView, resolveAttachedKey } from "./steward/memory.js";
import { buildStewardView, deskStewardStrips, stewardCount } from "./steward/view.js";

const owner: Actor = { kind: "owner" };
const PING_MS = 15_000;

export interface AppContext {
  ax: Axiom;
  bus: ChangeBus;
  t3: T3Provider;
  dbPath: string;
  webDist: string;
  /** The web build present when the server started; the page compares it with its own. */
  webBuildId?: string | null;
  startedAt: string;
  /** Closes open SSE streams on shutdown. */
  streams: Set<() => void>;
  pingMs?: number;
  /** Sending (D3): binaries when the `t3Cli` / `claudeCli` settings are not set. */
  t3Cli?: string;
  claudeCli?: string;
  sendGraceMs?: number;
  /** Replaces `fetch` for calls to T3's MCP endpoint (tests). */
  fetchImpl?: typeof fetch;
  /** When Steward's next timer wake is due (ISO), or null; set once the scheduler exists. */
  stewardNextWake?: () => string | null;
  /** Runs the memory tidy-up now (owner's button); set once the scheduler exists. */
  stewardTidyUp?: () => Promise<StewardWake>;
  /** Asks Steward for a wake (the chat's "check this topic"); set once the scheduler exists. */
  stewardRequestWake?: RequestWake;
  /** The chat's running turns, so tests can wait for them (created with the app). */
  chatTurns?: ChatTurns;
  /** What the chat may look up (SF2); set once the scheduler exists. */
  stewardResearch?: ChatTurnOptions["research"];
  /** The review page (10): the `gh` and `glab` binaries (default: found on PATH), and a test seam. */
  ghCli?: string;
  glabCli?: string;
  reviewPlatformFor?: ConstructorParameters<typeof ReviewService>[0]["platformFor"];
  /** Test seam: a repo's open PRs on the Review page's Repos tab. */
  reviewOpenPrLister?: ConstructorParameters<typeof ReviewService>[0]["openPrLister"];
  /** Test seam: where question checkouts clone from (default: the owner's git protocol, then the other). */
  reviewRemoteUrl?: ConstructorParameters<typeof RepoCheckouts>[0]["remoteUrl"];
}

const STATUS_CODES = { "not-found": 404, permission: 403, validation: 400, conflict: 409 } as const;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function bad(message: string): AxiomError {
  return new AxiomError("validation", message);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw bad(
      r.error.issues
        .map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`)
        .join("; "),
    );
  }
  return r.data;
}

function intParam(value: string, what: string): number {
  if (!/^\d+$/.test(value)) throw bad(`${what} must be a positive integer`);
  return Number(value);
}

const chatModel = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/, "not a model name");

const bodies = {
  status: z.strictObject({ status: topicStatusSchema, reason: z.string().optional() }),
  taskStatus: z.strictObject({ status: taskStatusSchema }),
  taskUpdate: z.strictObject({ size: taskSizeSchema.nullable().optional() }),
  workItemNew: z.strictObject({
    slug: slugSchema,
    title: z.string().trim().min(1),
    jira: z
      .strictObject({ key: z.string().trim().min(1), url: z.string().trim().min(1) })
      .optional(),
  }),
  workItemUpdate: z.strictObject({
    title: z.string().trim().min(1).optional(),
    jira: z
      .strictObject({ key: z.string().trim().min(1), url: z.string().trim().min(1) })
      .nullable()
      .optional(),
  }),
  workItemStatus: z.strictObject({ status: workItemStatusSchema }),
  mute: z.strictObject({ muted: z.boolean() }),
  linkUpdate: z.strictObject({
    target: z.string().optional(),
    label: z.string().optional(),
    description: z.string().optional(),
  }),
  thread: z.strictObject({
    provider: providerSchema,
    providerThreadId: z.string().min(1),
    environmentId: z.string().min(1).optional(),
    title: z.string().optional(),
  }),
  favorite: z.strictObject({ on: z.boolean() }),
  deskHidden: z.strictObject({ hidden: z.boolean() }),
  stewardEnabled: z.strictObject({ enabled: z.boolean() }),
  deskOrder: z.strictObject({ slugs: z.array(z.string()) }),
  settings: z.strictObject({
    summaries: z.strictObject({ enabled: z.boolean() }).optional(),
    approvalTimeoutSec: z.number().int().min(10).max(600).optional(),
    mutedKinds: z.array(notificationKindSchema).optional(),
    staleAfterDays: z.number().int().positive().optional(),
    layout: z.enum(["inbox", "board", "console"]).optional(),
    theme: z.enum(["dark", "light", "system"]).optional(),
    /** All of Steward's settings at once (the page sends the whole object). */
    steward: stewardSettingsSchema.optional(),
    /** All of the Review section at once. */
    review: reviewSettingsSchema.optional(),
  }),
};

function parent(kind: "ticket" | "epic", p: Ticket | Epic) {
  return {
    kind,
    slug: p.slug,
    title: p.title,
    status: p.status,
    jiraKey: p.jiraKey,
    jiraStatus: p.jiraStatus,
    locked: p.jiraKey !== null,
  };
}

export interface Attention {
  reason: "agent asked" | "error";
  text: string;
  at: string;
}

const ATTENTION_STATUSES: readonly string[] = ["hitl", "error"];

/**
 * Why a topic is in "requires attention": the latest waiting-on-owner or error thread event, or a
 * manual status change to hitl/error with its reason when that is newer. Survives the owner
 * opening the topic (which dismisses the notification).
 */
function attentionOf(
  ax: Axiom,
  topic: { slug: string; status: string | null; openThreadStatuses: readonly string[] },
): Attention | null {
  const needs =
    topic.status === null
      ? topic.openThreadStatuses.some((s) => ATTENTION_STATUSES.includes(s))
      : ATTENTION_STATUSES.includes(topic.status);
  if (!needs) return null;
  let best: Attention | null = null;
  for (const e of ax.listEntries(topic.slug)) {
    const data = (e.data ?? {}) as { event?: string; to?: string | null; reason?: string };
    if (
      e.kind === "thread event" &&
      (data.event === "waiting on owner" || data.event === "error")
    ) {
      best = {
        reason: data.event === "error" ? "error" : "agent asked",
        text: (e.body ?? "")
          .replace(/^Waiting on the owner:\s*/, "")
          .replace(/^Thread error:\s*/, ""),
        at: e.at,
      };
    } else if (
      e.kind === "status change" &&
      data.to &&
      ATTENTION_STATUSES.includes(data.to) &&
      !data.reason?.startsWith("thread ")
    ) {
      best = {
        reason: data.to === "error" ? "error" : "agent asked",
        text: data.reason ?? "",
        at: e.at,
      };
    }
  }
  return best;
}

export function createApp(ctx: AppContext): Hono {
  const { ax, bus } = ctx;
  const app = new Hono();

  const hasOpenStalePrompt = (topicId: number): boolean =>
    !!ax.db
      .prepare(
        "SELECT 1 FROM notification WHERE topic_id = ? AND kind = 'stale prompt' AND dismissed_at IS NULL",
      )
      .get(topicId);

  /** Runs a write and tells the UI. */
  function write<T>(fn: () => T): T {
    const result = fn();
    bus.emit();
    return result;
  }

  function listItem(s: TopicSummary) {
    const d = ax.getTopic(s.slug);
    return {
      id: s.id,
      slug: s.slug,
      title: s.title,
      status: s.status,
      statusNote: s.statusNote,
      goal: s.goal,
      muted: s.muted,
      taskCounts: s.taskCounts,
      views: s.views,
      highlighted: s.highlighted,
      stalePrompt: hasOpenStalePrompt(s.id),
      attention: attentionOf(ax, { ...s, openThreadStatuses: s.openThreadStatuses }),
      parents: [
        ...d.tickets.map((t) => parent("ticket", t)),
        ...d.epics.map((e) => parent("epic", e)),
      ],
      threads: d.threads.map((t) => ({
        id: t.id,
        provider: t.provider,
        title: t.title,
        status: t.status,
        open: t.endedAt === null,
      })),
      createdAt: s.createdAt,
      lastWorkedAt: s.lastWorkedAt,
    };
  }

  /** How the owner opens a thread: T3's web UI, or the command that resumes a Claude Code session. */
  function threadOpen(th: Pick<Thread, "id" | "provider" | "providerThreadId" | "environmentId">) {
    if (th.provider === "t3") {
      const url = ctx.t3.threadUrl(th.providerThreadId, th.environmentId);
      return url ? { kind: "url" as const, url } : null;
    }
    if (th.provider === "claude-code") {
      const cwd = ax.threadCwd(th.id);
      const resume = `claude --resume ${th.providerThreadId}`;
      const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
      return { kind: "command" as const, command: cwd ? `cd ${q(cwd)} && ${resume}` : resume };
    }
    return null;
  }

  function detail(d: TopicDetail) {
    return {
      ...d,
      // The full reply is fetched on its own (GET /api/threads/:id/reply).
      threads: d.threads.map(({ lastReply, lastPrompt, ...th }) => ({
        ...th,
        hasReply: lastReply !== null,
        open: threadOpen(th),
      })),
      stalePrompt: hasOpenStalePrompt(d.id),
      attention: attentionOf(ax, d),
      parents: [
        ...d.tickets.map((t) => parent("ticket", t)),
        ...d.epics.map((e) => parent("epic", e)),
      ],
    };
  }

  // ---- guards -------------------------------------------------------------

  // Reject DNS-rebinding (foreign Host) and cross-site requests (foreign Origin).
  app.use("*", async (c, next) => {
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
    if (host !== "" && !LOOPBACK.has(host)) return c.json(err("permission", "bad host"), 403);
    const origin = c.req.header("origin");
    if (origin) {
      let name = "";
      try {
        name = new URL(origin).hostname;
      } catch {}
      if (!LOOPBACK.has(name) && !LOOPBACK.has(`[${name}]`)) {
        return c.json(err("permission", "cross-origin request refused"), 403);
      }
    }
    await next();
  });

  app.onError((e, c) => {
    if (e instanceof AxiomError) {
      return c.json(err(e.code, e.message), STATUS_CODES[e.code]);
    }
    console.error(e);
    return c.json({ error: { code: "internal", message: "internal error" } }, 500);
  });

  async function json(c: { req: { json(): Promise<unknown> } }): Promise<unknown> {
    try {
      return await c.req.json();
    } catch {
      throw bad("request body must be valid JSON");
    }
  }

  // ---- topics -------------------------------------------------------------

  app.get("/api/topics", (c) => {
    const view = c.req.query("view");
    const status = c.req.query("status");
    if (view !== undefined && !(VIEWS as readonly string[]).includes(view)) {
      throw bad(`unknown view "${view}"`);
    }
    if (status !== undefined && !(TOPIC_STATUSES as readonly string[]).includes(status)) {
      throw bad(`unknown status "${status}"`);
    }
    const all = ["1", "true"].includes(c.req.query("all") ?? "");
    const topics = ax.listTopics({
      view: view as (typeof VIEWS)[number] | undefined,
      status: status as (typeof TOPIC_STATUSES)[number] | undefined,
    });
    // Without a filter, closed topics (done, stale) stay out unless `all` is set.
    const hideClosed = !all && view === undefined && status === undefined;
    return c.json(topics.filter((t) => !(hideClosed && t.views.includes("closed"))).map(listItem));
  });

  app.get("/api/topics/:slug", (c) => c.json(detail(ax.getTopic(c.req.param("slug")))));

  app.get("/api/topics/:slug/entries", (c) => {
    const limitRaw = c.req.query("limit");
    const beforeRaw = c.req.query("before");
    const limit = limitRaw === undefined ? 100 : intParam(limitRaw, "limit");
    if (limit < 1 || limit > 500) throw bad("limit must be between 1 and 500");
    const before =
      beforeRaw === undefined ? Number.POSITIVE_INFINITY : intParam(beforeRaw, "before");
    const entries = ax
      .listEntries(c.req.param("slug"))
      .filter((e) => e.id < before)
      .reverse()
      .slice(0, limit);
    return c.json(entries);
  });

  app.get("/api/topics/:slug/tasks", (c) => c.json(ax.listTasks(c.req.param("slug"))));

  app.post("/api/topics/:slug/tasks/:key/status", async (c) => {
    const body = parse(bodies.taskStatus, await json(c));
    const slug = c.req.param("slug");
    const key = c.req.param("key");
    return c.json(write(() => ax.setTaskStatus(slug, key, body.status, owner)));
  });

  app.patch("/api/topics/:slug/tasks/:key", async (c) => {
    const body = parse(bodies.taskUpdate, await json(c));
    const slug = c.req.param("slug");
    const key = c.req.param("key");
    return c.json(write(() => ax.updateTask(slug, key, body, owner)));
  });

  app.patch("/api/topics/:slug/links/:id", async (c) => {
    const body = parse(bodies.linkUpdate, await json(c));
    const slug = c.req.param("slug");
    const id = intParam(c.req.param("id"), "link id");
    return c.json(write(() => ax.updateLink(slug, id, body, owner)));
  });

  app.post("/api/topics/:slug/open", (c) => {
    write(() => ax.openTopic(c.req.param("slug"), owner));
    return c.json({ ok: true });
  });

  app.post("/api/topics/:slug/status", async (c) => {
    const body = parse(bodies.status, await json(c));
    const slug = c.req.param("slug");
    write(() => ax.setTopicStatus(slug, body.status, owner, body.reason));
    return c.json(detail(ax.getTopic(slug)));
  });

  app.post("/api/topics/:slug/mute", async (c) => {
    const body = parse(bodies.mute, await json(c));
    const slug = c.req.param("slug");
    write(() => ax.setTopicMuted(slug, body.muted, owner));
    return c.json(detail(ax.getTopic(slug)));
  });

  app.post("/api/topics/:slug/stale", (c) => {
    const slug = c.req.param("slug");
    write(() => ax.markStale(slug, owner));
    return c.json(detail(ax.getTopic(slug)));
  });

  app.post("/api/topics/:slug/stale-prompt/dismiss", (c) => {
    const slug = c.req.param("slug");
    write(() => ax.dismissStalePrompt(slug, owner));
    return c.json(detail(ax.getTopic(slug)));
  });

  app.post("/api/topics/:slug/threads", async (c) => {
    const body = parse(bodies.thread, await json(c));
    const thread = write(() => ax.attachThread(c.req.param("slug"), body, owner));
    return c.json(thread, 201);
  });

  // ---- the Desk (02) ------------------------------------------------------

  /** A thread's subagents for the card: the parent is the row id (null when unknown or itself). */
  function deskSubagents(list: readonly Subagent[]) {
    const byKey = new Map(list.map((s) => [s.key, s.id]));
    return list.map((s) => ({
      id: s.id,
      parentId: (s.parentKey !== null ? byKey.get(s.parentKey) : undefined) ?? null,
      title: s.title,
      agentType: s.agentType,
      model: s.model,
      progress: s.progress,
      status: s.status,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
    }));
  }

  function deskThread(
    t: TopicDetail["threads"][number],
    subagents: ReadonlyMap<number, Subagent[]>,
  ) {
    return {
      id: t.id,
      provider: t.provider,
      providerThreadId: t.providerThreadId,
      title: t.title,
      status: t.status,
      open: t.endedAt === null,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      lastReplyAt: t.lastReplyAt,
      summary:
        t.summaryNow === null
          ? null
          : { now: t.summaryNow, next: t.summaryNext ?? "Nothing", at: t.summaryAt },
      summaryError: t.summaryError,
      // The newest step the agent took; the card shows it while the thread runs.
      activity:
        t.activityText === null ? null : { text: t.activityText, at: t.activityAt ?? t.startedAt },
      // What it runs on: model, effort and context use (null until something is known).
      runtime:
        t.model === null && t.effort === null && t.contextUsed === null
          ? null
          : {
              model: t.model,
              effort: t.effort,
              contextUsed: t.contextUsed,
              contextMax: t.contextMax,
              at: t.runtimeAt,
            },
      // The permission mode the owner last chose for a direct Claude Code session (null: default).
      permissionMode: t.provider === "claude-code" ? threadPermissionMode(ax, t.id) : null,
      // The subagent tree of the current turn, oldest first: running and finished ones, each with
      // the id of the row it nests under (null: started by the thread itself).
      subagents: deskSubagents(t.endedAt === null ? (subagents.get(t.id) ?? []) : []),
      // Questions and permission requests waiting on the owner (the card fetches them when > 0).
      pendingRequests: pendingRequestCount(t),
      hasReply: t.lastReply !== null,
      // The T3 desktop app's link to the thread (null for other providers or an unknown environment).
      openUrl: t.provider === "t3" ? ctx.t3.threadUrl(t.providerThreadId, t.environmentId) : null,
      // A reply newer than its summary, with summaries on and no error: one is being made.
      summaryPending:
        t.lastReply !== null &&
        t.summaryError === null &&
        summariesEnabled() &&
        (t.summaryReplyAt === null || (t.lastReplyAt ?? "") > t.summaryReplyAt),
    };
  }

  function pendingRequestCount(t: TopicDetail["threads"][number]): number {
    if (t.endedAt !== null) return 0;
    if (t.provider === "t3") return ctx.t3.pendingCount(t.id);
    // Only worth a look when some approval is pending at all.
    return ax.pendingApprovals(t.id).length === 0 ? 0 : livePendingApprovals(ax, t.id).live.length;
  }

  function summariesEnabled(): boolean {
    const v = ax.getSetting("summaries") as { enabled?: boolean } | null | undefined;
    return v?.enabled !== false;
  }

  app.get("/api/desk", (c) => {
    const subagents = ax.listSubagents();
    const strips = deskStewardStrips(ax);
    const topics = ax
      .listTopics()
      // Closed topics leave the Desk unless the owner favourited them.
      .filter((t) => t.favorite || (t.status !== "done" && t.status !== "stale"))
      .map((s) => {
        const d = ax.getTopic(s.slug);
        return {
          slug: s.slug,
          title: s.title,
          status: s.status,
          statusNote: s.statusNote,
          favorite: s.favorite,
          deskHidden: s.deskHidden,
          deskOrder: s.deskOrder,
          stewardEnabled: s.stewardEnabled,
          steward: s.stewardEnabled ? (strips.get(s.id) ?? null) : null,
          taskCounts: s.taskCounts,
          linkCount: d.links.length,
          // Only the artifacts (the card's menu), not every link.
          artifacts: d.links
            .filter((l) => l.kind === "artifact")
            .map((l) => ({
              id: l.id,
              kind: l.kind,
              target: l.target,
              label: l.label,
              description: l.description,
            })),
          repository: d.links.find((l) => l.kind === "repository")?.target ?? null,
          lastWorkedAt: s.lastWorkedAt,
          highlighted: s.highlighted,
          attention: attentionOf(ax, s),
          threads: d.threads.map((t) => deskThread(t, subagents)),
        };
      });
    return c.json({ topics });
  });

  app.get("/api/threads/:id/reply", (c) => {
    const th = ax.getThread(intParam(c.req.param("id"), "thread id"));
    if (th.lastReply === null) throw new AxiomError("not-found", "this thread has no reply yet");
    // The owner's message behind it, when Axiom has it (not one sent since).
    return c.json({ text: th.lastReply, at: th.lastReplyAt, prompt: ax.threadReplyPrompt(th.id) });
  });

  app.get("/api/threads/:id/image", async (c) => {
    try {
      const path = c.req.query("path");
      if (!path) throw bad("path is required");
      const th = ax.getThread(intParam(c.req.param("id"), "thread id"));
      const file = await readReplyImage(th.lastReply, path);
      const headers: Record<string, string> = {
        "content-type": file.type,
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      };
      if (file.type === "image/svg+xml") headers["content-security-policy"] = "sandbox";
      return new Response(new Uint8Array(file.bytes), { headers });
    } catch (e) {
      return docsFailure(c, e);
    }
  });

  app.post("/api/topics/:slug/favorite", async (c) => {
    const body = parse(bodies.favorite, await json(c));
    const slug = c.req.param("slug");
    write(() => ax.setTopicFavorite(slug, body.on, owner));
    return c.json({ slug, favorite: body.on });
  });

  app.post("/api/topics/:slug/desk-hidden", async (c) => {
    const body = parse(bodies.deskHidden, await json(c));
    const slug = c.req.param("slug");
    write(() => ax.setTopicDeskHidden(slug, body.hidden, owner));
    return c.json({ slug, deskHidden: body.hidden });
  });

  app.post("/api/topics/:slug/steward-enabled", async (c) => {
    const body = parse(bodies.stewardEnabled, await json(c));
    const slug = c.req.param("slug");
    write(() => ax.setTopicStewardEnabled(slug, body.enabled, owner));
    return c.json({ slug, stewardEnabled: body.enabled });
  });

  app.put("/api/desk/order", async (c) => {
    const body = parse(bodies.deskOrder, await json(c));
    write(() => ax.setDeskOrder(body.slugs, owner));
    return c.json({ slugs: body.slugs });
  });

  app.post("/api/monitors/:id/confirm", (c) => {
    const id = intParam(c.req.param("id"), "monitor id");
    return c.json(write(() => ax.confirmMonitorTarget(id, owner)));
  });

  app.delete("/api/entries/:id", (c) => {
    const id = intParam(c.req.param("id"), "entry id");
    write(() => ax.deleteEntry(id, owner));
    return c.json({ ok: true });
  });

  // ---- documents and images linked from a topic -----------------------------

  const docsFailure = (c: Context, e: unknown) => {
    if (!(e instanceof DocsError)) throw e;
    return c.json(err(e.code, e.message), e.status);
  };

  app.get("/api/topics/:slug/docs/:linkId", async (c) => {
    try {
      const linkId = intParam(c.req.param("linkId"), "link id");
      return c.json(await readDoc(ax, c.req.param("slug"), linkId, c.req.query("path")));
    } catch (e) {
      return docsFailure(c, e);
    }
  });

  app.get("/api/topics/:slug/artifacts/:linkId", (c) => {
    try {
      const linkId = intParam(c.req.param("linkId"), "link id");
      return c.json(artifactMeta(resolveArtifact(ax, c.req.param("slug"), linkId)));
    } catch (e) {
      return docsFailure(c, e);
    }
  });

  app.get("/api/topics/:slug/artifacts/:linkId/raw", async (c) => {
    try {
      const linkId = intParam(c.req.param("linkId"), "link id");
      const a = resolveArtifact(ax, c.req.param("slug"), linkId);
      const headers: Record<string, string> = {
        "content-type": a.type,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      };
      // HTML runs its own scripts in an opaque origin: no access to Axiom's origin, cookies or API.
      // An SVG opened on its own must not run scripts at all.
      if (a.kind === "html") {
        headers["content-security-policy"] =
          "sandbox allow-scripts allow-popups allow-forms allow-modals allow-downloads";
      } else if (a.type === "image/svg+xml") {
        headers["content-security-policy"] = "sandbox";
      }
      return new Response(new Uint8Array(await readFile(a.path)), { headers });
    } catch (e) {
      return docsFailure(c, e);
    }
  });

  app.get("/api/topics/:slug/files", async (c) => {
    try {
      const path = c.req.query("path");
      if (!path) throw bad("path is required");
      const file = await readImage(ax, c.req.param("slug"), path);
      const headers: Record<string, string> = {
        "content-type": file.type,
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      };
      // An SVG opened on its own must not run scripts.
      if (file.type === "image/svg+xml") headers["content-security-policy"] = "sandbox";
      return new Response(new Uint8Array(file.bytes), { headers });
    } catch (e) {
      return docsFailure(c, e);
    }
  });

  // ---- tickets and epics --------------------------------------------------

  const count = (sql: string, id: number): number =>
    (ax.db.prepare(sql).get(id) as { n: number }).n;

  const ticketCount = (epicId: number) =>
    count("SELECT count(*) AS n FROM ticket_epic WHERE epic_id = ?", epicId);
  // Topics directly under the epic plus topics under its tickets, each counted once.
  const epicTopicCount = (epicId: number) =>
    count(
      `SELECT count(DISTINCT topic_id) AS n FROM (
         SELECT topic_id FROM topic_epic WHERE epic_id = ?1
         UNION ALL
         SELECT topic_ticket.topic_id FROM topic_ticket
           JOIN ticket_epic ON ticket_epic.ticket_id = topic_ticket.ticket_id
           WHERE ticket_epic.epic_id = ?1)`,
      epicId,
    );
  const ticketItem = (t: Ticket) => ({
    ...t,
    locked: t.jiraKey !== null,
    topicCount: count("SELECT count(*) AS n FROM topic_ticket WHERE ticket_id = ?", t.id),
    epics: ax.listTicketEpics(t.id).map((e) => ({ slug: e.slug, title: e.title })),
  });
  const epicItem = (e: Epic) => ({
    ...e,
    locked: e.jiraKey !== null,
    ticketCount: ticketCount(e.id),
    topicCount: epicTopicCount(e.id),
  });
  /** A ticket's page: the ticket, its epics and the topics under it. */
  const ticketPage = (slug: string) => {
    const t = ax.getTicket(slug);
    return { ...ticketItem(t), topics: ax.listTopicsUnder("ticket", t.id).map(listItem) };
  };
  /** An epic's page: the epic, its tickets (each with its topics) and its direct topics. */
  const epicPage = (slug: string) => {
    const e = ax.getEpic(slug);
    return {
      ...epicItem(e),
      tickets: ax.listEpicTickets(e.id).map((t) => ({
        ...ticketItem(t),
        topics: ax.listTopicsUnder("ticket", t.id).map(listItem),
      })),
      topics: ax.listTopicsUnder("epic", e.id).map(listItem),
    };
  };
  const parentKind = (kind: string): "ticket" | "epic" => {
    if (kind !== "ticket" && kind !== "epic") throw bad(`unknown parent kind "${kind}"`);
    return kind;
  };

  app.get("/api/tickets", (c) => c.json(ax.listTickets().map(ticketItem)));
  app.get("/api/epics", (c) => c.json(ax.listEpics().map(epicItem)));
  app.get("/api/tickets/:slug", (c) => c.json(ticketPage(c.req.param("slug"))));
  app.get("/api/epics/:slug", (c) => c.json(epicPage(c.req.param("slug"))));

  app.post("/api/tickets", async (c) => {
    const body = parse(bodies.workItemNew, await json(c));
    const t = write(() => ax.createTicket(body, owner));
    return c.json(ticketPage(t.slug), 201);
  });
  app.post("/api/epics", async (c) => {
    const body = parse(bodies.workItemNew, await json(c));
    const e = write(() => ax.createEpic(body, owner));
    return c.json(epicPage(e.slug), 201);
  });
  app.patch("/api/tickets/:slug", async (c) => {
    const body = parse(bodies.workItemUpdate, await json(c));
    write(() => ax.updateTicket(c.req.param("slug"), body, owner));
    return c.json(ticketPage(c.req.param("slug")));
  });
  app.patch("/api/epics/:slug", async (c) => {
    const body = parse(bodies.workItemUpdate, await json(c));
    write(() => ax.updateEpic(c.req.param("slug"), body, owner));
    return c.json(epicPage(c.req.param("slug")));
  });
  app.post("/api/tickets/:slug/status", async (c) => {
    const body = parse(bodies.workItemStatus, await json(c));
    write(() => ax.setTicketStatus(c.req.param("slug"), body.status, owner));
    return c.json(ticketPage(c.req.param("slug")));
  });
  app.post("/api/epics/:slug/status", async (c) => {
    const body = parse(bodies.workItemStatus, await json(c));
    write(() => ax.setEpicStatus(c.req.param("slug"), body.status, owner));
    return c.json(epicPage(c.req.param("slug")));
  });

  // A ticket's epics.
  app.put("/api/tickets/:slug/epics/:epic", (c) => {
    write(() => ax.addTicketToEpic(c.req.param("slug"), c.req.param("epic"), owner));
    return c.json(ticketPage(c.req.param("slug")));
  });
  app.delete("/api/tickets/:slug/epics/:epic", (c) => {
    write(() => ax.removeTicketFromEpic(c.req.param("slug"), c.req.param("epic"), owner));
    return c.json(ticketPage(c.req.param("slug")));
  });

  // A topic's tickets and epics.
  app.put("/api/topics/:slug/parents/:kind/:parent", (c) => {
    const slug = c.req.param("slug");
    const parent = c.req.param("parent");
    write(() =>
      parentKind(c.req.param("kind")) === "ticket"
        ? ax.addTopicToTicket(slug, parent, owner)
        : ax.addTopicToEpic(slug, parent, owner),
    );
    return c.json(detail(ax.getTopic(slug)));
  });
  app.delete("/api/topics/:slug/parents/:kind/:parent", (c) => {
    const slug = c.req.param("slug");
    const parent = c.req.param("parent");
    write(() =>
      parentKind(c.req.param("kind")) === "ticket"
        ? ax.removeTopicFromTicket(slug, parent, owner)
        : ax.removeTopicFromEpic(slug, parent, owner),
    );
    return c.json(detail(ax.getTopic(slug)));
  });

  // ---- notifications and settings ----------------------------------------

  app.get("/api/notifications", (c) => {
    const visible = ax.listNotifications();
    const open = (
      ax.db.prepare("SELECT count(*) AS n FROM notification WHERE dismissed_at IS NULL").get() as {
        n: number;
      }
    ).n;
    return c.json({ notifications: visible, hiddenCount: open - visible.length });
  });

  const readSettings = () => ({
    mutedKinds: ax.getSetting("mutedKinds"),
    staleAfterDays: ax.getSetting("staleAfterDays"),
    layout: (ax.getSetting("layout") as string | undefined) ?? "inbox",
    theme: (ax.getSetting("theme") as string | undefined) ?? "system",
    summaries: ax.getSetting("summaries"),
    approvalTimeoutSec: ax.getSetting("approvalTimeoutSec"),
    steward: ax.getStewardSettings(),
    review: ax.getSetting("review"),
  });

  // Steward's recent wakes with their blind spots and what stage 1 gathered (newest first), and
  // the PRs it watches with their latest snapshot and signals.
  app.get("/api/steward/wakes", (c) => {
    const n = Number(c.req.query("limit") ?? 20);
    return c.json(ax.listStewardWakes(Number.isInteger(n) && n > 0 ? Math.min(n, 100) : 20));
  });
  // The Steward page in one read, and the count that sits beside its tab in every header.
  app.get("/api/steward", (c) => c.json(buildStewardView(ax, ctx.stewardNextWake?.() ?? null)));
  app.get("/api/steward/count", (c) => c.json({ count: stewardCount(ax) }));
  app.get("/api/steward/prs", (c) => c.json(ax.listStewardPrs()));

  // The Steward view's data (ST3; the UI is ST4). Items are filterable by state (default open),
  // kind, level and topic, and `group` splits them by kind, level or topic.
  app.get("/api/steward/items", (c) => {
    const q = c.req.query();
    const state = parse(z.enum(STEWARD_ITEM_STATES).default("open"), q.state);
    const kind = q.kind === undefined ? undefined : parse(z.enum(STEWARD_ITEM_KINDS), q.kind);
    const level = q.level === undefined ? undefined : parse(z.enum(STEWARD_LEVELS), q.level);
    const group =
      q.group === undefined ? undefined : parse(z.enum(["kind", "level", "topic"]), q.group);
    const items = ax
      .listStewardItems({ state, ...(q.topic ? { topic: q.topic } : {}) })
      .filter((i) => (kind ? i.kind === kind : true) && (level ? i.level === level : true));
    if (!group) return c.json(items);
    const out: Record<string, typeof items> = {};
    for (const i of items) {
      const key = (group === "kind" ? i.kind : group === "level" ? i.level : i.topicSlug) ?? "none";
      const list = out[key] ?? [];
      list.push(i);
      out[key] = list;
    }
    return c.json(out);
  });

  // The latest wake that wrote a brief.
  app.get("/api/steward/brief", (c) => {
    const w = ax.listStewardWakes(50).find((x) => x.brief !== null);
    return c.json(
      w
        ? { wakeId: w.id, brief: w.brief, at: w.endedAt ?? w.startedAt, status: w.status }
        : { wakeId: null, brief: null, at: null, status: null },
    );
  });

  app.get("/api/steward/actions", (c) => c.json(ax.listStewardActions()));

  app.post("/api/steward/items/:id/answer", async (c) => {
    const body = parse(z.strictObject({ text: z.string().trim().min(1) }), await json(c));
    const id = intParam(c.req.param("id"), "item id");
    const item = write(() => ax.answerStewardQuestion(id, body.text, owner));
    // Acting on the answer right away (SF4; owner, 2026-11-26): a wake for the question's topic,
    // coalesced with any other waiting request. Nothing runs while Steward is off.
    const topicOn = item.topicSlug ? ax.getTopic(item.topicSlug).stewardEnabled : true;
    if (topicOn)
      void ctx
        .stewardRequestWake?.(
          "owner",
          `the owner answered #${id}`,
          item.topicSlug ? { topic: item.topicSlug } : {},
        )
        .catch(() => {});
    return c.json(item);
  });

  app.post("/api/steward/items/:id/dismiss", async (c) => {
    const id = intParam(c.req.param("id"), "item id");
    // A finding's prepared fix goes with it: Steward's branch and worktree are not left behind.
    for (const fix of ax.listStewardItems({ state: "open" })) {
      if (fix.kind === "suggestion" && fix.parentItemId === id) await discardFix(ax, fix.id);
    }
    return c.json(write(() => ax.dismissStewardItem(id, owner)));
  });

  // Prepared fixes (ST6): the owner's Diff, Adopt and Discard. Axiom does the git work.
  // A rebased copy (ST7) is a suggestion of its own kind: same endpoints, its own git work.
  app.get("/api/steward/items/:id/diff", async (c) => {
    const id = intParam(c.req.param("id"), "item id");
    return c.json(isRebaseCopy(ax, id) ? await rebaseDiff(ax, id) : await fixDiff(ax, id));
  });
  app.post("/api/steward/items/:id/adopt", async (c) => {
    const id = intParam(c.req.param("id"), "item id");
    const result = isRebaseCopy(ax, id) ? await adoptRebase(ax, id) : await adoptFix(ax, id);
    bus.emit();
    return c.json(result);
  });
  app.post("/api/steward/items/:id/discard", async (c) => {
    const item = await discardFix(ax, intParam(c.req.param("id"), "item id"));
    bus.emit();
    return c.json(item);
  });

  // Steward's memory (ST5): the owner's view, edits, additions, retiring and deleting, and the
  // tidy-up on demand. Owner writes carry the source `owner`.
  const memoryText = z.string().trim().min(1).max(OWNER_MEMORY_TEXT_MAX);
  app.get("/api/steward/memory", (c) => c.json(buildMemoryView(ax)));
  app.post("/api/steward/memory", async (c) => {
    const body = parse(
      z.strictObject({
        scope: z.enum(["core", "attached", "general"]),
        attachedKind: z.enum(["topic", "repo", "person"]).optional(),
        attachedKey: z.string().optional(),
        text: memoryText,
      }),
      await json(c),
    );
    return c.json(
      write(() => {
        let key = body.attachedKey;
        if (body.scope === "attached") {
          if (!body.attachedKind) throw bad("attached memory needs attachedKind");
          try {
            key = resolveAttachedKey(ax, body.attachedKind, body.attachedKey ?? "");
          } catch (e) {
            throw bad(e instanceof Error ? e.message : String(e));
          }
        }
        return ax.addStewardMemory(
          {
            scope: body.scope,
            ...(body.attachedKind ? { attachedKind: body.attachedKind } : {}),
            ...(key !== undefined ? { attachedKey: key } : {}),
            text: body.text,
          },
          owner,
        );
      }),
      201,
    );
  });
  app.put("/api/steward/memory/:id", async (c) => {
    const id = intParam(c.req.param("id"), "memory id");
    const body = parse(z.strictObject({ text: memoryText }), await json(c));
    return c.json(write(() => ax.updateStewardMemory(id, body.text, owner)));
  });
  app.post("/api/steward/memory/:id/retire", (c) => {
    const id = intParam(c.req.param("id"), "memory id");
    return c.json(write(() => ax.retireStewardMemory(id, owner)));
  });
  app.post("/api/steward/memory/:id/restore", (c) => {
    const id = intParam(c.req.param("id"), "memory id");
    return c.json(write(() => ax.restoreStewardMemory(id, owner)));
  });
  app.delete("/api/steward/memory/:id", (c) => {
    const id = intParam(c.req.param("id"), "memory id");
    write(() => ax.deleteStewardMemory(id, owner));
    return c.json({ ok: true });
  });
  // Run now (the owner's button in Steward's settings): a full wake at once, outside working hours
  // and even while Steward is off. Answers at once; the wake's results arrive as SSE changes.
  app.post("/api/steward/wake", (c) => {
    if (!ctx.stewardRequestWake) throw bad("Steward is not running");
    const started = ctx.stewardRequestWake("owner", "run now from the settings", { force: true });
    void started.catch((e) => console.error("Steward run now failed:", e));
    return c.json({ ok: true }, 202);
  });
  app.post("/api/steward/memory/tidy-up", async (c) => {
    if (!ctx.stewardTidyUp) throw bad("Steward is not running");
    let wake: StewardWake;
    try {
      wake = await ctx.stewardTidyUp();
    } catch (e) {
      throw bad(e instanceof Error ? e.message : String(e));
    }
    return c.json({ wake, memory: buildMemoryView(ax) });
  });

  // The Steward chat (ST9). A turn is one headless call that runs in the background: the owner's
  // message is stored at once, the reply appears when it is done (an SSE change), and `running`
  // and `error` tell the drawer what is going on.
  const chatTurns = ctx.chatTurns ?? new ChatTurns();
  ctx.chatTurns = chatTurns;
  const chatView = (id: number) => {
    const chat = ax.getStewardChat(id);
    return {
      chat,
      messages: ax.listStewardMessages(id),
      running: chatTurns.isRunning(id),
      error: chatTurns.error(id),
    };
  };
  const chatBodies = {
    start: z.strictObject({ model: chatModel, effort: effortSchema }),
    send: z.strictObject({
      text: z.string().trim().min(1).max(8000),
      model: chatModel.optional(),
      effort: effortSchema.optional(),
    }),
  };
  const runChat = (id: number) => {
    const cli = ax.getSetting("claudeCli");
    chatTurns.start(
      id,
      () =>
        runChatTurn({
          ctx: { ax, cli: typeof cli === "string" && cli ? cli : (ctx.claudeCli ?? "claude") },
          chat: ax.getStewardChat(id),
          requestWake: ctx.stewardRequestWake,
          ...(ctx.stewardResearch ? { research: ctx.stewardResearch } : {}),
        }),
      () => bus.emit(),
    );
  };
  app.get("/api/steward/chat", (c) => {
    const latest = ax.listStewardChats(1)[0];
    return c.json(
      latest ? chatView(latest.id) : { chat: null, messages: [], running: false, error: null },
    );
  });
  app.get("/api/steward/chat/:id", (c) => c.json(chatView(intParam(c.req.param("id"), "chat id"))));
  app.post("/api/steward/chat", async (c) => {
    const body = parse(chatBodies.start, await json(c));
    const chat = write(() => ax.startStewardChat(body, owner));
    return c.json(chatView(chat.id), 201);
  });
  app.post("/api/steward/chat/:id/messages", async (c) => {
    const id = intParam(c.req.param("id"), "chat id");
    const body = parse(chatBodies.send, await json(c));
    if (chatTurns.isRunning(id)) throw new AxiomError("conflict", "Steward is still answering");
    write(() => {
      if (body.model !== undefined || body.effort !== undefined) {
        ax.updateStewardChat(id, { model: body.model, effort: body.effort }, owner);
      }
      ax.addStewardMessage(id, { role: "owner", text: body.text }, owner);
    });
    runChat(id);
    return c.json(chatView(id), 202);
  });
  // Tries the last turn again: the owner's message is still the last one and nothing answered it.
  app.post("/api/steward/chat/:id/retry", (c) => {
    const id = intParam(c.req.param("id"), "chat id");
    if (chatTurns.isRunning(id)) throw new AxiomError("conflict", "Steward is still answering");
    const last = ax.listStewardMessages(id).at(-1);
    if (last?.role !== "owner") throw bad("there is nothing to retry");
    runChat(id);
    return c.json(chatView(id), 202);
  });

  app.post("/api/steward/actions/:id/undo", async (c) => {
    const id = intParam(c.req.param("id"), "action id");
    // An in-place rebase (ST7) is undone in git first; a status change is undone in the tracker.
    if (ax.listStewardActions().find((x) => x.id === id)?.kind === "rebase in place") {
      const undone = await undoRebase(ax, id);
      bus.emit();
      return c.json(undone);
    }
    return c.json(write(() => ax.undoStewardAction(id, owner)));
  });

  app.get("/api/settings", (c) => c.json(readSettings()));

  app.put("/api/settings", async (c) => {
    const body = parse(bodies.settings, await json(c));
    write(() => {
      for (const [key, value] of Object.entries(body)) {
        if (value !== undefined) ax.setSetting(key, value, owner);
      }
    });
    return c.json(readSettings());
  });

  // ---- health -------------------------------------------------------------

  const newestIso = (a: string | null, b: string | null) =>
    a === null ? b : b === null ? a : a > b ? a : b;

  app.get("/api/health", (c) => {
    const last = newestBackupMs(backupDir(ctx.dbPath));
    const event = ax.db
      .prepare(
        `SELECT max(entry.at) AS at FROM entry JOIN thread ON thread.id = entry.thread_id
         WHERE entry.kind = 'thread event' AND thread.provider = 'claude-code'`,
      )
      .get() as { at: string | null };
    return c.json({
      server: {
        startedAt: ctx.startedAt,
        version: AXIOM_VERSION,
        webBuildId: ctx.webBuildId ?? null,
        dbPath: ctx.dbPath,
        lastBackupAt: last === null ? null : new Date(last).toISOString(),
      },
      // Any hook run counts (T3-run and unattached sessions too); thread events are the fallback
      // for databases written before hooks recorded this.
      claudeCode: { lastEventAt: newestIso(ax.lastHookEventAt(), event.at) },
      t3: ctx.t3.health(),
    });
  });

  // ---- T3 threads ---------------------------------------------------------

  app.get("/api/t3/threads", (c) => {
    const unattachedOnly = ["1", "true"].includes(c.req.query("unattached") ?? "");
    try {
      return c.json(ctx.t3.listThreads({ unattachedOnly, limit: 50 }));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return c.json(err("unavailable", `T3 cannot be read: ${why}`), 503);
    }
  });

  app.get("/api/t3/projects", (c) => {
    try {
      return c.json(ctx.t3.listProjects());
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return c.json(err("unavailable", `T3 cannot be read: ${why}`), 503);
    }
  });

  // ---- server-sent events -------------------------------------------------

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let done!: () => void;
      const closed = new Promise<void>((resolve) => {
        done = resolve;
      });
      const send = (event: string, data: string) => {
        stream.writeSSE({ event, data }).catch(done);
      };
      const unsubscribe = ctx.bus.subscribe((at) => send("change", JSON.stringify({ at })));
      const ping = setInterval(
        () => send("ping", JSON.stringify({ at: ax.now().toISOString() })),
        ctx.pingMs ?? PING_MS,
      );
      ctx.streams.add(done);
      stream.onAbort(done);
      // An immediate ping flushes the headers so clients know they are connected.
      send("ping", JSON.stringify({ at: ax.now().toISOString() }));
      await closed;
      clearInterval(ping);
      unsubscribe();
      ctx.streams.delete(done);
    }),
  );

  registerNewTopicRoutes(app, { ax, bus });
  registerSendRoutes(app, {
    ax,
    bus,
    t3Cli: ctx.t3Cli,
    claudeCli: ctx.claudeCli ?? "claude",
    graceMs: ctx.sendGraceMs,
    listProjects: () => ctx.t3.listProjects(),
    providerInstanceFor: (projectId, requested) => ctx.t3.providerInstanceFor(projectId, requested),
  });

  registerRequestRoutes(app, {
    ax,
    bus: ctx.bus,
    t3: ctx.t3,
    t3Cli: ctx.t3Cli,
    fetchImpl: ctx.fetchImpl,
  });

  const reviewService = new ReviewService({
    db: ax.db,
    now: () => ax.now(),
    ghCli: ctx.ghCli ?? findGh(),
    glabCli: ctx.glabCli ?? findGlab(),
    platformFor: ctx.reviewPlatformFor,
    openPrLister: ctx.reviewOpenPrLister,
  });
  /** One review Claude Code call at a time, apart from Steward's queue (ADR 0009); R7 shares it. */
  const reviewQueue = new ReviewCallQueue();
  const reviewSettings = () => ax.getSetting("review") as ReviewSettings;
  const reviewPlans = new ReviewPlans({
    db: ax.db,
    now: () => ax.now(),
    service: reviewService,
    queue: reviewQueue,
    settings: reviewSettings,
    claudeCli: () => {
      const cli = ax.getSetting("claudeCli");
      return typeof cli === "string" && cli ? cli : (ctx.claudeCli ?? "claude");
    },
  });
  const claudeCliNow = () => {
    const cli = ax.getSetting("claudeCli");
    return typeof cli === "string" && cli ? cli : (ctx.claudeCli ?? "claude");
  };
  const reviewRoot = join(dirname(ctx.dbPath), "review", "repos");
  /** Throwaway copies of local reviews' commits, under `review/repos/local/` (inside the T3 project). */
  const reviewCopies = new LocalCopies({ root: reviewRoot });
  const reviewCheckouts = new RepoCheckouts({
    root: reviewRoot,
    ghCli: ctx.ghCli ?? findGh(),
    glabCli: ctx.glabCli ?? findGlab(),
    remoteUrl: ctx.reviewRemoteUrl,
  });
  const reviewQuestions = new ReviewQuestions({
    db: ax.db,
    now: () => ax.now(),
    service: reviewService,
    queue: reviewQueue,
    checkouts: reviewCheckouts,
    copies: reviewCopies,
    settings: reviewSettings,
    claudeCli: claudeCliNow,
    t3Cli: () => {
      const cli = ax.getSetting("t3Cli");
      return typeof cli === "string" && cli ? cli : (ctx.t3Cli ?? defaultT3Cli());
    },
    t3Projects: () => ctx.t3.listProjects(),
    t3Instance: (projectId, requested) => ctx.t3.providerInstanceFor(projectId, requested),
    t3Link: (threadId) => ctx.t3.threadUrl(threadId, null),
  });
  registerReviewRoutes(app, reviewService, reviewPlans, reviewSettings, reviewQuestions);

  app.all("/api/*", (c) => c.json(err("not-found", "no such endpoint"), 404));

  // ---- web app ------------------------------------------------------------

  app.on(["GET", "HEAD"], "*", (c) => serveWeb(c, ctx.webDist));

  return app;
}

function err(code: string, message: string) {
  return { error: { code, message } };
}
