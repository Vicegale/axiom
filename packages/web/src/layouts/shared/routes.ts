import { useRoute, useSearch } from "wouter";
import { isViewId, type ViewId } from "../../lib/domain";

export type Route =
  | { kind: "all" }
  | { kind: "view"; view: ViewId }
  | { kind: "topic"; slug: string }
  | { kind: "ticket"; slug: string }
  | { kind: "epic"; slug: string }
  | { kind: "doc"; slug: string; linkId: number; path: string | undefined }
  | { kind: "notifications" }
  | { kind: "settings" }
  | { kind: "desk" }
  | { kind: "steward" }
  | { kind: "steward-memory" }
  | { kind: "review"; id: string | undefined }
  | { kind: "unknown" };

export const hrefs = {
  all: "/",
  view: (v: ViewId) => `/view/${v}`,
  topic: (slug: string) => `/topic/${encodeURIComponent(slug)}`,
  /** The document viewer; `path` is a Markdown file relative to the linked document. */
  doc: (slug: string, linkId: number, path?: string) =>
    `/topic/${encodeURIComponent(slug)}/doc/${linkId}${
      path ? `?path=${encodeURIComponent(path)}` : ""
    }`,
  ticket: (slug: string) => `/ticket/${encodeURIComponent(slug)}`,
  epic: (slug: string) => `/epic/${encodeURIComponent(slug)}`,
  notifications: "/notifications",
  settings: "/settings",
  desk: "/desk",
  steward: "/steward",
  stewardMemory: "/steward/memory",
  review: "/review",
  /** One PR or MR, by its review id (`github:owner/repo#12`). */
  reviewOf: (id: string) => `/review/${encodeURIComponent(id)}`,
};

/** The review id in a `/review/:id` route (the router hands the path segment over still encoded). */
export function reviewIdFromParam(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    return param;
  }
}

/** The current location as one of the app's routes. */
export function useAppRoute(): Route {
  const [isAll] = useRoute("/");
  const [isView, viewParams] = useRoute("/view/:view");
  const [isTopic, topicParams] = useRoute("/topic/:slug");
  const [isDoc, docParams] = useRoute("/topic/:slug/doc/:linkId");
  const [isTicket, ticketParams] = useRoute("/ticket/:slug");
  const [isEpic, epicParams] = useRoute("/epic/:slug");
  const search = useSearch();
  const [isNotifs] = useRoute("/notifications");
  const [isSettings] = useRoute("/settings");
  const [isDesk] = useRoute("/desk");
  const [isSteward] = useRoute("/steward");
  const [isStewardMemory] = useRoute("/steward/memory");
  const [isReviewStart] = useRoute("/review");
  const [isReview, reviewParams] = useRoute("/review/:id");
  if (isAll) return { kind: "all" };
  if (isView && viewParams && isViewId(viewParams.view)) {
    return { kind: "view", view: viewParams.view };
  }
  if (isDoc && docParams && /^\d+$/.test(docParams.linkId)) {
    return {
      kind: "doc",
      slug: docParams.slug,
      linkId: Number(docParams.linkId),
      path: new URLSearchParams(search.split("#")[0]).get("path") ?? undefined,
    };
  }
  if (isTopic && topicParams) return { kind: "topic", slug: topicParams.slug };
  if (isTicket && ticketParams) return { kind: "ticket", slug: ticketParams.slug };
  if (isEpic && epicParams) return { kind: "epic", slug: epicParams.slug };
  if (isNotifs) return { kind: "notifications" };
  if (isSettings) return { kind: "settings" };
  if (isDesk) return { kind: "desk" };
  if (isSteward) return { kind: "steward" };
  if (isStewardMemory) return { kind: "steward-memory" };
  if (isReviewStart) return { kind: "review", id: undefined };
  if (isReview && reviewParams) return { kind: "review", id: reviewIdFromParam(reviewParams.id) };
  return { kind: "unknown" };
}
