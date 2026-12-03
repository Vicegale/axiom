-- Axiom 0021: questions on local reviews (docs/spec/10-review.md, Local reviews: AI; Decision 15).
-- `uncommitted` is 1 when the question was asked with the worktree's uncommitted changes shown (the
-- head is a snapshot commit). It is the thread's folder choice: Claude Code answers in the owner's
-- worktree for such a thread, in a throwaway copy otherwise; follow-ups keep it.
ALTER TABLE review_question ADD COLUMN uncommitted INTEGER NOT NULL DEFAULT 0 CHECK (uncommitted IN (0, 1));
