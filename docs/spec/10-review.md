# 10. Review

- Status: settled (2026-12-03)
- Source: the review flow of Baton (`~/Desktop/Baton Reviews Spec`, sections 1–15). Section numbers in brackets (B3, B8.4 …) point there.

## Intent

The owner, 2026-12-03: add a code review tool to Axiom like Baton's. Only Baton's **review flow** is taken: the page where you read one GitHub PR or GitLab MR. Baton's other pages and everything the review page does with them (PR cards, inbox rows, the bot, groups, "seen", progress shown elsewhere, tracked versus untracked PRs) are not pulled. The review page does not touch Axiom's tracker either: no history entries, no links, no Steward.

You open a PR or MR by pasting its URL. The changed files sit on the left, grouped by kind in reading order; the diff of the selected file is on the right. You tick files as viewed. Comments, approvals and change requests stay on GitHub or GitLab, one click away: Axiom posts nothing to either platform. Two AI features run only when asked: a reading plan that groups the files into topics, and a question about selected lines.

## Decisions

1. **Scope** (owner, 2026-12-03): the review flow only (B1–B15 minus the parts named in Intent). Every slice in the build plan is in the first build: reader, effective diff, reading plan, line questions and folding.
2. **Read-only** (owner, 2026-12-03): Axiom never writes to GitHub or GitLab: no comments, approvals, reviews or viewed marks there.
3. **Way in** (owner, 2026-12-03): a page where the owner pastes a URL. A **Review** entry in the app's navigation opens `/review`, which holds one field: "Paste a GitHub PR or GitLab MR link". A good link routes to `/review/<id>`; anything else shows "Not a PR or MR link." The `/review/<id>` URL is shareable and bookmarkable like any Axiom route. No list of PRs, no recent reviews.
4. **Platforms** (owner, 2026-12-03): GitHub through `gh`, GitLab through `glab`, each with the user's own login on this machine. The GitLab connector is built from the documentation; no live GitLab test is required. See ADR [0007](../adr/0007-review-platform-connectors.md).
5. **Highlighting** (owner, 2026-12-03): Shiki, loaded lazily on the review page only (the document viewer keeps its own highlighter). May change later. See ADR [0008](../adr/0008-review-diff-rendering.md).
6. **No tracker interaction** (owner, 2026-12-03): reviews are not attached to topics, write no history entries and raise no notifications; the review page does not read topics' PR links.
7. **GitHub Enterprise** (owner, 2026-12-03): GitHub links on any host are accepted, since `gh` takes `--hostname`; a host `gh` has no login for fails when loading, with `gh`'s message.
8. **No stepped loading** (owner, 2026-12-03): like Baton, no long-diff loading in steps (B16.1) and no "20 more lines" step (B16.2), for now, **as long as hunks are properly outlined** (see Diff pane, Hunks).
9. **Settings** (owner, 2026-12-03): a Review section on the Settings page for AI on/off, the reading plan's model and effort, and the timeout.
10. **Question runtime on the ask box** (owner, 2026-12-03): the tool that answers a question (T3 or Claude Code), its model and its effort are picked on the ask box itself, not in Settings.
11. **Navigation** (owner, 2026-12-03): a **Review** entry next to Desk and Steward in every layout.

## Behaviour

What follows is Baton's review flow with the changes Axiom needs. Where nothing is said, Baton's behaviour stands as written in the source section.

### Ids and links [B2]

- Ids: `github:<owner>/<repo>#<n>` on github.com, `github:<host>/<owner>/<repo>#<n>` on any other GitHub host, and `gitlab:<host>/<group>/…/<project>!<iid>`. The GitLab id always starts with the host, because `glab` may be logged in to several hosts. URL-encoded in the route: `/review/github%3Aowner%2Frepo%2312`.
- The paste box accepts a PR or MR URL or a raw id. A path of `/<owner>/<repo>/pull/<n>` is GitHub on any host (Decision 7); a path with `/-/merge_requests/<iid>` is GitLab on any host. A host the CLI has no login for fails when loading, with the CLI's message.
- `?file=<path>` behaves as in B2 (first unviewed file otherwise; `replaceState` on select).

