/** Review ids and links (docs/spec/10-review.md, "Ids and links"). Pure, so the web can share it.
 *  Byte-for-byte copy of packages/core/src/review-id.ts after this line (the browser bundle cannot
 *  import the Node-only core package); lib/review-id.test.ts fails when the two drift. */

export type RemotePlatformName = "github" | "gitlab";
export type ReviewPlatformName = RemotePlatformName | "local";

/** A GitHub PR or GitLab MR. */
export interface RemoteReviewTarget {
  /** `github:<owner>/<repo>#<n>`, `github:<host>/<owner>/<repo>#<n>` or `gitlab:<host>/<group>/…/<project>!<iid>`. */
  id: string;
  platform: RemotePlatformName;
  host: string;
  /** `owner/repo` on GitHub, `group/…/project` on GitLab. */
  project: string;
  number: number;
}

/**
 * A branch of a repo on this machine (spec 10, Local reviews). The full id is
 * `local:<repo>:<branch>...<base>`; the short forms `local:<path>:<branch>` (`base` null) and
 * `local:<path>` (`branch` and `base` null) are resolved by the server, which answers with the full id.
 */
export interface LocalReviewTarget {
  id: string;
  platform: "local";
  /** The repo's main worktree in a full id; any folder inside the repo or one of its worktrees in a short form. */
  repo: string;
  branch: string | null;
  base: string | null;
}

export type ReviewTarget = RemoteReviewTarget | LocalReviewTarget;

const GITHUB_HOST = "github.com";
/** Path segments after the number that a PR link may carry (`/files`, `/diffs/…`). */
const GITHUB_TAIL = new Set(["files", "commits", "checks", "changes"]);
const GITLAB_TAIL = new Set(["diffs", "commits", "pipelines", "changes", "files"]);

function positiveInt(s: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  return Number(s);
}

function make(
  platform: RemotePlatformName,
  host: string,
  project: string,
  number: number,
): RemoteReviewTarget {
  const id =
    platform === "github"
      ? host === GITHUB_HOST
        ? `github:${project}#${number}`
        : `github:${host}/${project}#${number}`
      : `gitlab:${host}/${project}!${number}`;
  return { id, platform, host, project, number };
}

