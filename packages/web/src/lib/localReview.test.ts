import { describe, expect, it } from "vitest";
import type { LinkItem } from "../api";
import { branchReviewId, localReviewHrefs, pathReviewId, reviewPathsOf } from "./localReview";

const link = (id: number, kind: string, target: string): LinkItem => ({
  id,
  kind,
  target,
  label: null,
});
const here = (path: string, repo = path) => ({
  path,
  repo,
  worktree: path,
  linked: path !== repo,
  branch: "main",
});

describe("local review links", () => {
  it("builds the ids and refuses what an id cannot carry", () => {
    expect(pathReviewId("/home/u/proj")).toBe("local:/home/u/proj");
    expect(pathReviewId("/home/u/proj/")).toBe("local:/home/u/proj");
    expect(pathReviewId("/home/u/a:b")).toBeNull();
    expect(branchReviewId("/home/u/proj", "feat/x")).toBe("local:/home/u/proj:feat/x");
    expect(branchReviewId("/home/u/proj", "bad name")).toBeNull();
  });

  it("asks only about absolute repository, worktree and project paths, once each", () => {
    expect(
      reviewPathsOf([
        link(1, "repository", "/a"),
        link(2, "worktree", "/a"),
        link(3, "project", "/p"),
        link(4, "project", "some-name"),
        link(5, "branch", "feat"),
        link(6, "artifact", "/a/x.md"),
        link(7, "repository", "~/a"),
      ]),
    ).toEqual(["/a", "/p"]);
  });

  it("links paths that are repos here, and a branch through the repository link first", () => {
    const links = [
      link(1, "repository", "/home/u/proj"),
      link(2, "worktree", "/home/u/wt/feat"),
      link(3, "branch", "feat"),
      link(4, "project", "/home/u/proj"),
      link(5, "worktree", "/gone"),
    ];
    const info = new Map([
      ["/home/u/proj", here("/home/u/proj")],
      ["/home/u/wt/feat", here("/home/u/wt/feat", "/home/u/other")],
    ]);
    const out = localReviewHrefs(links, (p) => info.get(p) ?? null);
    expect(out.get(1)).toBe("/review/local%3A%2Fhome%2Fu%2Fproj");
    expect(out.get(2)).toBe("/review/local%3A%2Fhome%2Fu%2Fwt%2Ffeat");
    expect(out.get(3)).toBe("/review/local%3A%2Fhome%2Fu%2Fproj%3Afeat");
    expect(out.get(4)).toBe(out.get(1));
    expect(out.has(5)).toBe(false);
  });

  it("falls back to a worktree link's repo; no repo means plain branches", () => {
    const wt = here("/home/u/wt/feat", "/home/u/proj");
    const links = [link(1, "worktree", wt.path), link(2, "branch", "feat")];
    const out = localReviewHrefs(links, (p) => (p === wt.path ? wt : null));
    expect(out.get(2)).toBe("/review/local%3A%2Fhome%2Fu%2Fproj%3Afeat");
    const none = localReviewHrefs(
      [link(1, "repository", "/gone"), link(2, "branch", "feat")],
      () => null,
    );
    expect(none.size).toBe(0);
  });
});