### Not taken from Baton

- No viewers, SSO or "Viewing as": the owner is the only reader, so every "requires a viewer" rule, the "No viewer picked" notice and the 403s go. "Each person sees only their own questions" becomes "all questions".
- No groups, bot chips, priority, "tracked/untracked" note, `PUT /api/seen`, progress endpoint (B10 card progress) or PR-list SSE.
- The header keeps the platform's own facts: title (link), repo, number, author, branches, size label, counts, the approval count from the platform, and the right-side View menu, "Comment or approve on GitHub/GitLab ↗" and `?`.

### Page [B3–B5]

- A two-column layout with a resizable splitter between the file list and the diff (Axiom's shared `Splitter`, remembered per browser), sticky file list and sticky diff headers.
- **Narrow screens:** Axiom's web standards baseline (09) applies, so the page works down to about 900 px (the file list collapses with `[`). Baton has no narrow layout (B16.9).
- Notices as B5, minus the untracked and viewer ones. **New commits [B1.5]:** while the page is open, the server checks the PR's head every 60 s (one `gh`/`glab` call) and the page shows "New commits were pushed since you opened this." with Reload. The page stays on the head it loaded.

### File list [B6]

As B6: progress bar and counts (lock files not counted), filter, list menu (By type / By folder / By reading plan; Inside each type; Hide viewed), the eleven kinds in reading order with Baton's path rules (B6.3, ported with its tests), the folder tree, file rows, empty states.

### Reading plan [B7]

As B7, run as a headless Claude Code call (ADR [0009](../adr/0009-review-model-calls.md)): no tools, the prompt carries the files and patches (150,000 chars in total, 12,000 per file), the reply is JSON checked against the PR's real files with Baton's rules (B7.3). One plan per (PR, head). The bar shows the model's name.

### Diff pane [B8]

As B8: split/unified with the same width rule, real/effective (effective by default, with the fall-back reasons), wrap, hide whitespace, outline new files; Shiki highlighting of the whole file at head and base, cached in the browser for the visit; changed words; context gaps; line numbers; big files (over 400 changed lines) behind "Load diff" (rendered all at once when opened, Decision 8); the no-patch and 1,000,000-char limits; folding with Tree-sitter (Java, TypeScript, TSX, JavaScript, Python, Go, Rust), fold methods, expand to method; previous/next file.

**Hunks** (Decision 8): every hunk is outlined. It opens with a header row showing its ranges and the section text from the patch (`@@ -40,7 +40,9 @@ class Parser`), with the "Expand to method" button when it applies; the hunk's rows sit inside a visible frame, so where one hunk ends and the next begins is clear in unified and split; between hunks, and after the last, the gap row shows "⋯ Show N unchanged lines" (B8.3), which opens the whole gap. Once a gap is opened, the hunks on either side join into one frame.

### Ask about lines [B9]

As B9, without the viewer requirement. Each question runs in a read-only checkout of the repo at the PR's head.

**Picking who answers** (Decision 10): the ask box (new question and follow-up) has three pickers next to Send: the tool (**Claude Code** or **T3**), the model and the effort, the same pickers and lists as the Desk composer (for T3: the provider instances and models T3 allows). The last choice is remembered per browser; the first default is Claude Code · Sonnet · medium. A follow-up defaults to its thread's choice. Each turn shows the tool, model and time taken.

- **Claude Code:** a headless call (ADR [0009](../adr/0009-review-model-calls.md)) with the checkout as its working folder, `Read`, `Grep` and `Glob` only, up to 40 turns, in the review queue.
- **T3:** a T3 thread started in the checkout with the chosen provider, model and effort, an output schema for the answer, and its title naming the PR and lines (ADR 0009). The thread stays in T3, so the owner can open it there. T3 runs it outside Axiom's queue. T3's CLI cannot limit the thread to reading, so the prompt says so and Axiom checks the checkout is still clean afterwards (and resets it if not).

 Selected lines are rebuilt on the server from the stored patch. Answers render with Axiom's existing Markdown and lazy Mermaid components, with citation chips. Checkouts follow B9.2 (one blob-less clone per repo, one worktree per head, pruned after 2 days unused, fall back to the PR/MR head ref, hooks off, symlinks off, LFS smudge skipped, no prompts, 10-minute git timeout), under `~/.local/share/axiom/review/repos`. On GitHub the credential reaches git through `gh auth git-credential`, set with `GIT_CONFIG_*` environment variables and never written into a config; on GitLab git uses the owner's own credential set-up for the host (`glab` has no credential command; see ADR 0007).

Questions do not depend on the plan endpoint (B16.5): the page learns whether AI is on from its own settings call.

### Viewed marks [B10]

As B10 for one person: one tick per (PR, path) with Baton's content key (first 20 hex chars of SHA-256 of the patch, or of status, previous path and counts). Ways to tick, `v` jump-to-next, `all` on headings. Ticks update in the page first; **a failed save rolls the tick back and shows the error** (B16.8 left it on screen).

### Keyboard [B11]

As B11: `j` `k` `]` `v` `s` `?` `Esc`, ignored while typing or with Ctrl, Cmd or Alt held.

### Storage [B12]

- Browser (per-browser conveniences, wrapped in try/catch): `axiom-review-layout` (explicit split or unified), `axiom-review-view` (diffView, wrap, ignoreWhitespace, outlineNewFiles, groupBy, typeOrder, hideViewed).
- SQLite (one migration): `review_diff`, `review_content`, `review_viewed`, `review_plan`, `review_question`, keyed as in B12 (without a viewer column). The server's daily job deletes diff, content, plan and question rows older than 30 days, never viewed marks. On start, any question still running is marked failed ("Axiom restarted before the answer came").
- Memory: running and failed plan jobs, the head-check results.

### API [B13]

Under `/api/review/`, as B13 without the `{viewer}` path segments, the progress endpoint and `/api/seen`: `GET {id}?view=`, `GET {id}/content?path=&sha=`, `GET|PUT {id}/viewed`, `GET|POST {id}/plan`, `GET|POST {id}/questions`, plus `GET {id}/head` (the new-commits check) and `GET /api/review/settings` (`{ai: boolean}`, the plan model, and the tools, models and efforts the ask box offers). Platform failures return 502 with the CLI's message. How each platform is read: ADR [0007](../adr/0007-review-platform-connectors.md).

### Settings [B15]

On Axiom's Settings page, a **Review** section (Decision 9): AI on or off (default on, since the owner's Claude Code login is always present), model and effort for the reading plan (default Sonnet, medium), per-call timeout (default 5 min). Question models are picked on the ask box (Decision 10). The patch limits stay constants. Review Claude Code calls run one at a time in their own queue, separate from Steward's.

