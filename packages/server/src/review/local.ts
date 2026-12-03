import { createHash } from "node:crypto";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { AxiomError } from "@axiom/core";
import { git, runGit } from "./git.js";
import {
  baseTip,
  branchTip,
  defaultBase,
  type FullLocalTarget,
  type GitBase,
  type Worktree,
  worktreesOf,
} from "./local-repo.js";
import {
  type DiffFile,
  type EffectiveDiffResult,
  type FileDiff,
  type FileStatus,
  type LocalDetails,
  MAX_CONTENT_CHARS,
  type ReviewPlatform,
  ReviewPlatformError,
  tooLarge,
} from "./platform.js";

/** `git add -A` over a big worktree can take a while. */
const SNAPSHOT_TIMEOUT_MS = 120_000;
/** Status paths whose size and mtime go into the head token. */
const TOKEN_STAT_CAP = 5000;
const SHA_RE = /^[0-9a-f]{7,64}$/i;

export interface LocalOptions extends GitBase {
  /** Include the worktree's uncommitted changes (a snapshot commit; ADR 0010). */
  uncommitted?: boolean;
  /** Where the snapshot's throwaway index lives (default: the system temp folder). */
  tmpRoot?: string;
}

// ---- parsing git output ------------------------------------------------------

export interface RawEntry {
  status: FileStatus;
  path: string;
  previousPath: string | null;
}

const STATUS: Record<string, FileStatus> = {
  A: "added",
  D: "deleted",
  M: "modified",
  T: "modified",
  R: "renamed",
  C: "copied",
};

/** `git diff --raw -z`: `:<modes> <shas> <status>\0<path>\0` (two paths for renames and copies). */
export function parseRaw(out: string): RawEntry[] {
  const toks = out.split("\0");
  const entries: RawEntry[] = [];
  for (let i = 0; i < toks.length; i++) {
    const meta = toks[i] as string;
    if (!meta.startsWith(":")) continue;
    const code = (meta.split(" ")[4] ?? "M").charAt(0);
    if (code === "R" || code === "C") {
      entries.push({
        status: STATUS[code] as FileStatus,
        previousPath: toks[i + 1] ?? "",
        path: toks[i + 2] ?? "",
      });
      i += 2;
    } else {
      entries.push({
        status: STATUS[code] ?? "modified",
        path: toks[i + 1] ?? "",
        previousPath: null,
      });
      i += 1;
    }
  }
  return entries;
}

export interface NumstatEntry {
  path: string;
  additions: number;
  deletions: number;
}

/** `git diff --numstat -z`: `<add>\t<del>\t<path>\0`, or `<add>\t<del>\t\0<old>\0<new>\0` for renames; `-` counts mean binary. */
export function parseNumstat(out: string): NumstatEntry[] {
  const toks = out.split("\0");
  const entries: NumstatEntry[] = [];
  for (let i = 0; i < toks.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(toks[i] as string);
    if (!m) continue;
    const count = (s: string | undefined) => (s === "-" || s === undefined ? 0 : Number(s));
    let path = m[3] as string;
    if (path === "") {
      path = toks[i + 2] ?? "";
      i += 2;
    }
    entries.push({ path, additions: count(m[1]), deletions: count(m[2]) });
  }
  return entries;
}

/**
 * The per-file patches of one `git diff` output, in file order, each starting at its first hunk
 * header (as GitHub sends them); null for a file with no hunks (binary, pure rename, mode change).
 */
export function splitPatches(out: string): Array<string | null> {
  if (out === "") return [];
  const sections = out.split(/^diff --git /m);
  sections.shift();
  return sections.map((s) => {
    const at = s.startsWith("@@ ") ? 0 : s.indexOf("\n@@ ") + 1;
    if (at <= 0 && !s.startsWith("@@ ")) return null;
    return s.slice(at).replace(/\n$/, "");
  });
}

