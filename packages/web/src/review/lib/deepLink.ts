import { type RemoteReviewTarget, reviewFilesUrl } from "./review-id";

async function digest(algo: "SHA-1" | "SHA-256", text: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const buf = await subtle.digest(algo, new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/**
 * The platform's page of the changed files, jumping to one file: GitHub anchors a file as
 * `#diff-<sha256 of its path>`, GitLab as `#<sha1 of its path>`. Where hashing is unavailable the
 * plain files page is returned.
 */
export async function fileDeepLink(t: RemoteReviewTarget, path: string): Promise<string> {
  const base = reviewFilesUrl(t);
  const hash =
    t.platform === "github" ? await digest("SHA-256", path) : await digest("SHA-1", path);
  if (!hash) return base;
  return t.platform === "github" ? `${base}#diff-${hash}` : `${base}#${hash}`;
}

/** The size label from the changed lines (added plus deleted): XS up to 10, S 50, M 250, L 1000, XL above. */
export function sizeLabel(changedLines: number): "XS" | "S" | "M" | "L" | "XL" {
  if (changedLines <= 10) return "XS";
  if (changedLines <= 50) return "S";
  if (changedLines <= 250) return "M";
  if (changedLines <= 1000) return "L";
  return "XL";
}
