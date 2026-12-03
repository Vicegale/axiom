import type { RemoteReviewTarget } from "../lib/review-id";

/** A file at the PR's head commit on the platform, with a line anchor (Baton 9.1 citation chips). */
export function blobUrl(
  t: Pick<RemoteReviewTarget, "platform" | "host" | "project">,
  sha: string,
  path: string,
  start: number,
  end: number,
): string {
  const file = path.split("/").map(encodeURIComponent).join("/");
  if (t.platform === "github") {
    const anchor = start === end ? `#L${start}` : `#L${start}-L${end}`;
    return `https://${t.host}/${t.project}/blob/${sha}/${file}${anchor}`;
  }
  const anchor = start === end ? `#L${start}` : `#L${start}-${end}`;
  return `https://${t.host}/${t.project}/-/blob/${sha}/${file}${anchor}`;
}

/** `File.java:40–52`. */
export function chipLabel(path: string, start: number, end: number): string {
  const name = path.split("/").pop() ?? path;
  return start === end ? `${name}:${start}` : `${name}:${start}–${end}`;
}

/** "12 s", "1 min 5 s". */
export function took(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 1) return "under 1 s";
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}
