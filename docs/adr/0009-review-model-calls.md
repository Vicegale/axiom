# 0009. Review plans run as headless Claude Code calls; line questions run in Claude Code or T3

- Status: accepted
- Date: 2026-12-03
- Spec section: docs/spec/10-review.md

## Context

The review page (10) has two AI features that run only when asked: a reading plan (one call, no repo access needed) and questions about selected lines (needs to read the repo at the PR's head). Baton runs both through the `claude` CLI with a service-wide semaphore of 1, on Bedrock or a laptop login. Axiom already runs headless Claude Code calls for summaries and Steward (ADR 0006): the owner's subscription login, no API key, `AXIOM_INTERNAL=1` so Axiom's own hooks ignore the call.

## Decision

- Both features use `spawnClaude` (`packages/server/src/claude.ts`) with `claude -p --model <m> --effort <e> --no-session-persistence --output-format json --setting-sources "" --strict-mcp-config` (no user settings, no connectors), and `--json-schema` for the reply's shape, with the model and effort from the Review settings and the per-call timeout (default 5 min).
- **Plan:** no tools (`--tools ""`), run in a scratch folder. The prompt carries the PR's files and patches (B7.3 caps) with patch content marked as data; the reply is JSON that the server checks against the PR's real files (B7.3 rules) before storing.
- **Questions, Claude Code:** run with the checkout as the working folder, `--tools Read,Grep,Glob`, `--permission-mode dontAsk`, and a 40-turn cap (`--max-turns 40`; the flag is not in this Claude Code's `--help`, so R7 verifies it and otherwise relies on the timeout). The reply is JSON (answer Markdown, citations) checked as B9.2: answer capped at 12,000 chars, citations must name real files inside the checkout, at most 8, each at most 400 lines.
- **Questions, T3** (owner, 2026-12-03: the tool, model and effort are picked on the ask box): `t3 thread start <project> - --title "Review <id> · <path>:<lines>" --provider <instance> --model <m> --option effort=<e> --output-schema <answer schema file> --wait --json`, run by the server without blocking the page; the answer is the `output` field, checked with the same rules. The project is a T3 project Axiom registers once (`t3 project add`) for its review checkouts folder; whether the thread then works inside the given checkout or needs the path named in the prompt is checked first in R7 (10, Open question 5). A follow-up goes to the same T3 thread (`t3 thread send`), and its reply is read with `t3 thread show --json`. T3's CLI cannot restrict a thread to read-only tools, so the prompt says so and Axiom runs `git status --porcelain` on the checkout afterwards, resetting it if anything changed. These threads stay in T3 for the owner to open.
- One Claude Code review call at a time, in a queue of its own (Steward's wakes and the Desk summaries keep theirs). Token use is stored per call from `modelUsage`.

## Alternatives considered

- **Running questions in a T3 thread** the owner could watch: heavier, leaves threads behind, and ties the review page to T3.
- **A shared queue with Steward:** simpler, but a Steward wake (up to 10 min) would hold up a question the owner is waiting on.

## Consequences

- A T3 question may use whatever its provider allows (including edits and commands) inside the disposable checkout; the clean-check limits the damage to that checkout, not to any real repo.
- T3 questions leave threads behind in T3 (one per question thread), titled so they are easy to find or archive.

- Every call pays Claude Code's baseline context (about 38k tokens measured for ADR 0006); acceptable for calls the owner asks for one at a time.
- No connectors or user settings reach these calls, so a question can only read the checkout.
- The model never writes to Axiom's database; the server validates and stores its JSON.
