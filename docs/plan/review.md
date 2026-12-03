# Build plan: the review page (spec 10)

- Status: approved (2026-12-03)
- Created: 2026-12-03
- Builds: 10 Review. Out of scope: everything outside Baton's review flow (see 10 Intent), writing to GitHub or GitLab.

## How it is built

This thread orchestrates and reviews; Sonnet (high) workers build each slice in a worktree under `~/.t3/worktrees/axiom/<slice>`, at most two at once. Every UI slice gets a browser check on a real public GitHub PR before it counts as done. GitLab is built from the `glab` and GitLab API documentation and tested with a fake `glab` binary only (owner, 2026-12-03). Each slice is a task on topic `axiom-review`.

## Slices

| Slice | What | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| R0 | **Spec and ADRs.** 10-review.md, ADRs 0007 (connectors), 0008 (rendering), 0009 (model calls), this plan. | S | – | Owner settles 10 and accepts the ADRs. |
| R1 | **Platform connectors and the real diff.** `ReviewPlatform` interface with GitHub (`gh api --hostname`, any host) and GitLab (`glab api`) implementations (ADR 0007); id and URL parsing (`parseReviewTarget`); PR/MR details; the real diff (files, patches, statuses, counts, truncation); file text at a commit; the FileKinds port (B6.3) with its tests; content keys; migration 0019 (`review_diff`, `review_content`, `review_viewed`, `review_plan`, `review_question`); `GET /api/review/{id}`, `/content`; the daily prune. | L | R0 | Tests with fake `gh` and `glab` binaries and recorded JSON; a real public GitHub PR read end to end through the API. |
| R2 | **Page and file list.** Review entry next to Desk and Steward in every layout, `/review` paste box, `/review/:id` route with `?file=`; header; notices (B5 minus untracked/viewer); file list: progress, filter, list menu (by type, by folder; inside-each-type orders; hide viewed), headings with `all`, rows, empty states; splitter; narrow layout (09 baseline). | M | R1 | Tests; browser check, both themes, 1440 px and 900 px. |
| R3 | **Diff pane.** Patch parsing into hunks and rows; hunks outlined (header row with ranges and section text, framed rows, gap rows between; 10 Decision 8); unified and split (width rule with hysteresis, saved choice, added/deleted always unified); context gaps from the head file; word marks; wrap; hide whitespace; big files behind Load diff; no-patch and size notices; Shiki lazy chunk (ADR 0008) with both themes and per-visit cache; previous/next file; View menu. | L | R2 | Tests on the diff model (pairing, gaps, whitespace merge, base line numbers); browser check on a PR with renames, a big file and a binary. |
| R4 | **Viewed and keys.** `GET/PUT /viewed`, ticks from row, header, `v` (mark and jump, wrap around), `all`; `changed` chips; rollback on a failed save; hide viewed; `j k ] s ? Esc`; shortcuts panel. | M | R3 | Tests (content key invalidation on a new push, rollback); browser check of every key. |
| R5 | **Effective diff and new commits.** GitHub: compare the test merge's first parent with `merge_commit_sha` when its second parent is the head; GitLab: the MR's merge ref against its target commit (ADR 0007). Fall-back reasons; stored per head and effective base; the last stored diff stands in when the platform can't be read. `GET {id}/head` and the 60 s new-commits banner. | M | R1 (UI bits after R2) | Tests with fakes for each fall-back reason; browser check on a stacked or behind-base PR. |
| R6 | **Reading plan.** Review settings section (AI on/off, plan model and effort, timeout); review call queue; plan job (`POST/GET /plan`, `force`), prompt and caps, JSON schema, validation (B7.3), `review_plan`; plan bar states with live counter and 2.5 s poll; By reading plan grouping with sub-headings and "Not in the plan"; topic picker following `j`/`k`/`v`. | M | R2 (and R1) | Tests with a fake `claude`; one real plan on a real PR checked by hand. |
| R7 | **Ask about lines.** Checkouts (blob-less clone, worktree per head, ref fall-back, 2-day prune, credential helper through `GIT_CONFIG_*`, hooks/symlinks/LFS off, 10 min timeout); question jobs (B9.2 limits, follow-ups with the last 6 turns, restart → failed) on two runtimes: Claude Code (headless, review queue) and T3 (`t3 thread start … --output-schema --wait --json`, follow-ups with `t3 thread send`, clean-check of the checkout; first check 10 Open question 5); line selection, ask box with tool / model / effort pickers (the Desk composer's lists, last choice remembered), threads (collapse, stale marks, live counter, 3 s poll), Markdown + Mermaid answers, citation chips. | L | R3, R6 (settings and queue) | Tests with a fake `claude` and a local bare repo; one real question per runtime (Claude Code and T3) on a real PR checked by hand; browser check. |
| R8 | **Folding.** `web-tree-sitter` lazy chunk with the seven grammars; fold ranges (B8.4 kinds, three-line minimum); gutter arrows, folded rows with changed-line counts; Fold methods / Unfold all; Expand to method; Outline new files. | M | R3 | Tests on fold ranges per language; browser check on a Java and a TypeScript file. |

Order: R1; then R2; then R3 with R5 and R6's back end alongside; then R4, R7 and R8 (two at a time).

## Open questions

See 10-review.md, Open questions.
