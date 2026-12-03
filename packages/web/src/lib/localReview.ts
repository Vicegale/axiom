import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { LinkItem } from "../api";
import { hrefs } from "../layouts/shared/routes";
import { parseReviewTarget } from "../review/lib/review-id";

/** What `POST /api/review/local/paths` says about one path (spec 10, Links from the tracker). */
export interface LocalPathInfo {
  path: string;
  /** The main repo; null when the path is not a git repo or worktree on this machine. */
  repo: string | null;
  worktree: string | null;
  linked: boolean;
  branch: string | null;
}

/** Most paths one request takes (the server's limit). */
const BATCH = 200;
/** A page asks once; the answers are reused for a minute, then asked again if still shown. */
const KEEP_MS = 60_000;

interface Slot {
  /** Null when the path is not a repo here (or the request failed). */
  info: LocalPathInfo | null;
  at: number;
  /** A request is out; `info` is the last answer, if any. */
  pending: boolean;
}

const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();
let queued = new Set<string>();
let version = 0;

function changed(): void {
  version++;
  for (const l of listeners) l();
}

async function flush(): Promise<void> {
  const paths = [...queued];
  queued = new Set();
  for (let i = 0; i < paths.length; i += BATCH) {
    const chunk = paths.slice(i, i + BATCH);
    let answer: LocalPathInfo[] = [];
    try {
      const res = await fetch("/api/review/local/paths", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paths: chunk }),
      });
      if (res.ok) answer = ((await res.json()) as { paths: LocalPathInfo[] }).paths;
    } catch {}
    const at = Date.now();
    for (const p of chunk) {
      const info = answer.find((a) => a.path === p);
      slots.set(p, { info: info?.repo ? info : null, at, pending: false });
    }
  }
  changed();
}

/** Asks for the paths nobody has asked about yet; every caller in the same tick shares one request. */
function want(paths: readonly string[]): void {
  const now = Date.now();
  const before = queued.size;
  for (const p of paths) {
    const slot = slots.get(p);
    if (slot && (slot.pending || now - slot.at < KEEP_MS)) continue;
    slots.set(p, { info: slot?.info ?? null, at: now, pending: true });
    queued.add(p);
  }
  if (before === 0 && queued.size > 0) queueMicrotask(() => void flush());
}

/** Forgets every answer (tests). */
export function resetLocalPaths(): void {
  slots.clear();
  queued = new Set();
  changed();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

const absolute = (p: string) => p.startsWith("/");
const PATH_KINDS = new Set(["repository", "worktree", "project"]);

/** The paths of `links` a review could open: repository and worktree links, and project links that are folders. */
export function reviewPathsOf(links: readonly LinkItem[]): string[] {
  const out = new Set<string>();
  for (const l of links) {
    if (PATH_KINDS.has(l.kind) && absolute(l.target)) out.add(l.target);
  }
  return [...out];
}

/** The review id of a path (`local:<path>`), or null when the id cannot carry it. */
export function pathReviewId(path: string): string | null {
  // A `:` would read as the start of a branch.
  if (path.includes(":")) return null;
  const id = `local:${path.length > 1 ? path.replace(/\/+$/, "") : path}`;
  return parseReviewTarget(id) ? id : null;
}

/** The review id of a branch of a repo (`local:<repo>:<branch>`), or null when the id cannot carry it. */
export function branchReviewId(repo: string, branch: string): string | null {
  if (repo.includes(":")) return null;
  const id = `local:${repo}:${branch}`;
  return parseReviewTarget(id) ? id : null;
}

/** The route of a review. */
export function reviewHref(id: string): string {
  return hrefs.reviewOf(id);
}

/**
 * The review route for each link of a topic that has one, by link id: repository and worktree links,
 * and project links, whose path is a repo here (`local:<path>`), and branch links when the topic has a
 * repository link (else a worktree link) that is a repo here (`local:<repo>:<branch>`). Everything
 * else is left out, so it stays plain text.
 */
export function localReviewHrefs(
  links: readonly LinkItem[],
  infoOf: (path: string) => LocalPathInfo | null | undefined,
): Map<number, string> {
  const out = new Map<number, string>();
  const here = (l: LinkItem) => (absolute(l.target) ? infoOf(l.target) : null);
  for (const l of links) {
    if (!PATH_KINDS.has(l.kind) || !here(l)) continue;
    const id = pathReviewId(l.target);
    if (id) out.set(l.id, reviewHref(id));
  }
  const repo =
    ["repository", "worktree"]
      .flatMap((k) => links.filter((l) => l.kind === k))
      .map((l) => here(l)?.repo)
      .find((r): r is string => !!r) ?? null;
  if (repo) {
    for (const l of links) {
      if (l.kind !== "branch") continue;
      const id = branchReviewId(repo, l.target);
      if (id) out.set(l.id, reviewHref(id));
    }
  }
  return out;
}

/** The review route of each link of a topic that opens a local review, by link id. */
export function useLocalReviewHrefs(links: readonly LinkItem[]): ReadonlyMap<number, string> {
  const paths = useMemo(() => reviewPathsOf(links), [links]);
  const key = paths.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `paths`
  useEffect(() => want(paths), [key]);
  const answers = useSyncExternalStore(subscribe, () => version);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `answers` is the lookups changing
  return useMemo(
    () => localReviewHrefs(links, (p) => slots.get(p)?.info ?? null),
    [links, answers],
  );
}
