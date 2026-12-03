/** The file list's pure model (Baton B6): progress, filter, grouping by type and by folder. */
import { FILE_FAMILIES, type FileKind } from "../lib/families";
import type { TypeOrder } from "../lib/viewSettings";
import type { ReviewFile } from "../types";

/** Path to the content key the file was ticked with. */
export type ViewedMap = ReadonlyMap<string, string>;

export const isLock = (f: ReviewFile): boolean => f.role === "lock";
export const isViewed = (f: ReviewFile, m: ViewedMap): boolean => m.get(f.path) === f.contentKey;
/** Ticked once, but the file's content has changed since. */
export const isChanged = (f: ReviewFile, m: ViewedMap): boolean => {
  const key = m.get(f.path);
  return key !== undefined && key !== f.contentKey;
};

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** A to Z for names a person reads: case-insensitive, then exact. */
const az = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : byPath(a, b);
};

export interface Progress {
  total: number;
  viewed: number;
  lines: number;
  viewedLines: number;
}

/** "N of M files viewed · X of Y lines". Lock files are not counted. */
export function progress(files: readonly ReviewFile[], m: ViewedMap): Progress {
  const p: Progress = { total: 0, viewed: 0, lines: 0, viewedLines: 0 };
  for (const f of files) {
    if (isLock(f)) continue;
    const n = f.additions + f.deletions;
    p.total++;
    p.lines += n;
    if (isViewed(f, m)) {
      p.viewed++;
      p.viewedLines += n;
    }
  }
  return p;
}

/** Case-insensitive substring match on the path. */
export function filterFiles(files: readonly ReviewFile[], query: string): ReviewFile[] {
  const q = query.trim().toLowerCase();
  return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : [...files];
}

export const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export const FOLDER_LABEL_MAX = 34;

/** A folder run's heading: `src/main/java/`, or `…/last/segments/` when it is over 34 chars. */
export function folderLabel(dir: string): string {
  if (dir === "") return "/";
  const full = `${dir}/`;
  if (full.length <= FOLDER_LABEL_MAX) return full;
  const segs = dir.split("/");
  let kept = segs.slice(-1);
  for (let i = segs.length - 2; i >= 0; i--) {
    const next = [segs[i] as string, ...kept];
    if (`…/${next.join("/")}/`.length > FOLDER_LABEL_MAX) break;
    kept = next;
  }
  return `…/${kept.join("/")}/`;
}

/** A directory's files, as one run of "Folder by folder". */
export interface Run {
  dir: string;
  label: string;
  files: ReviewFile[];
}

export interface TypeGroup {
  kind: FileKind;
  label: string;
  /** Lock files are listed but not counted. */
  counted: boolean;
  files: ReviewFile[];
  /** Folder runs, only for the two folder-by-folder orders. */
  runs: Run[] | null;
}

const depth = (dir: string) => (dir === "" ? 0 : dir.split("/").length);

/** Breadth-first: files of the shallowest folder first, A to Z within a level; or deepest first. */
export function toRuns(files: readonly ReviewFile[], from: "top" | "bottom"): Run[] {
  const dirs = new Map<string, ReviewFile[]>();
  for (const f of files) {
    const d = dirOf(f.path);
    const list = dirs.get(d);
    if (list) list.push(f);
    else dirs.set(d, [f]);
  }
  const sign = from === "top" ? 1 : -1;
  return [...dirs.entries()]
    .sort(([a], [b]) => sign * (depth(a) - depth(b)) || byPath(a, b))
    .map(([dir, list]) => ({
      dir,
      label: folderLabel(dir),
      files: list.sort((a, b) => byPath(a.path, b.path)),
    }));
}

/** The groups in reading order, each sorted as asked; empty groups are left out. */
export function groupByType(files: readonly ReviewFile[], order: TypeOrder): TypeGroup[] {
  const out: TypeGroup[] = [];
  for (const fam of FILE_FAMILIES) {
    const own = files.filter((f) => f.role === fam.kind);
    if (own.length === 0) continue;
    const runs = order === "path" ? null : toRuns(own, order);
    out.push({
      kind: fam.kind,
      label: fam.label,
      counted: fam.kind !== "lock",
      files: runs ? runs.flatMap((r) => r.files) : own.sort((a, b) => byPath(a.path, b.path)),
      runs,
    });
  }
  return out;
}

