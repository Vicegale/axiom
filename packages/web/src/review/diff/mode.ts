/** Split or unified. */

export type DiffMode = "split" | "unified";
export type FileStatus = "added" | "deleted" | "modified" | "renamed" | string;

/** At or above this pane width a file with no saved choice opens split. */
export const SPLIT_MIN_WIDTH = 960;
/** Below this width it opens unified. Between the two, the previous mode stays. */
export const UNIFIED_MAX_WIDTH = 900;

/**
 * The mode to show. Added and deleted files are always unified. An explicit `saved` choice
 * wins. Otherwise: split from 960px, unified below 900px, and in between (or when the width
 * is not measured yet) whatever `previous` was (unified at first).
 */
export function chooseMode(input: {
  paneWidth: number;
  previous?: DiffMode;
  saved?: DiffMode;
  status?: FileStatus;
}): DiffMode {
  if (input.status === "added" || input.status === "deleted") return "unified";
  if (input.saved) return input.saved;
  const { paneWidth } = input;
  if (Number.isFinite(paneWidth) && paneWidth > 0) {
    if (paneWidth >= SPLIT_MIN_WIDTH) return "split";
    if (paneWidth < UNIFIED_MAX_WIDTH) return "unified";
  }
  return input.previous ?? "unified";
}