/** The paths a `git status --porcelain=v2 -z` output names. */
export function parseStatusPaths(out: string): string[] {
  const recs = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i] as string;
    if (r === "") continue;
    const parts = r.split(" ");
    switch (r.charAt(0)) {
      case "?":
      case "!":
        paths.push(r.slice(2));
        break;
      case "1":
        paths.push(parts.slice(8).join(" "));
        break;
      case "2":
        paths.push(parts.slice(9).join(" "));
        i += 1; // the original path follows
        break;
      case "u":
        paths.push(parts.slice(10).join(" "));
        break;
    }
  }
  return paths;
}

// ---- reads of one worktree ---------------------------------------------------

/**
 * A short hash of the worktree's state: `git status` (staged, unstaged and untracked paths) plus
 * the size and mtime of each of those paths, because status alone does not move when a file that
 * is already modified is edited again.
 */
export async function statusToken(worktree: string, o: GitBase = {}): Promise<string> {
  const out = await git(["status", "--porcelain=v2", "-z", "--untracked-files=all"], {
    ...o,
    repo: worktree,
  });
  const h = createHash("sha1").update(out);
  for (const p of parseStatusPaths(out).slice(0, TOKEN_STAT_CAP)) {
    try {
      const st = await lstat(join(worktree, p), { bigint: true });
      h.update(`\0${p}\0${st.size}\0${st.mtimeNs}`);
    } catch {
      h.update(`\0${p}\0gone`);
    }
  }
  return h.digest("hex").slice(0, 16);
}

export interface Snapshot {
  /** The snapshot commit; the tip itself when the worktree matches it. */
  sha: string;
  hasChanges: boolean;
}

/**
 * Commits the worktree's staged, unstaged and untracked (not ignored) files on top of `tip`
 * without touching the owner's index, files, refs or stash: a throwaway index file, `read-tree`,
 * `add -A`, `write-tree`, `commit-tree` (ADR 0010). The commit is dangling, and dated like the tip
 * so the same worktree always gives the same sha (a plan stays valid across reloads).
 */
