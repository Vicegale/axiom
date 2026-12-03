/**
 * Tree-sitter, the only file that imports `web-tree-sitter` and the grammar WASM files. Loaded with a
 * dynamic `import()` from load.ts, so the main bundle carries none of it (ADR 0008). The WASM files
 * are emitted as static assets of the build (`?url`) and fetched from Axiom's own server, never a CDN;
 * a grammar is fetched the first time a file of that type is shown.
 */

import goUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-go.wasm?url";
import javaUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-java.wasm?url";
import javascriptUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-javascript.wasm?url";
import pythonUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-python.wasm?url";
import rustUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-rust.wasm?url";
import tsxUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-tsx.wasm?url";
import typescriptUrl from "@vscode/tree-sitter-wasm/wasm/tree-sitter-typescript.wasm?url";
import { Language, Parser } from "web-tree-sitter";
import runtimeUrl from "web-tree-sitter/web-tree-sitter.wasm?url";
import { type FoldLang, type FoldRange, foldRanges } from "./ranges";

const GRAMMAR_URL: Record<FoldLang, string> = {
  java: javaUrl,
  typescript: typescriptUrl,
  tsx: tsxUrl,
  javascript: javascriptUrl,
  python: pythonUrl,
  go: goUrl,
  rust: rustUrl,
};

let ready: Promise<void> | undefined;
const languages = new Map<FoldLang, Promise<Language>>();

function init(): Promise<void> {
  ready ??= Parser.init({ locateFile: () => runtimeUrl }).catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

function language(lang: FoldLang): Promise<Language> {
  let p = languages.get(lang);
  if (!p) {
    p = init().then(() => Language.load(GRAMMAR_URL[lang]));
    languages.set(lang, p);
    p.catch(() => languages.delete(lang));
  }
  return p;
}

/** Fold ranges of a file's text. Rejects when the runtime or the grammar cannot load. */
export async function parseFolds(lines: readonly string[], lang: FoldLang): Promise<FoldRange[]> {
  const l = await language(lang);
  const parser = new Parser();
  parser.setLanguage(l);
  const tree = parser.parse(lines.join("\n"));
  try {
    return tree ? foldRanges(lang, tree.rootNode) : [];
  } finally {
    tree?.delete();
    parser.delete();
  }
}
