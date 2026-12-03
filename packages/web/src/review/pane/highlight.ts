/** The doorway to Shiki: the only thing here that is not lazy is this small file. */
import type { LineToken } from "../diff";
import type { LangId } from "./langs";

/** Tokens for each line of a file, both themes per token. Rejects when the grammar cannot run. */
export async function highlightLines(
  lines: readonly string[],
  lang: LangId,
): Promise<LineToken[][]> {
  const m = await import("./shiki");
  return m.tokenize(lines, lang);
}
