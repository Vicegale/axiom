/** The doorway to Tree-sitter: only this small file is in the main bundle; the parser loads on demand. */

import type { LangId } from "../langs";
import type { FoldLang, FoldRange } from "./ranges";

const FOLD_LANGS: Partial<Record<LangId, FoldLang>> = {
  java: "java",
  typescript: "typescript",
  tsx: "tsx",
  javascript: "javascript",
  jsx: "javascript",
  python: "python",
  go: "go",
  rust: "rust",
};

/** The Tree-sitter grammar for a language Axiom highlights, or null when it does not fold (Kotlin). */
export function foldLangOf(lang: LangId | null): FoldLang | null {
  return lang ? (FOLD_LANGS[lang] ?? null) : null;
}

const cache = new Map<string, Promise<FoldRange[] | null>>();

/** Fold ranges of the head file, parsed once per `sha:path`; null when the file does not fold or parsing fails. */
export function loadFolds(
  sha: string,
  path: string,
  lines: readonly string[],
  lang: LangId | null,
): Promise<FoldRange[] | null> {
  const fl = foldLangOf(lang);
  if (!fl) return Promise.resolve(null);
  const key = `${sha}:${path}`;
  let p = cache.get(key);
  if (!p) {
    p = import("./parse").then((m) => m.parseFolds(lines, fl)).catch(() => null);
    cache.set(key, p);
  }
  return p;
}

/** Forget everything (tests). */
export function clearFoldCache(): void {
  cache.clear();
}
