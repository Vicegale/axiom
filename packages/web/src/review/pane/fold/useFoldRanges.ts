import { useEffect, useState } from "react";
import type { LangId } from "../langs";
import { foldLangOf, loadFolds } from "./load";
import type { FoldRange } from "./ranges";

/**
 * The fold ranges of the head file: undefined until known, null when the file does not fold (or
 * parsing failed), else the ranges. Tree-sitter loads only when a foldable file's text is here.
 */
export function useFoldRanges(
  sha: string,
  path: string,
  lines: readonly string[] | undefined,
  lang: LangId | null,
): FoldRange[] | null | undefined {
  const [ranges, setRanges] = useState<FoldRange[] | null | undefined>(undefined);
  useEffect(() => {
    if (!lines || !foldLangOf(lang)) return setRanges(undefined);
    let live = true;
    void loadFolds(sha, path, lines, lang).then((r) => {
      if (live) setRanges(r);
    });
    return () => {
      live = false;
    };
  }, [sha, path, lines, lang]);
  return ranges;
}
