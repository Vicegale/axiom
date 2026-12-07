-- Axiom 0023: the repos the owner looks for PRs in, and the PRs they opened (docs/spec/10-review.md,
-- Repos and Recent, 2026-12-07). `repo` is `<platform>:<host>/<project>` as in review_content.
-- Neither is pruned by age: repos stay until the owner removes them; recent keeps the newest 50.
CREATE TABLE review_repo (
  repo TEXT PRIMARY KEY,
  added_at TEXT NOT NULL,
  -- When a PR of this repo was last opened, or the repo was added.
  used_at TEXT NOT NULL
);

CREATE TABLE review_recent (
  pr_id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  state TEXT NOT NULL,
  draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1)),
  opened_at TEXT NOT NULL
);
CREATE INDEX review_recent_opened ON review_recent (opened_at);
