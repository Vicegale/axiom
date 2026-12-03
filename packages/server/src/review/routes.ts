import { AxiomError, EFFORT_LEVELS, type ReviewSettings } from "@axiom/core";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { COMPOSE_OPTIONS } from "../sending.js";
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

/** `/api/review/*` (spec 10, API). Platform failures are 502 with the CLI's message. */
export function registerReviewRoutes(
  app: Hono,
  service: ReviewService,
  plans: ReviewPlans,
  settings: () => ReviewSettings,
  questions: ReviewQuestions,
): void {
  const guarded =
    (fn: (c: Context, id: string) => Promise<Response> | Response) => async (c: Context) => {
      try {
        const t = service.target(c.req.param("id") ?? "");
        return await fn(c, t.id);
      } catch (e) {
        if (e instanceof ReviewPlatformError) {
          if (e.kind === "too-large") return c.json(error("too-large", e.message), 413);
          return c.json(error("platform", e.message), 502);
        }
        throw e;
      }
    };
  const target = (id: string) => service.target(id);

  // Before `/api/review/:id`, which would take "settings" for an id.
  app.get("/api/review/settings", (c) => {
    const s = settings();
    return c.json({ ai: s.ai, plan: s.plan, timeoutMs: s.timeoutMin * 60_000, ask: askOptions() });
  });

  app.get(
    "/api/review/:id",
    guarded(async (c, id) => {
      const view = c.req.query("view") ?? "effective";
      if (view !== "real" && view !== "effective") {
        throw new AxiomError("validation", "view must be real or effective");
      }
      return c.json(await service.read(target(id), view));
    }),
  );

  app.get(
    "/api/review/:id/head",
    guarded(async (c, id) => c.json({ headSha: await service.headSha(target(id)) })),
  );

  app.get(
    "/api/review/:id/content",
    guarded(async (c, id) => {
      const path = c.req.query("path") ?? "";
      const sha = c.req.query("sha") ?? "";
      if (!path) throw new AxiomError("validation", "path is required");
      if (!SHA.test(sha)) throw new AxiomError("validation", "sha must be a commit id");
      const text = await service.content(target(id), path, sha);
      if (text === null) return c.json(error("not-found", "no such file at that commit"), 404);
      return c.text(text, 200, { "content-type": "text/plain; charset=utf-8" });
    }),
  );

  app.get(
    "/api/review/:id/viewed",
    guarded(async (c, id) => c.json(service.viewed(target(id).id))),
  );

  app.put(
    "/api/review/:id/viewed",
    guarded(async (c, id) => {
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
      service.setViewed(target(id).id, r.data.viewed, r.data.files);
      return c.json(service.viewed(target(id).id));
    }),
  );

  app.get(
    "/api/review/:id/plan",
    guarded(async (c, id) => c.json(plans.state(target(id)))),
  );

  app.post(
    "/api/review/:id/plan",
    guarded(async (c, id) => {
      const force = c.req.query("force") === "true";
      return c.json(await plans.start(target(id), force), 202);
    }),
  );

  app.get(
    "/api/review/:id/questions",
    guarded(async (c, id) => c.json(questions.list(target(id).id))),
  );

  app.post(
    "/api/review/:id/questions",
    guarded(async (c, id) => {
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
      return c.json(
        await questions.ask(target(id), r.data as Parameters<ReviewQuestions["ask"]>[1]),
        202,
      );
    }),
  );
}
