import { AxiomError, EFFORT_LEVELS, type ReviewSettings, type ReviewTarget } from "@axiom/core";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { COMPOSE_OPTIONS } from "../sending.js";
import { MAX_PATHS } from "./local-api.js";
import type { ReviewPlans } from "./plan.js";
import { ReviewPlatformError } from "./platform.js";
import type { ReviewQuestions } from "./questions.js";
import { T3_INSTANCES } from "./questions.js";
import { type ReviewService, SHA } from "./service.js";

const questionBody = z.strictObject({
  path: z.string().min(1).max(4096).optional(),
  side: z.enum(["old", "new"]).optional(),
  start: z.number().int().optional(),
  end: z.number().int().optional(),
  threadId: z.string().min(1).max(100).optional(),
  question: z.string(),
  tool: z.enum(["claude-code", "t3"]),
  model: z.string().min(1).max(100),
  effort: z.string().min(1).max(20),
  /** Local reviews: the page shows the worktree's uncommitted changes. */
  uncommitted: z.boolean().optional(),
});

/** What the ask box offers (spec 10, Picking who answers): the Desk composer's lists, plus Claude Code's own aliases. */
export function askOptions() {
  return {
    tools: ["claude-code", "t3"] as const,
    claudeCode: { models: ["haiku", "sonnet", "opus"], efforts: [...EFFORT_LEVELS] },
    t3: {
      instances: [...T3_INSTANCES],
      models: [...COMPOSE_OPTIONS.providers.t3.models],
      efforts: [...COMPOSE_OPTIONS.providers.t3.efforts],
    },
    default: { tool: "claude-code", model: "sonnet", effort: "medium" },
  };
}

const repoBody = z.strictObject({ repo: z.string().min(1).max(1000) });

const pathsBody = z.strictObject({
  paths: z.array(z.string().min(1).max(4096)).max(MAX_PATHS),
});

const viewedBody = z.strictObject({
  viewed: z.boolean(),
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(4096),
        contentKey: z.string().regex(/^[0-9a-f]{20}$/, "not a content key"),
      }),
    )
    .max(5000),
});

function error(code: string, message: string) {
  return { error: { code, message } };
}

/**
 * `/api/review/*` (spec 10, API). Platform failures are 502 with the CLI's message.
 *
 * Local reviews (ADR 0010): the id may be a short form; every route resolves it first and works on
 * the full one, so viewed marks, plans and questions are keyed by the full id. `GET {id}` answers
 * `{pr, diff}` with the canonical id in `pr.id` and `diff.prId`: a page opened with a short id
 * compares it with its own and `replaceState`s. `?uncommitted=1` (on `{id}`, `{id}/head` and
 * `{id}/content`) adds the worktree's uncommitted changes. A path that is not a repo, or an unknown
 * branch, is a 404 with a plain message. `{id}/head` answers `{headSha}` for PRs and MRs, and
 * `{headSha: <tip>, token}` for local ids, where `token` is compared with `pr.headToken`.
 *
 * Plans and questions on local ids (spec 10, Local reviews: AI): `?uncommitted=1` on `{id}/plan`
 * (GET and POST) and `uncommitted: true` in the question body say the page shows the worktree's
 * uncommitted changes, so the plan or question is about the same snapshot commit the page shows.
 */
