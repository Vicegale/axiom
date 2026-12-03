import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FILE_FAMILIES as CORE_FAMILIES } from "../../../../core/src/file-kinds";
import { FILE_FAMILIES } from "./families";
import { parseReviewTarget, reviewFilesUrl, reviewWebUrl } from "./review-id";

const here = dirname(fileURLToPath(import.meta.url));
/** Everything after the file's first comment block. */
const body = (path: string) => readFileSync(path, "utf8").replace(/^\/\*\*[\s\S]*?\*\//, "");

describe("the browser's copy of the review id parser", () => {
  it("is the same code as packages/core/src/review-id.ts", () => {
    expect(body(join(here, "review-id.ts"))).toBe(
      body(join(here, "../../../../core/src/review-id.ts")),
    );
  });

  it("parses the links the paste box accepts", () => {
    expect(parseReviewTarget("https://github.com/cli/cli/pull/15178")?.id).toBe(
      "github:cli/cli#15178",
    );
    expect(parseReviewTarget("github:cli/cli#15178")?.id).toBe("github:cli/cli#15178");
    expect(parseReviewTarget("https://git.example.org/a/b/c/-/merge_requests/9/diffs")?.id).toBe(
      "gitlab:git.example.org/a/b/c!9",
    );
    expect(parseReviewTarget("https://example.com/")).toBeNull();
    expect(parseReviewTarget("hello")).toBeNull();
    expect(parseReviewTarget("local:/home/me/app:feat...main")).toMatchObject({
      platform: "local",
      repo: "/home/me/app",
      branch: "feat",
      base: "main",
    });
    const t = parseReviewTarget("github:cli/cli#1");
    if (!t || t.platform === "local") throw new Error("no target");
    expect(reviewWebUrl(t)).toBe("https://github.com/cli/cli/pull/1");
    expect(reviewFilesUrl(t)).toBe("https://github.com/cli/cli/pull/1/files");
  });
});

describe("the file families", () => {
  it("match the core list, in the same reading order", () => {
    expect(FILE_FAMILIES).toEqual(CORE_FAMILIES);
  });
});
