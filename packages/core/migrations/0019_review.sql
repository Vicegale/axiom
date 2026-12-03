-- Axiom 0019: the review page (docs/spec/10-review.md, Storage; docs/plan/review.md, slice R1).
-- Keyed as in the Baton source spec (B12) without a viewer column: the owner is the only reader.
-- R1 uses review_diff, review_content and review_viewed; review_plan (R6) and review_question (R7)
-- are created now so those slices need no migration of their own (they may add columns).
-- Timestamps are ISO-8601 UTC text. The daily job deletes rows older than 30 days from every table
-- here except review_viewed.

-- One diff per (PR, head, view, effective base). `effective_base` is '' for the real view.
-- `files` is a JSON array of {path, previousPath, status, additions, deletions, patch}; the file
-- kind and content key are computed when the diff is read, never stored.
CREATE TABLE review_diff (
  pr_id TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  view TEXT NOT NULL CHECK (view IN ('real', 'effective')),
  effective_base TEXT NOT NULL DEFAULT '',
  base_sha TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
  note TEXT,
  files TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (pr_id, head_sha, view, effective_base)
);
CREATE INDEX review_diff_fetched ON review_diff (fetched_at);

-- File text at a commit. `repo` carries the platform and host: 'github:github.com/o/r'.
CREATE TABLE review_content (
  repo TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (repo, commit_sha, path)
);
CREATE INDEX review_content_fetched ON review_content (fetched_at);

-- One tick per (PR, path) with the content key it was ticked at. Never pruned.
CREATE TABLE review_viewed (
  pr_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content_key TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (pr_id, path)
);

-- One reading plan per (PR, head) (R6).
CREATE TABLE review_plan (
  pr_id TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'failed')),
  plan TEXT,
  adjustments TEXT,
  error TEXT,
  model TEXT,
  cost_usd REAL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_creation_tokens INTEGER,
  duration_ms INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY (pr_id, head_sha)
);
CREATE INDEX review_plan_created ON review_plan (created_at);

-- Questions about selected lines (R7). `thread_id` is the id of the thread's first question.
CREATE TABLE review_question (
  id TEXT PRIMARY KEY,
  pr_id TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  path TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  thread_id TEXT NOT NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  answer TEXT,
  citations TEXT,
  runtime TEXT CHECK (runtime IS NULL OR runtime IN ('claude-code', 't3')),
  model TEXT,
  effort TEXT,
  cost_usd REAL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  started_at TEXT,
  finished_at TEXT,
  duration_ms INTEGER,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX review_question_pr ON review_question (pr_id, created_at);
CREATE INDEX review_question_thread ON review_question (thread_id);
CREATE INDEX review_question_status ON review_question (status);