/** The type headings are dropped when every counted file is in one family (lock files keep theirs). */
export function showTypeHeadings(files: readonly ReviewFile[]): boolean {
  return new Set(files.filter((f) => !isLock(f)).map((f) => f.role)).size > 1;
}

// ---- By folder ---------------------------------------------------------------------------------

export interface FolderNode {
  kind: "folder";
  /** The row's text: one folder, or a chain of single-child folders (`src/main/java`). */
  name: string;
  /** The deepest folder's full path. */
  path: string;
  children: TreeNode[];
  /** Every file below, for the viewed count and `all`. */
  files: ReviewFile[];
}
export interface FileNode {
  kind: "file";
  file: ReviewFile;
}
export type TreeNode = FolderNode | FileNode;

interface Raw {
  dirs: Map<string, Raw>;
  files: ReviewFile[];
}

/** A tree like GitHub's: folders before files, both A to Z; single-child folder chains in one row. */
export function buildTree(files: readonly ReviewFile[]): TreeNode[] {
  const root: Raw = { dirs: new Map(), files: [] };
  for (const f of files) {
    let at = root;
    const segs = f.path.split("/");
    for (const s of segs.slice(0, -1)) {
      let next = at.dirs.get(s);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        at.dirs.set(s, next);
      }
      at = next;
    }
    at.files.push(f);
  }
  const collect = (r: Raw): ReviewFile[] => [...r.files, ...[...r.dirs.values()].flatMap(collect)];
  const nodes = (r: Raw, prefix: string): TreeNode[] => {
    const folders: FolderNode[] = [...r.dirs.entries()]
      .sort(([a], [b]) => az(a, b))
      .map(([name, raw]) => {
        let label = name;
        let path = prefix ? `${prefix}/${name}` : name;
        let cur = raw;
        // A folder holding only one folder is shown together with it.
        while (cur.files.length === 0 && cur.dirs.size === 1) {
          const [childName, child] = [...cur.dirs.entries()][0] as [string, Raw];
          label = `${label}/${childName}`;
          path = `${path}/${childName}`;
          cur = child;
        }
        return {
          kind: "folder" as const,
          name: label,
          path,
          children: nodes(cur, path),
          files: collect(cur),
        };
      });
    const leaves: FileNode[] = [...r.files]
      .sort((a, b) => az(baseName(a.path), baseName(b.path)))
      .map((file) => ({ kind: "file" as const, file }));
    return [...folders, ...leaves];
  };
  return nodes(root, "");
}

/** Files of a tree in the order the list shows them. */
export function treeFiles(nodes: readonly TreeNode[]): ReviewFile[] {
  return nodes.flatMap((n) => (n.kind === "file" ? [n.file] : treeFiles(n.children)));
}

/** The files in the order the list shows them (no filter, nothing hidden). */
export function listOrder(
  files: readonly ReviewFile[],
  groupBy: "type" | "folder",
  typeOrder: TypeOrder,
): ReviewFile[] {
  return groupBy === "folder"
    ? treeFiles(buildTree(files))
    : groupByType(files, typeOrder).flatMap((g) => g.files);
}

/** Viewed and total counted files, for a heading or a folder row. */
export function tally(
  files: readonly ReviewFile[],
  m: ViewedMap,
): { viewed: number; total: number } {
  let total = 0;
  let viewed = 0;
  for (const f of files) {
    if (isLock(f)) continue;
    total++;
    if (isViewed(f, m)) viewed++;
  }
  return { viewed, total };
}

/** The counted files `all` would tick. */
export const unviewed = (files: readonly ReviewFile[], m: ViewedMap): ReviewFile[] =>
  files.filter((f) => !isLock(f) && !isViewed(f, m));