export async function buildSnapshot(
  worktree: string,
  tip: string,
  o: LocalOptions = {},
): Promise<Snapshot> {
  const dir = await mkdtemp(join(o.tmpRoot ?? tmpdir(), "axiom-snapshot-"));
  try {
    const base = { ...o, repo: worktree, timeoutMs: SNAPSHOT_TIMEOUT_MS };
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await git(["read-tree", tip], { ...base, env });
    await git(["add", "-A"], { ...base, env });
    const tree = (await git(["write-tree"], { ...base, env })).trim();
    const tipTree = (await git(["rev-parse", `${tip}^{tree}`], base)).trim();
    if (tree === tipTree) return { sha: tip, hasChanges: false };
    const when = (await git(["show", "-s", "--format=%ct", tip], base)).trim();
    const date = `${when} +0000`;
    const sha = (
      await git(["commit-tree", tree, "-p", tip, "-m", "Axiom snapshot"], {
        ...base,
        env: {
          ...env,
          GIT_AUTHOR_NAME: "Axiom",
          GIT_AUTHOR_EMAIL: "axiom@localhost",
          GIT_COMMITTER_NAME: "Axiom",
          GIT_COMMITTER_EMAIL: "axiom@localhost",
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        },
      })
    ).trim();
    return { sha, hasChanges: true };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const DIFF_FLAGS = [
  "--find-renames",
  "--find-copies",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
];

/**
 * The file's text at `sha` (a commit, a snapshot commit, or a tree); null when it is not there or is not a
 * file. Rejects over {@link MAX_CONTENT_CHARS}. `repo` may be any folder of the repo: objects are shared.
 */
export async function readBlobText(
  repo: string,
  path: string,
  sha: string,
  g: GitBase = {},
): Promise<string | null> {
  if (!SHA_RE.test(sha)) throw new AxiomError("validation", "sha must be a commit id");
  // `sha:./x` and `sha:../x` are relative to the folder git runs in, and a newline ends the line below.
  if (path === "" || /\n|\0/.test(path) || /^\.\.?(\/|$)/.test(path)) return null;
  const spec = `${sha}:${path}`;
  const o = { ...g, repo };
  const probe = await runGit(["cat-file", "--batch-check=%(objecttype) %(objectsize)"], {
    ...o,
    input: `${spec}\n`,
  });
  const line = probe.stdout.trim();
  if (probe.code !== 0 || line === "" || line.endsWith(" missing") || line.endsWith(" ambiguous")) {
    return null;
  }
  const [type, size] = line.split(" ");
  if (type !== "blob") return null;
  // One char is at least one byte, so up to 4 bytes per char is the most a file under the cap holds.
  if (Number(size) > MAX_CONTENT_CHARS * 4) throw tooLarge();
  const text = await git(["cat-file", "blob", spec], { ...o, maxBuffer: MAX_CONTENT_CHARS * 5 });
  if (text.length > MAX_CONTENT_CHARS) throw tooLarge();
  return text;
}

// ---- the platform ------------------------------------------------------------

/** A branch of a repo on this machine (ADR 0010). Reads git only; never changes a branch, an index or a working tree. */
export class LocalPlatform implements ReviewPlatform<LocalDetails> {
  constructor(
    readonly target: FullLocalTarget,
    private readonly o: LocalOptions = {},
  ) {}

  private get g(): GitBase {
    return { bin: this.o.bin, timeoutMs: this.o.timeoutMs };
  }

  private async worktrees(): Promise<Worktree[]> {
    return worktreesOf(this.target.repo, this.g);
  }

  private checkedOutAt(worktrees: Worktree[]): string | null {
    const t = this.target;
    return worktrees.find((w) => w.branch === t.branch && !w.prunable)?.path ?? null;
  }

  private async tip(repo: string): Promise<string> {
    const tip = await branchTip(repo, this.target.branch, this.g);
    if (!tip) {
      throw new AxiomError(
        "not-found",
        `No branch named ${this.target.branch} in ${basename(repo)}.`,
      );
    }
    return tip;
  }

  async details(): Promise<LocalDetails> {
    const t = this.target;
    const worktrees = await this.worktrees();
    const repo = (worktrees[0] as Worktree).path;
    const tip = await this.tip(repo);
    const baseSha = await baseTip(repo, t.base, this.g);
    if (!baseSha) {
      throw new AxiomError("not-found", `No branch named ${t.base} in ${basename(repo)}.`);
    }
    const worktree = this.checkedOutAt(worktrees);
    const on = this.o.uncommitted === true && worktree !== null;
    let headSha = tip;
    let headToken = tip;
    let hasChanges = false;
    if (on && worktree) {
      // The token first: edits made while the snapshot is built then show up as a change.
      headToken = `${tip}+${await statusToken(worktree, this.g)}`;
      const snap = await buildSnapshot(worktree, tip, { ...this.o, ...this.g });
      headSha = snap.sha;
      hasChanges = snap.hasChanges;
    }
    return {
      id: `local:${repo}:${t.branch}...${t.base}`,
      platform: "local",
      repo,
      repoName: basename(repo),
      branch: t.branch,
      base: t.base,
      defaultBase: await defaultBase(repo, worktrees, this.g),
      worktree,
      headSha,
      tipSha: tip,
      baseSha,
      headToken,
      uncommitted: { available: worktree !== null, on, hasChanges },
    };
  }

  /** The branch tip now. */
  async headSha(): Promise<string> {
    return (await this.head()).headSha;
  }

  /** The tip and the token of `GET {id}/head` (no snapshot is built). */
  async head(): Promise<{ headSha: string; token: string }> {
    const worktrees = await this.worktrees();
    const tip = await this.tip((worktrees[0] as Worktree).path);
    const worktree = this.checkedOutAt(worktrees);
    if (this.o.uncommitted !== true || worktree === null) return { headSha: tip, token: tip };
    return { headSha: tip, token: `${tip}+${await statusToken(worktree, this.g)}` };
  }

  private repo(): string {
    return this.target.repo;
  }

  private async mergeBase(base: string, head: string): Promise<string | null> {
    const r = await runGit(["merge-base", base, head], { ...this.g, repo: this.repo() });
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /** The files that differ between `from` and `to` (commits or trees), with patches and counts. */
  private async files(from: string, to: string, d: LocalDetails): Promise<DiffFile[]> {
    const o = { ...this.g, repo: this.repo() };
    const [rawOut, numOut, patchOut] = await Promise.all([
      git(["diff", ...DIFF_FLAGS, "--raw", "-z", from, to], o),
      git(["diff", ...DIFF_FLAGS, "--numstat", "-z", from, to], o),
      git(["diff", ...DIFF_FLAGS, "-U3", from, to], o),
    ]);
    const raw = parseRaw(rawOut);
    const num = parseNumstat(numOut);
    const patches = splitPatches(patchOut);
    if (raw.length !== num.length || raw.length !== patches.length) {
      throw new ReviewPlatformError("other", "git diff printed an unexpected list of files");
    }
    let changed: Set<string> | null = null;
    if (d.uncommitted.on && d.uncommitted.hasChanges) {
      changed = await this.uncommittedPaths(d.tipSha, d.headSha);
    }
    return raw.map((r, i) => {
      const n = num[i] as NumstatEntry;
      if (n.path !== r.path) {
        throw new ReviewPlatformError("other", "git diff printed an unexpected list of files");
      }
      const f: DiffFile = {
        path: r.path,
        previousPath: r.previousPath,
        status: r.status,
        additions: n.additions,
        deletions: n.deletions,
        patch: patches[i] ?? null,
      };
      if (d.uncommitted.on) f.uncommitted = changed?.has(r.path) ?? false;
      return f;
    });
  }

  /** Paths whose content differs between the tip and the snapshot: the uncommitted edits. */
  private async uncommittedPaths(tip: string, snapshot: string): Promise<Set<string>> {
    const out = await git(["diff", "--raw", "-z", "--no-renames", "--no-ext-diff", tip, snapshot], {
      ...this.g,
      repo: this.repo(),
    });
    return new Set(parseRaw(out).map((e) => e.path));
  }

  async realDiff(d: LocalDetails): Promise<FileDiff> {
    const mb = await this.mergeBase(d.baseSha, d.headSha);
    if (!mb) {
      throw new ReviewPlatformError("other", `${d.branch} shares no history with ${d.base}`);
    }
    return { baseSha: mb, files: await this.files(mb, d.headSha, d), truncated: false };
  }

  async effectiveDiff(d: LocalDetails): Promise<EffectiveDiffResult> {
    if (!(await this.mergeBase(d.baseSha, d.headSha))) {
      return { ok: false, reason: `the branch shares no history with ${d.base}` };
    }
    const r = await runGit(["merge-tree", "--write-tree", "--no-messages", d.baseSha, d.headSha], {
      ...this.g,
      repo: this.repo(),
    });
    if (r.code === 1) return { ok: false, reason: `the branch conflicts with ${d.base}` };
    const tree = r.stdout.split("\n")[0]?.trim() ?? "";
    if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) {
      return { ok: false, reason: "the test merge couldn't be read", unreadable: true };
    }
    return {
      ok: true,
      effectiveBase: d.baseSha,
      diff: { baseSha: d.baseSha, files: await this.files(d.baseSha, tree, d), truncated: false },
    };
  }

  fileText(path: string, sha: string): Promise<string | null> {
    return readBlobText(this.repo(), path, sha, this.g);
  }
}
