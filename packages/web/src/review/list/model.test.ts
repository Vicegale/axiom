import { describe, expect, it } from "vitest";
import { file } from "./fixtures";
import {
  buildTree,
  filterFiles,
  folderLabel,
  groupByType,
  listOrder,
  progress,
  showTypeHeadings,
  type TreeNode,
  tally,
  toRuns,
  treeFiles,
  unviewed,
} from "./model";
import { groupByPlan, planOrder, topicIndexOf } from "./plan";

const paths = (fs: { path: string }[]) => fs.map((f) => f.path);

describe("progress", () => {
  it("does not count lock files, in files or in lines", () => {
    const a = file("a.ts", "application", { additions: 10, deletions: 0 });
    const b = file("b.ts", "application", { additions: 5, deletions: 5 });
    const lock = file("package-lock.json", "lock", { additions: 900, deletions: 100 });
    const marks = new Map([
      [a.path, a.contentKey],
      [lock.path, lock.contentKey],
    ]);
    expect(progress([a, b, lock], marks)).toEqual({
      total: 2,
      viewed: 1,
      lines: 20,
      viewedLines: 10,
    });
  });

  it("does not count a tick whose content key no longer matches", () => {
    const a = file("a.ts");
    expect(progress([a], new Map([[a.path, "ffffffffffffffffffff"]])).viewed).toBe(0);
  });
});

describe("filter", () => {
  it("is a case-insensitive substring match on the path", () => {
    const fs = [file("src/Parser.ts"), file("src/lexer.ts"), file("docs/parser.md")];
    expect(paths(filterFiles(fs, "PARSER"))).toEqual(["src/Parser.ts", "docs/parser.md"]);
    expect(paths(filterFiles(fs, "src/l"))).toEqual(["src/lexer.ts"]);
    expect(filterFiles(fs, "  ")).toHaveLength(3);
    expect(filterFiles(fs, "zzz")).toEqual([]);
  });
});

describe("by type", () => {
  const fs = [
    file("yarn.lock", "lock"),
    file("README.md", "documentation"),
    file("src/b.test.ts", "test"),
    file("db/migrations/1.sql", "database"),
    file("src/a.ts", "application"),
    file("src/z.ts", "application"),
  ];

  it("lists the families in reading order, lock files last, empty ones left out", () => {
    const g = groupByType(fs, "path");
    expect(g.map((x) => x.kind)).toEqual([
      "database",
      "application",
      "test",
      "documentation",
      "lock",
    ]);
    expect(paths(g[1]?.files ?? [])).toEqual(["src/a.ts", "src/z.ts"]);
    expect(g.at(-1)?.counted).toBe(false);
  });

  it("drops the headings when every counted file is in one family; lock files keep theirs", () => {
    const one = [file("a.ts"), file("b/c.ts"), file("x.lock", "lock")];
    expect(showTypeHeadings(one)).toBe(false);
    expect(showTypeHeadings(fs)).toBe(true);
    expect(showTypeHeadings([file("x.lock", "lock")])).toBe(false);
  });
});

describe("inside each type", () => {
  const fs = [
    file("a.ts"),
    file("src/z.ts"),
    file("src/main/java/Foo.java"),
    file("src/main/Bar.java"),
    file("lib/x.ts"),
    file("lib/deep/er/y.ts"),
  ];

  it("walks top level first: shallowest folder first, A to Z within a level, one run per folder", () => {
    const runs = toRuns(fs, "top");
    expect(runs.map((r) => r.dir)).toEqual([
      "",
      "lib",
      "src",
      "src/main",
      "lib/deep/er",
      "src/main/java",
    ]);
    expect(paths(runs[2]?.files ?? [])).toEqual(["src/z.ts"]);
  });

  it("walks bottom level first: the deepest folder first", () => {
    const runs = toRuns(fs, "bottom");
    expect(runs.map((r) => r.dir)).toEqual([
      "lib/deep/er",
      "src/main/java",
      "src/main",
      "lib",
      "src",
      "",
    ]);
  });

  it("flattens the runs into the group's files", () => {
    const [g] = groupByType(fs, "top");
    expect(paths(g?.files ?? [])[0]).toBe("a.ts");
    expect(g?.runs?.length).toBe(6);
  });

  it("cuts long folder paths to …/last/segments/ within 34 characters", () => {
    expect(folderLabel("")).toBe("/");
    expect(folderLabel("src/main")).toBe("src/main/");
    const long = "packages/server/src/main/java/com/example/service";
    const label = folderLabel(long);
    expect(label.startsWith("…/")).toBe(true);
    expect(label.endsWith("/service/")).toBe(true);
    expect(label.length).toBeLessThanOrEqual(34);
    // The longest tail that still fits is kept.
    expect(label).toBe("…/main/java/com/example/service/");
  });
});

