# 0007. Review reads GitHub through `gh` and GitLab through `glab`

- Status: accepted
- Date: 2026-12-03
- Spec section: docs/spec/10-review.md

## Context

The review page (10) reads one PR or MR: its details, changed files and patches, file text at a commit, the test merge for the effective diff, the current head for the new-commits check, and (for line questions) a git checkout. Baton uses a GitHub App token and a GitLab group token. Axiom runs for one person on their own machine; Steward already reads GitHub through `gh` (`packages/server/src/steward/gh.ts`). The owner asked for GitLab through `glab`, built from its documentation without a live test (2026-12-03). Everything is read-only (10, Decision 2).

## Decision

A `ReviewPlatform` interface in the server with two implementations. Both shell out with `execFile` (no shell), a 30 s timeout, prompts off, and the working folder set to a scratch folder so neither CLI picks up a repository from the current directory. Only GET requests are made.

### GitHub (`gh`, any host)

Reuses `runGh`/`ghJson` and their error kinds (`missing`, `auth`, `rate-limit`, `not-found`). Every call passes `--hostname {host}` (`github.com` unless the id names another host; owner, 2026-12-03: GitHub Enterprise links are accepted when `gh` accepts them).

| Need | Call |
| --- | --- |
| Details | `gh api repos/{o}/{r}/pulls/{n}`: title, `user.login`, `head.sha/ref`, `base.sha/ref`, `merge_commit_sha`, `mergeable`, `state`, `draft`, `changed_files`, `html_url` |
| Approvals | `gh api --paginate --slurp repos/{o}/{r}/pulls/{n}/reviews`: count of users whose latest review is `APPROVED` |
| Real diff | `gh api --paginate --slurp "repos/{o}/{r}/pulls/{n}/files?per_page=100"` (up to 3,000 files; truncated when fewer than `changed_files`); base = `merge_base_commit.sha` from `repos/{o}/{r}/compare/{base}...{head}` |
| Effective diff | `repos/{o}/{r}/commits/{merge_commit_sha}`: valid only when `parents[1].sha` is the head; then `repos/{o}/{r}/compare/{parents[0]}...{merge_commit_sha}` (300-file cap marks it truncated) |
| File text | `gh api -H "Accept: application/vnd.github.raw" "repos/{o}/{r}/contents/{path}?ref={sha}"` |
| Head check | `.head.sha` of the details call |
| File link | `{html_url}/files#diff-{sha256(path)}` |
| Checkout auth | git runs with `credential.helper=!gh auth git-credential` (for the PR's host) set through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, so no config file is written |

### GitLab (`glab`, any host)

`glab api --hostname {host} <path>` with the project as its URL-encoded full path (`group%2Fsub%2Fproject`, per the REST docs' namespaced paths), never `glab`'s `:fullpath` placeholders. Query parameters go in the path's query string, because `-f`/`-F` turn a request into a POST unless `-X GET` is given. Environment: `GLAB_NO_PROMPT=1`, `NO_COLOR=1`. Authentication is whatever `glab` has for that host (keyring or `~/.config/glab-cli/config.yml`); note that `GITLAB_TOKEN` only applies to hosts glab already trusts, so a host must be logged in with `glab auth login --hostname {host}`. `glab` documents only its 429 behaviour, so errors are sorted from stderr text like `gh`'s (401/`unauthorized` → auth, 403/404 → "no such MR, or your glab login has no access", 429 → rate-limit, ENOENT → missing).

| Need | Call |
| --- | --- |
| Details | `projects/{p}/merge_requests/{iid}`: title, `author.username`, `source_branch`, `target_branch`, `sha`, `diff_refs {base_sha, start_sha, head_sha}`, `state`, `draft`, `detailed_merge_status`, `has_conflicts`, `changes_count` (a string, `"1000+"` when capped), `web_url` |
| Approvals | `projects/{p}/merge_requests/{iid}/approvals`: length of `approved_by` (all tiers) |
| Real diff | `glab api --paginate "projects/{p}/merge_requests/{iid}/diffs?per_page=100"` (pages merged into one array). Per file: `old_path`, `new_path`, `new_file`, `renamed_file`, `deleted_file`, `diff`, `collapsed`, `too_large`. GitLab sends no per-file counts, so additions and deletions are counted from the patch. A `collapsed` or `too_large` file gets the no-patch notice; the list is truncated when fewer files come back than `changes_count`, or it ends in `+`. Base = `diff_refs.base_sha`, head = `diff_refs.head_sha` |
| Effective diff | `projects/{p}/merge_requests/{iid}/merge_ref` → `commit_id` (400 "not mergeable" → the conflicts reason); `projects/{p}/repository/commits/{commit_id}`: valid only when `parent_ids[1]` is the head; then `projects/{p}/repository/compare?from={parent_ids[0]}&to={commit_id}&straight=true` (`compare_timeout` or collapsed files mark it truncated). `state` other than `opened` → the "only an open MR" reason |
| File text | `projects/{p}/repository/files/{encoded path}?ref={sha}` (JSON, base64 `content`, `size` checked against the 1,000,000-char limit before decoding). The JSON form avoids `glab api` reformatting a raw JSON file |
| Head check | `sha` of the details call |
| File link | `{web_url}/diffs#{sha1(path)}`. The anchor is not in GitLab's docs (Baton uses it); a wrong anchor still opens the diffs tab |
| Checkout auth | git uses the owner's own credential set-up for that host. `glab` has no `git-credential` command; `glab auth login --hostname {host} --setup-git-credential-helper` installs it. A failed clone shows that command |

## Alternatives considered

- **Direct REST calls with tokens in Axiom's settings** (as Baton does): Axiom would store secrets and handle refresh; the CLIs already hold the owner's logins.
- **`glab mr view -F json` / `glab mr diff --raw`**: the JSON field list is undocumented and the raw diff has no per-file flags; `glab api` against documented REST endpoints is more predictable.
- **GitLab's `/changes` endpoint**: deprecated since 15.7.

## Consequences

- No live GitLab test (owner, 2026-12-03): the GitLab side is tested against a fake `glab` that replays JSON shaped like the documented responses. Things the docs leave open (stderr wording, `--paginate` merging for REST arrays, the file anchor, the merge ref's staleness) are handled defensively and listed here for the first real use.
- `gh` and `glab` must be installed and logged in; the page shows the CLI's message when they are not. `glab` is not installed on this machine today.
- GitHub Enterprise hosts work the same way as github.com, through `gh --hostname`; untested here (no Enterprise login on this machine).
