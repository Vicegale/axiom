/** Review ids and links (docs/spec/10-review.md, "Ids and links"). Pure, so the web can share it.
 *  Byte-for-byte copy of packages/core/src/review-id.ts after this line (the browser bundle cannot
 *  import the Node-only core package); lib/review-id.test.ts fails when the two drift. */

export type ReviewPlatformName = "github" | "gitlab";

export interface ReviewTarget {
  /** `github:<owner>/<repo>#<n>`, `github:<host>/<owner>/<repo>#<n>` or `gitlab:<host>/<group>/…/<project>!<iid>`. */
  id: string;
  platform: ReviewPlatformName;
  host: string;
  /** `owner/repo` on GitHub, `group/…/project` on GitLab. */
  project: string;
  number: number;
}

const GITHUB_HOST = "github.com";
/** Path segments after the number that a PR link may carry (`/files`, `/diffs/…`). */
const GITHUB_TAIL = new Set(["files", "commits", "checks", "changes"]);
const GITLAB_TAIL = new Set(["diffs", "commits", "pipelines", "changes", "files"]);

function positiveInt(s: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  return Number(s);
}

function make(
  platform: ReviewPlatformName,
  host: string,
  project: string,
  number: number,
): ReviewTarget {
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

function parseId(input: string): ReviewTarget | null {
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
export function reviewWebUrl(t: ReviewTarget): string {
  return t.platform === "github"
    ? `https://${t.host}/${t.project}/pull/${t.number}`
    : `https://${t.host}/${t.project}/-/merge_requests/${t.number}`;
}

/** The platform's page of the changed files ("Comment or approve on GitHub/GitLab"). */
export function reviewFilesUrl(t: ReviewTarget): string {
  return t.platform === "github" ? `${reviewWebUrl(t)}/files` : `${reviewWebUrl(t)}/diffs`;
}
