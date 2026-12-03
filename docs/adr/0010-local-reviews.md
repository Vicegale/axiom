# 0010. Local reviews read git directly, with uncommitted changes as a snapshot commit

- Status: accepted
- Date: 2026-12-03
- Spec section: docs/spec/10-review.md (Local reviews, Decisions 12–16)

## Context

The owner asked to point the review page at a local repo and branch and see its diff against another branch, following worktrees, optionally with uncommitted files, and to jump there from the tracker (spec 10, Intent, 2026-12-03). The review page is built around `ReviewPlatform` (ADR 0007): details, head, real diff, effective diff, file text at a commit. Everything downstream (file list, viewed content keys, plan, questions, Shiki per sha) assumes the head is a commit.

## Decision

A third `ReviewPlatform`, `LocalPlatform`, runs `git` with `execFile` (no shell), `-C <repo>`, a 30 s timeout, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` (so status does not refresh the owner's index) and `core.fsmonitor=false`, `core.hooksPath=/dev/null` through `GIT_CONFIG_*`. Git 2.38 or newer (`merge-tree --write-tree`); this machine has 2.56.

| Need | Call |
| --- | --- |
| Main repo | `git rev-parse --path-format=absolute --git-common-dir` from the given path; the main worktree is the first entry of `git worktree list --porcelain` |
| Default base | `git symbolic-ref --short refs/remotes/origin/HEAD` (strip `origin/`), else `main`, else `master`, else the current branch of the main worktree |
| Branches | `git for-each-ref --sort=-committerdate --format=… refs/heads`, joined with `git worktree list --porcelain` (`branch refs/heads/…` → worktree path) |
| Real diff | `git merge-base <base> <head>`, then `git diff --no-color --find-renames -z --raw --numstat` and `git diff -U3 --no-color --find-renames <mb> <head>`, split into per-file patches; binary files have no patch |
| Effective diff | `git merge-tree --write-tree --no-messages <base> <head>`: exit 0 → the tree, compared with `<base>`'s tip; exit 1 → the conflicts reason |
| File text | `git cat-file blob <sha>:<path>` (size checked first with `cat-file -s`) |
| Head check | `git rev-parse refs/heads/<branch>`; with uncommitted on, plus `git status --porcelain=v2 -z --untracked-files=all` of the worktree, hashed together with the size and mtime of each path it lists (status alone does not move when an already-modified file is edited again) |

**Uncommitted changes as a snapshot commit.** With the switch on and the branch checked out, Axiom builds a commit of the worktree without touching the owner's index or files: `GIT_INDEX_FILE=<Axiom temp file> git read-tree <branch tip>`, `git add -A` (honours `.gitignore`), `git write-tree`, `git commit-tree <tree> -p <tip> -m "Axiom snapshot"`. The commit is a dangling object in the repo's object store (like `git stash create`), never referenced, so `git gc` removes it later. That sha is the review's head: the diffs, file text, content keys, plan and question copy all work as for a commit. A snapshot is rebuilt only on a page load, not by the 5 s check. The commit is dated like the tip and has a fixed author, so the same worktree gives the same sha again (a plan per head survives a reload); a worktree identical to the tip gets no commit, and its head is the tip.

**Question copies.** `git archive <sha> | tar -x` into `<db dir>/review/repos/local/<repo hash>/<sha>/` (inside the T3 project of 10 Open question 5), pruned after 2 days unused like checkouts. Claude Code uses the owner's worktree itself when the review shows uncommitted changes (Read, Grep, Glob only), otherwise the copy; T3 always the copy, so its clean-check never resets the owner's files. Built in slice L3: the copy is extracted to a temporary folder and renamed; a fingerprint of the copy (paths, types, modes, sizes, mtimes) beside it stands in for `git status`, since the copy has no `.git`; a changed copy is deleted and exported again; every delete goes through `assertCopyPath`, which accepts only `<root>/local/<hash>/<sha>` with no link on the way. `git archive` honours `export-ignore` and `export-subst` in the repo's `.gitattributes`, so a copy can lack files marked `export-ignore`.

## Alternatives considered

- **Diff against the working tree directly** (`git diff <mb>` with no second commit) and read files from disk: no objects written, but the effective diff, content keys and question copies would each need a second, non-commit code path.
- **`git stash create`**: misses untracked files and reads the owner's real index.
- **A `git worktree add` per review**: registers worktrees in the owner's repo, visible in `git worktree list`.

## Consequences

- `git merge-tree --write-tree` also writes (dangling) tree objects into the repo's object store, like the snapshot commit; nothing refers to them.
- A base branch with no local copy falls back to `origin/<name>` (a clone that only fetched `origin/main`).
- Built in slice L1: the endpoints and shapes are in `packages/server/src/review/routes.ts` (comment above `registerReviewRoutes`). `GET {id}` answers `{pr, diff}` where `pr` is a `LocalDetails` (`platform: "local"`) with the canonical id; `GET {id}/head` answers `{headSha: <tip>, token}` for local ids, `token` being compared with `pr.headToken`.
- Axiom writes dangling objects into the repo's object store when the switch is on. Nothing refers to them; `git gc` prunes them (default 2 weeks).
- Paths containing `:` cannot be used in ids (the id splits on the last `:`).
- Local diffs are not cached in SQLite; a moved or deleted repo just fails to load ("Not a git repo on this machine.").
- Only this machine: paths from other environments are never resolved (Decision 16).