describe("by folder", () => {
  const fs = [
    file("README.md"),
    file("src/main/java/A.java"),
    file("src/main/java/b.java"),
    file("src/util.ts"),
    file("web/only/deep/x.ts"),
    file("docs/zeta.md"),
    file("docs/Alpha.md"),
  ];

  const names = (nodes: TreeNode[]) =>
    nodes.map((n) => (n.kind === "folder" ? `${n.name}/` : n.file.path));

  it("puts folders before files, both A to Z", () => {
    const tree = buildTree(fs);
    expect(names(tree)).toEqual(["docs/", "src/", "web/only/deep/", "README.md"]);
    const docs = tree[0];
    expect(docs?.kind === "folder" && names(docs.children)).toEqual([
      "docs/Alpha.md",
      "docs/zeta.md",
    ]);
  });

  it("collapses a chain of single-child folders into one row, and only a chain", () => {
    const tree = buildTree([...fs, file("src/main/other.ts")]);
    const src = tree.find((n) => n.kind === "folder" && n.name === "src");
    expect(src?.kind === "folder" && names(src.children)).toEqual(["main/", "src/util.ts"]);
    const only = buildTree([file("a/b/c/d.ts"), file("a/b/e.ts")]);
    expect(names(only)).toEqual(["a/b/"]);
    const first = only[0];
    expect(first?.kind === "folder" && names(first.children)).toEqual(["c/", "a/b/e.ts"]);
    const main = buildTree(fs.slice(1, 3));
    expect(names(main)).toEqual(["src/main/java/"]);
  });

  it("counts every file below a folder", () => {
    const src = buildTree(fs).find((n) => n.kind === "folder" && n.name === "src");
    expect(src?.kind === "folder" && src.files.length).toBe(3);
  });

  it("gives the order the list shows", () => {
    expect(paths(treeFiles(buildTree(fs)))).toEqual([
      "docs/Alpha.md",
      "docs/zeta.md",
      "src/main/java/A.java",
      "src/main/java/b.java",
      "src/util.ts",
      "web/only/deep/x.ts",
      "README.md",
    ]);
    expect(paths(listOrder(fs, "folder", "path"))[0]).toBe("docs/Alpha.md");
    expect(paths(listOrder(fs, "type", "path"))[0]).toBe("README.md");
  });
});

describe("tallies", () => {
  it("count viewed over counted files and list what `all` would tick", () => {
    const a = file("a.ts");
    const b = file("b.ts");
    const lock = file("c.lock", "lock");
    const marks = new Map([[a.path, a.contentKey]]);
    expect(tally([a, b, lock], marks)).toEqual({ viewed: 1, total: 2 });
    expect(paths(unviewed([a, b, lock], marks))).toEqual(["b.ts"]);
  });
});

describe("groupByPlan", () => {
  const files = [
    file("src/a.ts", "application"),
    file("src/b.ts", "backend"),
    file("src/a.test.ts", "test"),
    file("README.md", "documentation"),
    file("config.yml", "configuration"),
    file("notes.txt", "other"),
    file("late.ts", "application"),
    file("yarn.lock", "lock"),
  ];

  it("puts code first, then Tests, Documentation, Configuration and Other, each in the plan's order", () => {
    const g = groupByPlan(files, [
      {
        title: "All of it",
        paths: ["notes.txt", "config.yml", "README.md", "src/a.test.ts", "src/b.ts", "src/a.ts"],
      },
    ]);
    const t = g.topics[0];
    expect(t?.sections.map((s) => [s.label, paths(s.files)])).toEqual([
      [null, ["src/b.ts", "src/a.ts"]],
      ["Tests", ["src/a.test.ts"]],
      ["Documentation", ["README.md"]],
      ["Configuration", ["config.yml"]],
      ["Other", ["notes.txt"]],
    ]);
    expect(paths(t?.files ?? [])).toEqual([
      "src/b.ts",
      "src/a.ts",
      "src/a.test.ts",
      "README.md",
      "config.yml",
      "notes.txt",
    ]);
  });

  it("lists files gained after the plan as extra, and lock files apart", () => {
    const g = groupByPlan(files, [{ title: "T", paths: ["src/a.ts"] }]);
    expect(paths(g.extra)).toEqual([
      "src/b.ts",
      "src/a.test.ts",
      "README.md",
      "config.yml",
      "notes.txt",
      "late.ts",
    ]);
    expect(paths(g.locks)).toEqual(["yarn.lock"]);
    expect(paths(planOrder(g)).at(-1)).toBe("yarn.lock");
  });

  it("skips paths the PR no longer has, drops empty topics and counts a path once", () => {
    const g = groupByPlan(files, [
      { title: "Gone", paths: ["removed.ts"] },
      { title: "Real", paths: ["src/a.ts", "yarn.lock", "src/a.ts"] },
      { title: "Again", paths: ["src/a.ts"] },
    ]);
    expect(g.topics.map((t) => [t.index, t.title, paths(t.files)])).toEqual([
      [0, "Real", ["src/a.ts"]],
    ]);
  });

  it("finds the topic of a file; none for extra and lock files", () => {
    const g = groupByPlan(files, [
      { title: "A", paths: ["src/a.ts"] },
      { title: "B", paths: ["src/b.ts"] },
    ]);
    expect(topicIndexOf(g, "src/b.ts")).toBe(1);
    expect(topicIndexOf(g, "late.ts")).toBeNull();
    expect(topicIndexOf(g, "yarn.lock")).toBeNull();
  });
});