export function registerReviewRoutes(
  app: Hono,
  service: ReviewService,
  plans: ReviewPlans,
  settings: () => ReviewSettings,
  questions: ReviewQuestions,
): void {
  const guarded =
    (fn: (c: Context, t: ReviewTarget) => Promise<Response> | Response) => async (c: Context) => {
      try {
        const t = await service.resolve(service.target(c.req.param("id") ?? ""));
        return await fn(c, t);
      } catch (e) {
        if (e instanceof ReviewPlatformError) {
          if (e.kind === "too-large") return c.json(error("too-large", e.message), 413);
          return c.json(error("platform", e.message), 502);
        }
        throw e;
      }
    };
  const platformErrors = async (c: Context, fn: () => Promise<unknown>): Promise<Response> => {
    try {
      return c.json(await fn());
    } catch (e) {
      if (e instanceof ReviewPlatformError) return c.json(error("platform", e.message), 502);
      throw e;
    }
  };
  const uncommitted = (c: Context) => c.req.query("uncommitted") === "1";

  // Before `/api/review/:id`, which would take "settings" for an id (the local routes have two segments).
  app.get("/api/review/local/repo", (c) => {
    const path = c.req.query("path") ?? "";
    if (!path) throw new AxiomError("validation", "path is required");
    return platformErrors(c, () => service.localApi.repo(path));
  });

  app.get("/api/review/local/suggestions", (c) =>
    platformErrors(c, async () => ({ repos: await service.localApi.suggestions() })),
  );

  app.post("/api/review/local/paths", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new AxiomError("validation", "request body must be valid JSON");
    }
    const r = pathsBody.safeParse(body);
    if (!r.success) {
      throw new AxiomError(
        "validation",
        r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    }
    return platformErrors(c, async () => ({ paths: await service.localApi.paths(r.data.paths) }));
  });

  // The repo list and Recent tab (spec 10, Repos and Recent). Before `/api/review/:id` too.
  app.get("/api/review/repos", (c) => c.json({ repos: service.repos.list() }));

  app.post("/api/review/repos", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new AxiomError("validation", "request body must be valid JSON");
    }
    const r = repoBody.safeParse(body);
    if (!r.success) throw new AxiomError("validation", "repo is required");
    return c.json({ repo: service.repos.add(r.data.repo) }, 201);
  });

  app.delete("/api/review/repos", (c) => {
    service.repos.remove(c.req.query("repo") ?? "");
    return c.json({ removed: true });
  });

  app.get("/api/review/repos/prs", (c) =>
    platformErrors(c, () => service.repos.openPrs(c.req.query("repo") ?? "")),
  );

  app.get("/api/review/recent", (c) => c.json({ recent: service.repos.recent() }));

  app.get("/api/review/settings", (c) => {
    const s = settings();
    return c.json({ ai: s.ai, plan: s.plan, timeoutMs: s.timeoutMin * 60_000, ask: askOptions() });
  });

  app.get(
    "/api/review/:id",
    guarded(async (c, t) => {
      const view = c.req.query("view") ?? "effective";
      if (view !== "real" && view !== "effective") {
        throw new AxiomError("validation", "view must be real or effective");
      }
      if (t.platform === "local") return c.json(await service.readLocal(t, view, uncommitted(c)));
      return c.json(await service.read(t, view));
    }),
  );

  app.get(
    "/api/review/:id/head",
    guarded(async (c, t) => c.json(await service.head(t, uncommitted(c)))),
  );

  app.get(
    "/api/review/:id/content",
    guarded(async (c, t) => {
      const path = c.req.query("path") ?? "";
      const sha = c.req.query("sha") ?? "";
      if (!path) throw new AxiomError("validation", "path is required");
      if (!SHA.test(sha)) throw new AxiomError("validation", "sha must be a commit id");
      const text = await service.content(t, path, sha);
      if (text === null) return c.json(error("not-found", "no such file at that commit"), 404);
      return c.text(text, 200, { "content-type": "text/plain; charset=utf-8" });
    }),
  );

  app.get(
    "/api/review/:id/viewed",
    guarded(async (c, t) => c.json(service.viewed(t.id))),
  );

  app.put(
    "/api/review/:id/viewed",
    guarded(async (c, t) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new AxiomError("validation", "request body must be valid JSON");
      }
      const r = viewedBody.safeParse(body);
      if (!r.success) {
        throw new AxiomError(
          "validation",
          r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        );
      }
      service.setViewed(t.id, r.data.viewed, r.data.files);
      return c.json(service.viewed(t.id));
    }),
  );

  app.get(
    "/api/review/:id/plan",
    guarded(async (c, t) => c.json(plans.state(t, uncommitted(c)))),
  );

  app.post(
    "/api/review/:id/plan",
    guarded(async (c, t) => {
      const force = c.req.query("force") === "true";
      return c.json(await plans.start(t, force, uncommitted(c)), 202);
    }),
  );

  app.get(
    "/api/review/:id/questions",
    guarded(async (c, t) => c.json(questions.list(t.id))),
  );

  app.post(
    "/api/review/:id/questions",
    guarded(async (c, t) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new AxiomError("validation", "request body must be valid JSON");
      }
      const r = questionBody.safeParse(body);
      if (!r.success) {
        throw new AxiomError(
          "validation",
          r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        );
      }
      return c.json(await questions.ask(t, r.data as Parameters<ReviewQuestions["ask"]>[1]), 202);
    }),
  );
}
