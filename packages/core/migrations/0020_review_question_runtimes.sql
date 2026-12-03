-- Axiom 0020: review questions on two runtimes (docs/spec/10-review.md, Ask about lines; ADR 0009).
-- `t3_thread_id` is the T3 thread a T3 answer lives in (follow-ups go to the same thread);
-- `checkout_reset` is 1 when the clean-check after a T3 answer found the checkout changed and reset it.
ALTER TABLE review_question ADD COLUMN t3_thread_id TEXT;
ALTER TABLE review_question ADD COLUMN checkout_reset INTEGER NOT NULL DEFAULT 0 CHECK (checkout_reset IN (0, 1));
ALTER TABLE review_question ADD COLUMN cache_read_tokens INTEGER;
ALTER TABLE review_question ADD COLUMN cache_creation_tokens INTEGER;
