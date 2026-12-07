-- Axiom 0022: the owner's message behind a thread's latest reply (Desk, 2026-12-07).
-- `last_prompt` is what the owner last sent the thread (Claude Code's UserPromptSubmit, or T3's
-- user message of the reply's run); the Desk shows it above the reply when it is not newer than it.
ALTER TABLE thread ADD COLUMN last_prompt TEXT;
ALTER TABLE thread ADD COLUMN last_prompt_at TEXT;
