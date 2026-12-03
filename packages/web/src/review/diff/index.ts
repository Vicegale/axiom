/**
 * The diff model of the review page (spec 10 Diff pane; ADR 0008). Pure TypeScript, no React.
 *
 * Typical use:
 *   const hunks = parsePatch(file.patch);
 *   const outline = buildOutline(hunks, { headLines, expandedGaps });
 *   const { blocks, onlyWhitespace } = buildFileView(outline, { hideWhitespace });
 *   // draw blocks[i].rows (unified) or blocks[i].split (split); mergeTokens() per line.
 */

export {
  changedLinesInRange,
  countChangedLines,
  LOAD_DIFF_THRESHOLD,
  needsLoadDiff,
} from "./counts";
export {
  applyFolds,
  expandPlan,
  type FoldSpan,
  type GapOpening,
  type MethodSpan,
  methodOfChanges,
} from "./fold";
export {
  chooseMode,
  type DiffMode,
  type FileStatus,
  SPLIT_MIN_WIDTH,
  UNIFIED_MAX_WIDTH,
} from "./mode";
export {
  buildOutline,
  type GapBlock,
  type HunkBlock,
  type OutlineBlock,
  type OutlineOptions,
} from "./outline";
export { type DiffRow, type Hunk, parsePatch, type RowKind, splitLines } from "./patch";
export {
  changeBlockStarts,
  hideWhitespace,
  pairChanges,
  type SplitRow,
  toSplit,
  type ViewRow,
  viewRows,
} from "./rows";
export { type LineToken, mergeTokens, type Segment } from "./tokens";
export {
  buildFileView,
  type FileView,
  type FoldMark,
  type HunkView,
  splitItems,
  unifiedItems,
  type ViewBlock,
} from "./view";
export {
  changedWords,
  MAX_TOKEN_PRODUCT,
  MAX_WORD_LINE,
  type Range,
  type WordMarks,
} from "./words";
