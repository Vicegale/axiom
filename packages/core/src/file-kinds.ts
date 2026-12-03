/**
 * What kind of change a file is, by path only (Baton B6.3, the FileKinds rules). First match wins, in
 * the order of the table: lock, test, documentation, database, infrastructure, configuration,
 * server/backend/frontend, application, other. Kinds are computed whenever a stored diff is read.
 */

export type FileKind =
  | "lock"
  | "test"
  | "documentation"
  | "database"
  | "infrastructure"
  | "configuration"
  | "server"
  | "backend"
  | "frontend"
  | "application"
  | "other";

export interface FileFamily {
  kind: FileKind;
  label: string;
}

/** The eleven groups of the file list, in reading order (B6.3). */
export const FILE_FAMILIES: readonly FileFamily[] = [
  { kind: "database", label: "Database changes" },
  { kind: "backend", label: "Backend code" },
  { kind: "server", label: "Server code" },
  { kind: "application", label: "Application code" },
  { kind: "frontend", label: "Frontend code" },
  { kind: "infrastructure", label: "Infrastructure" },
  { kind: "test", label: "Tests" },
  { kind: "documentation", label: "Documentation" },
  { kind: "configuration", label: "Configuration" },
  { kind: "other", label: "Other changes" },
  { kind: "lock", label: "Lock files" },
];

/** Position of a kind's family in reading order (0 first). */
export function familyOrder(kind: FileKind): number {
  return FILE_FAMILIES.findIndex((f) => f.kind === kind);
}

export function familyLabel(kind: FileKind): string {
  return (FILE_FAMILIES.find((f) => f.kind === kind) as FileFamily).label;
}

const LOCK_NAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "cargo.lock",
  "poetry.lock",
  "gemfile.lock",
  "composer.lock",
]);

const TEST_DIRS = new Set([
  "test",
  "tests",
  "__tests__",
  "__mocks__",
  "e2e",
  "testdata",
  "fixtures",
  "itest",
  "itests",
  "integrationtest",
  "integration-test",
  "integration-tests",
  "load-test",
  "loadtest",
]);

const DOC_EXTS = new Set(["md", "mdx", "rst", "adoc"]);
const DOC_DIRS = new Set(["docs", "documentation"]);

const DB_DIRS = new Set([
  "migrations",
  "migration",
  "schema",
  "schemas",
  "database",
  "db",
  "changelog",
  "changelogs",
  "liquibase",
  "flyway",
]);

const INFRA_DIRS = new Set([
  "cdk",
  "terraform",
  "infra",
  "infrastructure",
  "helm",
  "k8s",
  "kubernetes",
  "cloudformation",
]);

const CONFIG_DIRS = new Set(["config", "configs", "configuration"]);
const CONFIG_EXTS = new Set(["toml", "yaml", "yml", "ini"]);

const SERVER_TOP = new Set(["server", "api"]);
const BACKEND_TOP = new Set(["backend", "back-end"]);
const FRONTEND_TOP = new Set(["frontend", "front-end", "client", "web"]);
const APP_TOP = new Set(["src", "app", "lib", "packages", "pkg"]);

/** Source and style extensions: "code" for the exceptions inside docs/ and config folders. */
const CODE_EXTS = new Set([
  "java",
  "kt",
  "kts",
  "groovy",
  "scala",
  "clj",
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "php",
  "go",
  "rs",
  "cs",
  "fs",
  "swift",
  "dart",
  "lua",
  "pl",
  "r",
  "ex",
  "exs",
  "erl",
  "c",
  "h",
  "cc",
  "cpp",
  "cxx",
  "hpp",
  "hh",
  "m",
  "mm",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "sql",
  "html",
  "htm",
  "vue",
  "svelte",
  "astro",
  "css",
  "scss",
  "sass",
  "less",
  "styl",
]);

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i <= 0 ? "" : name.slice(i + 1).toLowerCase();
}

/** The name without its last extension (`Foo.test.ts` gives `Foo.test`; `.env` stays `.env`). */
function stemOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i <= 0 ? name : name.slice(0, i);
}

function isTestFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (/\.(test|spec|e2e)\./.test(lower)) return true;
  if (lower.startsWith("test_") || lower.startsWith("test-")) return true;
  if (lower.startsWith("conftest.")) return true;
  if (/^Test[A-Z]/.test(name)) return true;
  const stem = stemOf(name);
  const lowerStem = stem.toLowerCase();
  if (lowerStem.endsWith("_test") || lowerStem.endsWith("_spec")) return true;
  return /[a-z0-9](Test|Tests|Spec|IT)$/.test(stem);
}

/** A file named for what it configures: `vite.config.ts`, `app.conf`, `.eslintrc`, `.properties`. */
function hasConfigRole(name: string): boolean {
  const lower = name.toLowerCase();
  if (/\.config\.[a-z0-9]+$/.test(lower)) return true;
  if (/^\.[a-z0-9_-]+rc(\.[a-z0-9]+)?$/.test(lower)) return true;
  const ext = extOf(name);
  return ext === "conf" || ext === "cfg" || ext === "properties";
}

/** A file named for a schema migration: Flyway `V1__init.sql`, `R__views.sql`, `*.migration.*`. */
function hasMigrationRole(name: string): boolean {
  if (/^[VUR]\d*(\.\d+)*__.+\.sql$/.test(name)) return true;
  const lower = name.toLowerCase();
  return /[._-]migration[s]?\.[a-z0-9]+$/.test(lower) || /^migration[s]?\.[a-z0-9]+$/.test(lower);
}

/** The kind of the file at `path` (forward slashes; a leading `./` is ignored). */
export function classifyFile(path: string): FileKind {
  const segs = path.replace(/^\.\//, "").split("/").filter(Boolean);
  const name = segs.at(-1) ?? "";
  const dirs = segs.slice(0, -1).map((d) => d.toLowerCase());
  const lowerName = name.toLowerCase();
  const ext = extOf(name);
  const isCode = CODE_EXTS.has(ext);
  const inDir = (set: Set<string>) => dirs.some((d) => set.has(d));

  if (LOCK_NAMES.has(lowerName) || ext === "lock") return "lock";
  if (inDir(TEST_DIRS) || isTestFile(name)) return "test";
  if (DOC_EXTS.has(ext) || (inDir(DOC_DIRS) && !isCode)) return "documentation";
  if (inDir(DB_DIRS) || hasMigrationRole(name)) return "database";
  if (inDir(INFRA_DIRS) || ext === "tf" || ext === "tfvars") return "infrastructure";
  if (
    hasConfigRole(name) ||
    lowerName.startsWith(".env") ||
    CONFIG_EXTS.has(ext) ||
    (inDir(CONFIG_DIRS) && !isCode)
  ) {
    return "configuration";
  }
  const top = dirs[0];
  if (top !== undefined) {
    if (SERVER_TOP.has(top)) return "server";
    if (BACKEND_TOP.has(top)) return "backend";
    if (FRONTEND_TOP.has(top)) return "frontend";
    if (APP_TOP.has(top)) return "application";
  }
  if (isCode) return "application";
  return "other";
}
