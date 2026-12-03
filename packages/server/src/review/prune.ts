import type { DatabaseSync } from "node:sqlite";

export const REVIEW_KEEP_DAYS = 30;
export const REVIEW_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const TABLES: Array<[table: string, column: string]> = [
  ["review_diff", "fetched_at"],
  ["review_content", "fetched_at"],
  ["review_plan", "created_at"],
  ["review_question", "created_at"],
];

/** Deletes cached review rows older than 30 days. Never touches `review_viewed`. Returns rows deleted. */
export function pruneReview(db: DatabaseSync, now: Date): number {
  const cutoff = new Date(now.getTime() - REVIEW_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let n = 0;
  for (const [table, column] of TABLES) {
    n += Number(db.prepare(`DELETE FROM ${table} WHERE ${column} < ?`).run(cutoff).changes);
  }
  return n;
}

/** Runs the prune when the last one was over a day ago (the server's hourly job calls this). */
export class ReviewPruner {
  private last = 0;
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => Date,
  ) {}

  runIfDue(): number {
    const t = this.now();
    if (this.last !== 0 && t.getTime() - this.last < REVIEW_PRUNE_INTERVAL_MS) return 0;
    const n = pruneReview(this.db, t);
    this.last = t.getTime();
    return n;
  }
}
