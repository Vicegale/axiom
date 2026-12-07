import { describe, expect, it } from "vitest";
import {
  parseReviewRepo,
  parseReviewTarget,
  type RemoteReviewTarget,
  reviewFilesUrl,
  reviewRepoLabel,
  reviewWebUrl,
  validBranchName,
} from "./review-id.js";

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
    const g = parseReviewTarget("github:cli/cli#12") as RemoteReviewTarget;
    const l = parseReviewTarget("gitlab:git.io/a/b!3") as RemoteReviewTarget;
    expect(g && reviewWebUrl(g)).toBe("https://github.com/cli/cli/pull/12");
    expect(g && reviewFilesUrl(g)).toBe("https://github.com/cli/cli/pull/12/files");
    expect(l && reviewWebUrl(l)).toBe("https://git.io/a/b/-/merge_requests/3");
    expect(l && reviewFilesUrl(l)).toBe("https://git.io/a/b/-/merge_requests/3/diffs");
  });
});

describe("local ids", () => {
  const local = (id: string, repo: string, branch: string | null, base: string | null) => ({
    id,
    platform: "local",
    repo,
    branch,
    base,
  });

  it("reads the full id by splitting on the last colon, then on three dots", () => {
    expect(parseReviewTarget("local:/home/me/app:feat/x...main")).toEqual(
      local("local:/home/me/app:feat/x...main", "/home/me/app", "feat/x", "main"),
    );
    expect(parseReviewTarget("local:/srv/my repo:fix-1...release/1.2")).toEqual(
      local("local:/srv/my repo:fix-1...release/1.2", "/srv/my repo", "fix-1", "release/1.2"),
    );
  });

  it("reads the two short forms", () => {
    expect(parseReviewTarget("local:/home/me/app:feat/x")).toEqual(
      local("local:/home/me/app:feat/x", "/home/me/app", "feat/x", null),
    );
    expect(parseReviewTarget("  local:/home/me/app/src  ")).toEqual(
      local("local:/home/me/app/src", "/home/me/app/src", null, null),
    );
  });

  it("rejects ids that are not a path, a branch or a base", () => {
    for (const bad of [
      "local:",
      "local:relative/path",
      "local:~/app",
      "local:/a:b:c...d",
      "local:/a:",
      "local:/a:...main",
      "local:/a:feat...",
      "local:/a:feat..x...main",
      "local:/a:-rf...main",
      "local:/a:feat...-main",
      "local:/a:feat x...main",
      "local:/a:fe~at...main",
      "local:/a:feat.lock...main",
      "local:/a:feat/...main",
      "local:/a:.hidden...main",
      "local:/a:feat....main",
    ]) {
      expect(parseReviewTarget(bad), bad).toBeNull();
    }
  });

  it("accepts the branch names git does", () => {
    for (const ok of ["main", "feat/x", "release-1.2", "a_b", "über", "v1.0.0", "x@y"]) {
      expect(validBranchName(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      "-x",
      "a..b",
      "a b",
      "a:b",
      "a^",
      "a?",
      "a*",
      "a[",
      "a\\b",
      "@{u}",
      "@",
      "a//b",
    ]) {
      expect(validBranchName(bad), bad).toBe(false);
    }
  });

  it("is not a PR link, and PR links are unchanged", () => {
    expect(parseReviewTarget("https://github.com/cli/cli/pull/12")?.platform).toBe("github");
    expect(parseReviewTarget("local:/a")?.platform).toBe("local");
  });
});

describe("review repos", () => {
  const key = (s: string) => parseReviewRepo(s)?.key ?? null;
  it("reads owner/repo, keys, PR links and repo URLs", () => {
    expect(parseReviewRepo("acme/app")).toEqual({
      key: "github:github.com/acme/app",
      platform: "github",
      host: "github.com",
      project: "acme/app",
    });
    expect(key(" acme/app.git ")).toBe("github:github.com/acme/app");
    expect(key("https://github.com/acme/app/pull/12/files")).toBe("github:github.com/acme/app");
    expect(key("github:acme/app#3")).toBe("github:github.com/acme/app");
    expect(key("https://github.com/acme/app")).toBe("github:github.com/acme/app");
    expect(key("https://github.com/acme/app/tree/main/src")).toBe("github:github.com/acme/app");
    expect(key("https://ghe.corp.io/acme/app")).toBe("github:ghe.corp.io/acme/app");
    expect(key("github:ghe.corp.io/acme/app")).toBe("github:ghe.corp.io/acme/app");
    expect(key("https://gitlab.com/grp/sub/proj")).toBe("gitlab:gitlab.com/grp/sub/proj");
    expect(key("https://gitlab.com/grp/proj/-/merge_requests/4")).toBe(
      "gitlab:gitlab.com/grp/proj",
    );
    expect(key("https://gitlab.com/grp/proj/-/tree/main")).toBe("gitlab:gitlab.com/grp/proj");
    expect(key("gitlab:git.corp.io/grp/proj")).toBe("gitlab:git.corp.io/grp/proj");
  });

  it("refuses what is not a repo", () => {
    for (const bad of [
      "",
      "acme",
      "a/b/c",
      "github:acme",
      "gitlab:host/onlyone",
      "ftp://x/a/b",
      "local:/x",
      "https://github.com/acme",
    ]) {
      expect(parseReviewRepo(bad)).toBeNull();
    }
  });

  it("labels github.com repos without their host", () => {
    expect(reviewRepoLabel(parseReviewRepo("acme/app") as never)).toBe("acme/app");
    expect(reviewRepoLabel(parseReviewRepo("gitlab:gitlab.com/g/p") as never)).toBe(
      "gitlab.com/g/p",
    );
  });
});
