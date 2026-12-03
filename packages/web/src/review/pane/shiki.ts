/**
 * Shiki, the only file that imports it. Loaded with a dynamic `import()` from highlight.ts, so
 * the main bundle does not carry it (ADR 0008). Fine-grained core with the JavaScript regex engine
 * (no WASM); a grammar is fetched the first time a file of that type is shown.
 */
import type { HighlighterCore, LanguageRegistration } from "shiki/core";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import githubDark from "shiki/themes/github-dark.mjs";
import githubLight from "shiki/themes/github-light.mjs";
import type { LineToken } from "../diff";
import type { LangId } from "./langs";

/** Lines longer than this stay plain (Baton B8.3). */
export const MAX_HIGHLIGHT_LINE = 8000;

type Grammar = () => Promise<{ default: LanguageRegistration[] }>;

// Literal specifiers, so the bundler makes one chunk per grammar.
const GRAMMARS: Record<LangId, Grammar> = {
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  groovy: () => import("shiki/langs/groovy.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  mdx: () => import("shiki/langs/mdx.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  properties: () => import("shiki/langs/properties.mjs"),
  terraform: () => import("shiki/langs/terraform.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
};

let core: Promise<HighlighterCore> | null = null;
const loaded = new Map<LangId, Promise<void>>();

function highlighter(): Promise<HighlighterCore> {
  core ??= createHighlighterCore({
    themes: [githubLight, githubDark],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return core;
}

async function ensure(hl: HighlighterCore, lang: LangId): Promise<void> {
  let p = loaded.get(lang);
  if (!p) {
    p = GRAMMARS[lang]().then((m) => hl.loadLanguage(m.default));
    loaded.set(lang, p);
    p.catch(() => loaded.delete(lang));
  }
  return p;
}

/** One array of tokens per line, each carrying its github-light and github-dark colour. */
export async function tokenize(lines: readonly string[], lang: LangId): Promise<LineToken[][]> {
  const hl = await highlighter();
  await ensure(hl, lang);
  const { tokens } = hl.codeToTokens(lines.join("\n"), {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
    tokenizeMaxLineLength: MAX_HIGHLIGHT_LINE,
  });
  return lines.map((text, i) => {
    const line = tokens[i];
    if (!line || text.length > MAX_HIGHLIGHT_LINE) return text === "" ? [] : [{ content: text }];
    return line.map((t) => {
      const tok: LineToken = { content: t.content };
      const light = t.htmlStyle?.["--shiki-light"];
      const dark = t.htmlStyle?.["--shiki-dark"];
      if (light) tok.light = light;
      if (dark) tok.dark = dark;
      if (t.fontStyle) tok.fontStyle = t.fontStyle;
      return tok;
    });
  });
}