## Open questions

1. GitHub Enterprise hosts: `gh` supports them; should the paste box accept non-`github.com` GitHub links? (Default: no, github.com only.)
   - Answered 2026-12-03: yes, if `gh` accepts it (Decision 7).
2. Baton's unbuilt parts (B16.1 long diffs in steps, B16.2 "20 more lines" step): leave out like Baton, or add? (Default: leave out.)
   - Answered 2026-12-03: leave out for now, as long as hunks are properly outlined (Decision 8).
3. The Review section on the Settings page and its defaults (Decisions above say Sonnet, medium, AI on): OK?
   - Answered 2026-12-03: OK for the plan; the question's tool (T3 or Claude Code), model and effort are picked on the ask box (Decisions 9, 10).
4. Navigation: a **Review** entry next to Desk and Steward in every layout. OK?
   - Answered 2026-12-03: yes (Decision 11).
5. T3 questions: does `t3 thread start <path inside the project>` run the thread in that folder, or in the project's root? If the root, Axiom registers each checkout as its own T3 project, or names the checkout's path in the prompt. R7 checks this first.
   - Answered 2026-12-03 (R7 probe): the thread runs in the project's root, not the sub-folder. Axiom registers one T3 project, "Axiom review checkouts", for `<dir of the Axiom DB>/review/repos` and names the checkout's absolute path in the prompt. T3 threads run in that project's runtime mode (full access), so the clean-check after each answer stays essential.