const SEGMENT = /^[A-Za-z0-9_.~-]+$/;
const HOST = /^[A-Za-z0-9.-]+(:\d+)?$/;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
const BRANCH_BAD = /[\s~^:?*[\\\x00-\x1f\x7f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
const PATH_BAD = /[:\x00-\x1f\x7f]/;

/** A git branch name Axiom accepts in an id: a conservative reading of `git check-ref-format`. */
export function validBranchName(b: string): boolean {
  return (
    b.length > 0 &&
    b.length <= 255 &&
    !BRANCH_BAD.test(b) &&
    !b.startsWith("-") &&
    !b.startsWith("/") &&
    !b.endsWith("/") &&
    !b.endsWith(".") &&
    !b.endsWith(".lock") &&
    !b.includes("..") &&
    !b.includes("@{") &&
    !b.includes("//") &&
    b !== "@" &&
    !b.split("/").some((c) => c.startsWith(".") || c.endsWith(".lock"))
  );
}

/** An absolute folder path an id can carry (no `:`, which splits the id). */
function validRepoPath(p: string): boolean {
  return p.startsWith("/") && p.length <= 4096 && !PATH_BAD.test(p);
}

/** `local:<repo>:<branch>...<base>`, `local:<path>:<branch>` or `local:<path>`. */
function parseLocal(rest: string): LocalReviewTarget | null {
  const colon = rest.lastIndexOf(":");
  const repo = colon < 0 ? rest : rest.slice(0, colon);
  if (!validRepoPath(repo)) return null;
  if (colon < 0) return { id: `local:${repo}`, platform: "local", repo, branch: null, base: null };
  const refs = rest.slice(colon + 1);
  const dots = refs.indexOf("...");
  const branch = dots < 0 ? refs : refs.slice(0, dots);
  const base = dots < 0 ? null : refs.slice(dots + 3);
  if (!validBranchName(branch) || (base !== null && !validBranchName(base))) return null;
  const id = `local:${repo}:${branch}${base === null ? "" : `...${base}`}`;
  return { id, platform: "local", repo, branch, base };
}

function parseId(input: string): ReviewTarget | null {
  if (input.startsWith("local:")) return parseLocal(input.slice("local:".length));
  const gh = /^github:([^#]+)#(\d+)$/.exec(input);
  if (gh) {
    const segs = (gh[1] as string).split("/");
    const n = positiveInt(gh[2] as string);
    if (n === null || !segs.every((s) => SEGMENT.test(s) || HOST.test(s))) return null;
    if (segs.length === 2) return make("github", GITHUB_HOST, segs.join("/"), n);
    if (
      segs.length === 3 &&
      HOST.test(segs[0] as string) &&
      segs.slice(1).every((s) => SEGMENT.test(s))
    ) {
      return make("github", segs[0] as string, segs.slice(1).join("/"), n);
    }
    return null;
  }
  const gl = /^gitlab:([^!]+)!(\d+)$/.exec(input);
  if (gl) {
    const segs = (gl[1] as string).split("/");
    const n = positiveInt(gl[2] as string);
    if (n === null || segs.length < 3) return null;
    if (!HOST.test(segs[0] as string) || !segs.slice(1).every((s) => SEGMENT.test(s))) return null;
    return make("gitlab", segs[0] as string, segs.slice(1).join("/"), n);
  }
  return null;
}

function parseUrl(input: string): ReviewTarget | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.host.toLowerCase();
  if (!host) return null;
  const segs = url.pathname
    .split("/")
    .filter((s) => s !== "")
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  if (!segs.every((s) => SEGMENT.test(s))) return null;

  const dash = segs.indexOf("-");
  if (dash >= 0) {
    // GitLab: <group>/…/<project>/-/merge_requests/<iid>[/diffs…]
    if (dash < 2 || segs[dash + 1] !== "merge_requests") return null;
    const n = positiveInt(segs[dash + 2] ?? "");
    if (n === null) return null;
    const rest = segs.slice(dash + 3);
    if (rest.length > 0 && !GITLAB_TAIL.has(rest[0] as string)) return null;
    return make("gitlab", host, segs.slice(0, dash).join("/"), n);
  }
  // GitHub: /<owner>/<repo>/pull/<n>[/files…]
  if (segs.length >= 4 && segs[2] === "pull") {
    const n = positiveInt(segs[3] as string);
    if (n === null) return null;
    const rest = segs.slice(4);
    if (rest.length > 0 && !GITHUB_TAIL.has(rest[0] as string)) return null;
    return make("github", host, `${segs[0]}/${segs[1]}`, n);
  }
  return null;
}

/** A PR or MR link, or a raw id, as a {@link ReviewTarget}; null for anything else. */
export function parseReviewTarget(input: string): ReviewTarget | null {
  const s = input.trim();
  if (s === "") return null;
  return parseId(s) ?? parseUrl(s);
}

/** The platform's page for the PR or MR. */
export function reviewWebUrl(t: RemoteReviewTarget): string {
  return t.platform === "github"
    ? `https://${t.host}/${t.project}/pull/${t.number}`
    : `https://${t.host}/${t.project}/-/merge_requests/${t.number}`;
}

/** The platform's page of the changed files ("Comment or approve on GitHub/GitLab"). */
export function reviewFilesUrl(t: RemoteReviewTarget): string {
  return t.platform === "github" ? `${reviewWebUrl(t)}/files` : `${reviewWebUrl(t)}/diffs`;
}

/**
 * A repo or GitLab project the owner looks for PRs in (spec 10, Repos). `key` is
 * `<platform>:<host>/<project>`, as `review_content.repo` spells it.
 */
export interface ReviewRepo {
  key: string;
  platform: RemotePlatformName;
  host: string;
  project: string;
}

function repo(platform: RemotePlatformName, host: string, project: string): ReviewRepo {
  return { key: `${platform}:${host}/${project}`, platform, host, project };
}

/** The repo a PR or MR belongs to. */
export function reviewRepoOf(t: RemoteReviewTarget): ReviewRepo {
  return repo(t.platform, t.host, t.project);
}

/** How the owner writes a repo: `owner/repo` (github.com) or with its host, for showing it. */
export function reviewRepoLabel(r: ReviewRepo): string {
  return r.platform === "github" && r.host === GITHUB_HOST ? r.project : `${r.host}/${r.project}`;
}

/**
 * What the owner may type to add a repo: `owner/repo` (github.com); a key (`github:<host>/<o>/<r>`,
 * `gitlab:<host>/<group>/…/<project>`); any PR or MR link or id (its repo); or a repo's web URL,
 * which is GitHub when it has exactly two path segments after a host without "gitlab" in it, and
 * GitLab otherwise. Null for anything else.
 */
export function parseReviewRepo(input: string): ReviewRepo | null {
  const s = input.trim().replace(/\.git$/, "");
  if (s === "") return null;
  const pr = parseReviewTarget(s);
  if (pr && pr.platform !== "local") return reviewRepoOf(pr);
  const key = /^(github|gitlab):(.+)$/.exec(s);
  if (key) {
    const segs = (key[2] as string).split("/");
    const platform = key[1] as RemotePlatformName;
    const [host, ...rest] = segs;
    if (!host || !HOST.test(host) || !rest.every((x) => SEGMENT.test(x))) return null;
    if (platform === "github" ? rest.length !== 2 : rest.length < 2) return null;
    return repo(platform, host.toLowerCase(), rest.join("/"));
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) return repo("github", GITHUB_HOST, s);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.host.toLowerCase();
  const segs = url.pathname.split("/").filter((x) => x !== "");
  const dash = segs.indexOf("-");
  const path = dash >= 0 ? segs.slice(0, dash) : segs;
  if (!host || !path.every((x) => SEGMENT.test(x))) return null;
  const gitlab = dash >= 0 || host.includes("gitlab");
  if (!gitlab) return path.length >= 2 ? repo("github", host, path.slice(0, 2).join("/")) : null;
  return path.length >= 2 ? repo("gitlab", host, path.join("/")) : null;
}
