import { createHash } from "node:crypto";
import type { DiffFile } from "./platform.js";

/**
 * A file's content key (B10): the first 20 hex chars of SHA-256 of its patch, or, with no patch, of
 * its status, previous path and counts. A tick stays valid while the key does.
 */
export function contentKey(
  f: Pick<DiffFile, "patch" | "status" | "previousPath" | "additions" | "deletions">,
): string {
  const text = f.patch
    ? f.patch
    : `${f.status}\n${f.previousPath ?? ""}\n${f.additions}\n${f.deletions}`;
  return createHash("sha256").update(text).digest("hex").slice(0, 20);
}
