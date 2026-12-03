import { describe, expect, it } from "vitest";
import { parseReviewTarget, reviewFilesUrl, reviewWebUrl } from "./review-id.js";

const gh = (id: string, host: string, project: string, number: number) => ({
  id,
  platform: "github",
  host,
  project,
  number,
});

describe("parseReviewTarget", () => {
  it("reads github.com PR links", () => {
    const t = gh("github:cli/cli#12", "github.com", "cli/cli", 12);
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12")).toEqual(t);
    expect(parseReviewTarget("  https://github.com/cli/cli/pull/12  ")).toEqual(t);
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12/files")).toEqual(t);
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12/files/abc..def")).toEqual(t);
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12/commits")).toEqual(t);
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12?diff=split#diff-abc")).toEqual(t);
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12/")).toEqual(t);
    expect(parseReviewTarget("http://github.com/cli/cli/pull/12")).toEqual(t);
  });

  it("reads GitHub links on any host", () => {
    expect(parseReviewTarget("https://ghe.example.com/acme/app/pull/7/files")).toEqual(
      gh("github:ghe.example.com/acme/app#7", "ghe.example.com", "acme/app", 7),
    );
  });

  it("reads GitLab MR links on any host, with nested groups", () => {
    const t = {
      id: "gitlab:gitlab.com/hospitality-solutions/coso/repo!34",
      platform: "gitlab",
      host: "gitlab.com",
      project: "hospitality-solutions/coso/repo",
      number: 34,
    };
    const base = "https://gitlab.com/hospitality-solutions/coso/repo/-/merge_requests/34";
    expect(parseReviewTarget(base)).toEqual(t);
    expect(parseReviewTarget(`${base}/diffs`)).toEqual(t);
    expect(parseReviewTarget(`${base}/diffs?commit_id=abc#note_1`)).toEqual(t);
    expect(parseReviewTarget(`${base}?tab=changes`)).toEqual(t);
    expect(parseReviewTarget("https://git.corp.io/a/b/-/merge_requests/1")?.id).toBe(
      "gitlab:git.corp.io/a/b!1",
    );
  });

  it("reads raw ids", () => {
    expect(parseReviewTarget("github:cli/cli#12")).toEqual(
      gh("github:cli/cli#12", "github.com", "cli/cli", 12),
    );
    expect(parseReviewTarget("github:ghe.example.com/acme/app#7")).toEqual(
      gh("github:ghe.example.com/acme/app#7", "ghe.example.com", "acme/app", 7),
    );
    expect(parseReviewTarget("gitlab:gitlab.com/g/s/p!5")).toMatchObject({
      platform: "gitlab",
      host: "gitlab.com",
      project: "g/s/p",
      number: 5,
    });
  });

  it("round-trips ids", () => {
    for (const id of [
      "github:o/r#1",
      "github:h.io/o/r#2",
      "gitlab:h.io/g/p!3",
      "gitlab:h.io/a/b/c!4",
    ]) {
      expect(parseReviewTarget(id)?.id).toBe(id);
    }
  });

  it("rejects everything else", () => {
    for (const bad of [
      "",
      "   ",
      "hello",
      "https://github.com/cli/cli",
      "https://github.com/cli/cli/issues/12",
      "https://github.com/cli/cli/pull/",
      "https://github.com/cli/cli/pull/abc",
      "https://github.com/cli/cli/pull/0",
      "https://github.com/cli/cli/pull/12/unknown",
      "https://github.com/cli/pull/12",
      "https://gitlab.com/g/p/-/issues/3",
      "https://gitlab.com/g/p/-/merge_requests/x",
      "https://gitlab.com/-/merge_requests/3",
      "https://gitlab.com/p/-/merge_requests/3",
      "ftp://github.com/cli/cli/pull/12",
      "github:cli#12",
      "github:a/b/c/d#1",
      "gitlab:gitlab.com/p!1",
      "gitlab:g/p!x",
      "javascript:alert(1)",
    ]) {
      expect(parseReviewTarget(bad), bad).toBeNull();
    }
  });
});

describe("platform URLs", () => {
  it("builds the PR page and its files page", () => {
    const g = parseReviewTarget("github:cli/cli#12");
    const l = parseReviewTarget("gitlab:git.io/a/b!3");
    expect(g && reviewWebUrl(g)).toBe("https://github.com/cli/cli/pull/12");
    expect(g && reviewFilesUrl(g)).toBe("https://github.com/cli/cli/pull/12/files");
    expect(l && reviewWebUrl(l)).toBe("https://git.io/a/b/-/merge_requests/3");
    expect(l && reviewFilesUrl(l)).toBe("https://git.io/a/b/-/merge_requests/3/diffs");
  });
});
