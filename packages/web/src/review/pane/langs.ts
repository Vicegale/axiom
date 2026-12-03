/** Which Shiki grammar a file gets (spec 10, Diff pane; Baton B8.3). Pure; the grammars load lazily in shiki.ts. */

export type LangId =
  | "java"
  | "kotlin"
  | "groovy"
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "json"
  | "yaml"
  | "xml"
  | "html"
  | "css"
  | "scss"
  | "sql"
  | "markdown"
  | "mdx"
  | "shellscript"
  | "ini"
  | "properties"
  | "terraform"
  | "python"
  | "go"
  | "rust"
  | "docker";

const BY_EXT: Record<string, LangId> = {
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  groovy: "groovy",
  gradle: "groovy",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "json",
  yml: "yaml",
  yaml: "yaml",
  xml: "xml",
  xsd: "xml",
  xsl: "xml",
  xslt: "xml",
  svg: "xml",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sql: "sql",
  md: "markdown",
  markdown: "markdown",
  mdx: "mdx",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  ini: "ini",
  cfg: "ini",
  properties: "properties",
  tf: "terraform",
  tfvars: "terraform",
  hcl: "terraform",
  py: "python",
  go: "go",
  rs: "rust",
  dockerfile: "docker",
};

const BY_NAME: Record<string, LangId> = {
  jenkinsfile: "groovy",
  dockerfile: "docker",
  containerfile: "docker",
};

/** The grammar for a path, or null when Axiom has none for the type. */
export function langOf(path: string): LangId | null {
  const name = (path.slice(path.lastIndexOf("/") + 1) || path).toLowerCase();
  const byName = BY_NAME[name];
  if (byName) return byName;
  // Dockerfile.dev, Jenkinsfile.release, api.Dockerfile
  if (name.startsWith("dockerfile.")) return "docker";
  if (name.startsWith("jenkinsfile.")) return "groovy";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return BY_EXT[name.slice(dot + 1)] ?? null;
}
