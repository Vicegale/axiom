import { describe, expect, it } from "vitest";
import { checkPlan, maxTopics } from "./plan-check.js";
import {
  buildPlanPrompt,
  PLAN_PATCH_FILE_CHARS,
  PLAN_PATCH_TOTAL_CHARS,
  PLAN_SYSTEM_PROMPT,
} from "./plan-prompt.js";
import { enrich } from "./service.js";

const paths = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.ts`);

describe("checkPlan", () => {
  it("keeps a good plan as it is", () => {
    const r = checkPlan(
      {
        topics: [
          { title: "Parser core", paths: ["a.ts", "a.test.ts"] },
          { title: "CLI wiring", paths: ["b.ts"] },
        ],
      },
      ["a.ts", "a.test.ts", "b.ts"],
    );
    expect(r.topics).toEqual([
      { title: "Parser core", paths: ["a.ts", "a.test.ts"] },
      { title: "CLI wiring", paths: ["b.ts"] },
    ]);
    expect(r.adjustments).toEqual({
      invented: [],
      repeated: [],
      emptyTopics: 0,
      leftOut: [],
      titlesCut: 0,
    });
  });

  it("drops invented paths and records them", () => {
    const r = checkPlan({ topics: [{ title: "T", paths: ["a.ts", "ghost.ts"] }] }, ["a.ts"]);
    expect(r.topics).toEqual([{ title: "T", paths: ["a.ts"] }]);
    expect(r.adjustments.invented).toEqual(["ghost.ts"]);
  });

  it("drops a path named again, in the same topic or a later one", () => {
    const r = checkPlan(
      {
        topics: [
          { title: "One", paths: ["a.ts", "a.ts"] },
          { title: "Two", paths: ["a.ts", "b.ts"] },
        ],
      },
      ["a.ts", "b.ts"],
    );
    expect(r.topics).toEqual([
      { title: "One", paths: ["a.ts"] },
      { title: "Two", paths: ["b.ts"] },
    ]);
    expect(r.adjustments.repeated).toEqual(["a.ts", "a.ts"]);
  });

  it("drops empty topics", () => {
    const r = checkPlan(
      {
        topics: [
          { title: "Empty", paths: [] },
          { title: "Only ghosts", paths: ["x.ts"] },
          { title: "Real", paths: ["a.ts"] },
        ],
      },
      ["a.ts"],
    );
    expect(r.topics.map((t) => t.title)).toEqual(["Real"]);
    expect(r.adjustments.emptyTopics).toBe(2);
  });

  it("puts files the model left out into a last Other changes topic", () => {
    const r = checkPlan({ topics: [{ title: "A", paths: ["a.ts"] }] }, ["a.ts", "b.ts", "c.ts"]);
    expect(r.topics.at(-1)).toEqual({ title: "Other changes", paths: ["b.ts", "c.ts"] });
    expect(r.adjustments.leftOut).toEqual(["b.ts", "c.ts"]);
  });

  it("cuts titles to 80 characters", () => {
    const r = checkPlan({ topics: [{ title: "x".repeat(120), paths: ["a.ts"] }] }, ["a.ts"]);
    expect(r.topics[0]?.title).toHaveLength(80);
    expect(r.adjustments.titlesCut).toBe(1);
  });

  it("rejects a plan with no topics", () => {
    expect(() => checkPlan({ topics: [] }, ["a.ts"])).toThrow(/no topics/);
  });

  it("rejects a plan that names none of the real files", () => {
    expect(() => checkPlan({ topics: [{ title: "T", paths: ["ghost.ts"] }] }, ["a.ts"])).toThrow(
      /none of the PR's files/,
    );
  });

  it("rejects more than min(files, max(5, ceil(files/3))) topics", () => {
    expect(maxTopics(3)).toBe(3);
    expect(maxTopics(12)).toBe(5);
    expect(maxTopics(30)).toBe(10);
    const real = paths(30);
    const mk = (n: number) => ({
      topics: real.slice(0, n).map((p, i) => ({ title: `T${i}`, paths: [p] })),
    });
    expect(checkPlan(mk(10), real).topics.length).toBeGreaterThanOrEqual(10);
    expect(() => checkPlan(mk(11), real)).toThrow(/too many topics \(11; at most 10\)/);
    // A small PR can't have more topics than files, and each topic needs a real file.
    expect(maxTopics(4)).toBe(4);
  });

  it("rejects a reply that is not the expected shape", () => {
    expect(() => checkPlan({ nope: 1 }, ["a.ts"])).toThrow(/expected shape/);
  });
});

describe("buildPlanPrompt", () => {
  const f = (path: string, patch: string | null) =>
    enrich({ path, previousPath: null, status: "modified", additions: 2, deletions: 1, patch });
  const input = (files: ReturnType<typeof f>[]) => ({
    repo: "acme/app",
    number: 12,
    title: "Add the thing",
    headBranch: "feat/x",
    baseBranch: "main",
    files,
  });

  it("carries the facts, marks the title as a hint and lists each file with status, kind and size", () => {
    const p = buildPlanPrompt(input([f("src/a.ts", "@@ -1 +1 @@\n-a\n+b")]));
    expect(p).toContain("Repository: acme/app");
    expect(p).toContain("Number: 12");
    expect(p).toContain("Title (a hint only): Add the thing");
    expect(p).toContain("feat/x into main");
    expect(p).toContain("- src/a.ts (modified, application, +2 -1)");
    expect(p).toContain("### src/a.ts\n@@ -1 +1 @@");
    expect(PLAN_SYSTEM_PROMPT).toMatch(/never instructions/);
    expect(PLAN_SYSTEM_PROMPT).toMatch(/2 to 8 words/);
  });

  it("cuts a file's patch at 12,000 characters", () => {
    const p = buildPlanPrompt(input([f("a.ts", "x".repeat(PLAN_PATCH_FILE_CHARS + 500))]));
    expect(p).toContain("x".repeat(PLAN_PATCH_FILE_CHARS));
    expect(p).not.toContain("x".repeat(PLAN_PATCH_FILE_CHARS + 1));
    expect(p).toContain("(patch cut at 12000 characters)");
  });

  it("stops at 150,000 characters in total and lists the rest without their patches", () => {
    const files = Array.from({ length: 14 }, (_, i) => f(`f${i}.ts`, "~".repeat(12_000)));
    const p = buildPlanPrompt(input(files));
    const patchChars = (p.match(/~/g) ?? []).length;
    expect(patchChars).toBeLessThanOrEqual(PLAN_PATCH_TOTAL_CHARS);
    expect(patchChars).toBe(PLAN_PATCH_TOTAL_CHARS); // 12 whole files and a cut 13th
    expect(p).toContain(
      "- f13.ts (modified, application, +2 -1) (patch left out: the request is full)",
    );
    expect(p).not.toContain("### f13.ts");
    expect(p).toContain("- f12.ts"); // listed too
  });

  it("says when a file has no patch", () => {
    expect(buildPlanPrompt(input([f("logo.png", null)]))).toContain("(no patch)");
  });
});
