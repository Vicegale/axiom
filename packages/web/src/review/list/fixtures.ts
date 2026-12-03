import type { FileKind } from "../lib/families";
import type { ReviewFile } from "../types";

let n = 0;
/** A file as the API returns it; the content key is derived from the path and counts. */
export function file(
  path: string,
  role: FileKind = "application",
  over: Partial<ReviewFile> = {},
): ReviewFile {
  n++;
  const additions = over.additions ?? 3;
  const deletions = over.deletions ?? 1;
  return {
    path,
    previousPath: null,
    status: "modified",
    additions,
    deletions,
    patch: `@@ -1,1 +1,1 @@\n-a${n}\n+b${n}`,
    contentKey: `${String(n).padStart(2, "0")}${path.length.toString(16).padStart(2, "0")}`.padEnd(
      20,
      "0",
    ),
    role,
    family: role,
    ...over,
  };
}
