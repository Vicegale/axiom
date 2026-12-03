/** What /api/review/:id/questions returns (packages/server/src/review/questions.ts). */
export type AskTool = "claude-code" | "t3";
export type AskSide = "old" | "new";

export interface Citation {
  path: string;
  start: number;
  end: number;
}

export interface ReviewQuestion {
  id: string;
  threadId: string;
  prId: string;
  headSha: string;
  path: string;
  side: AskSide;
  start: number;
  end: number;
  question: string;
  status: "running" | "done" | "failed";
  answer: string | null;
  citations: Citation[];
  tool: AskTool | null;
  model: string | null;
  effort: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
  t3ThreadId: string | null;
  t3Url: string | null;
  checkoutReset: boolean;
  /** Local reviews: asked with the worktree's uncommitted changes shown. */
  uncommitted?: boolean;
}

export interface AskChoice {
  tool: AskTool;
  model: string;
  effort: string;
}

/** POST body: a new thread (path, side, range) or a follow-up (threadId). */
export type AskBody = AskChoice & {
  question: string;
  path?: string;
  side?: AskSide;
  start?: number;
  end?: number;
  threadId?: string;
  /** Local reviews, new threads: the page shows the worktree's uncommitted changes. */
  uncommitted?: boolean;
};
