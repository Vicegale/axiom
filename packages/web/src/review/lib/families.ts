/** The file list's groups in reading order (B6.3). Mirrors FILE_FAMILIES in @axiom/core; the test
 *  in families.test.ts fails when they drift. */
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

export const FILE_FAMILIES: readonly { kind: FileKind; label: string }[] = [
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

export function familyOrder(kind: FileKind): number {
  return FILE_FAMILIES.findIndex((f) => f.kind === kind);
}
