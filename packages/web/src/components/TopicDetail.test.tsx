import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { TopicDetailData } from "../api";
import { resetLocalPaths } from "../lib/localReview";
import { entry, thread, topic } from "../test/fakeApi";
import { TopicDetail, type TopicDetailActions } from "./TopicDetail";

const NOW = new Date("2026-11-25T12:00:00");

function detail(over: Partial<TopicDetailData> = {}): TopicDetailData {
  const base = topic({ slug: "demo", title: "Demo topic", status: "wip" });
  return {
    ...base,
    openThreadStatuses: [],
    threads: [],
    links: [],
    monitorTargets: [],
    ...over,
  } as TopicDetailData;
}

function actions(): TopicDetailActions {
  return {
    onToggleMute: vi.fn(),
    onMarkStale: vi.fn(),
    onDismissStale: vi.fn(),
    onConfirmMonitor: vi.fn(),
    onDeleteEntry: vi.fn(),
    onTaskStatus: vi.fn(),
  };
}

describe("TopicDetail", () => {
  it("shows the header, goal, status note and attention callout", () => {
    render(
      <TopicDetail
        now={NOW}
        topic={detail({
          status: "hitl",
          goal: "Ship it",
          statusNote: "waiting",
          attention: { reason: "agent asked", text: "Which way?", at: "2026-11-25T09:00:00.000Z" },
        })}
        entries={[]}
        actions={actions()}
      />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Demo topic");
    expect(screen.getByText("Ship it")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
    const callout = screen.getByRole("note");
    expect(callout.textContent).toContain("agent asked:");
    expect(callout.textContent).toContain("Which way?");
  });

  it("explains a null status", () => {
    render(
      <TopicDetail now={NOW} topic={detail({ status: null })} entries={[]} actions={actions()} />,
    );
    expect(screen.getByText(/no status of its own/)).toBeTruthy();
  });

  it("offers mute and unmute", () => {
    const a = actions();
    const { rerender } = render(
      <TopicDetail now={NOW} topic={detail()} entries={[]} actions={a} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mute topic" }));
    expect(a.onToggleMute).toHaveBeenLastCalledWith(true);
    rerender(<TopicDetail now={NOW} topic={detail({ muted: true })} entries={[]} actions={a} />);
    const btn = screen.getByRole("button", { name: "Muted" });
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn);
    expect(a.onToggleMute).toHaveBeenLastCalledWith(false);
  });

  it("shows the stale prompt with both actions", () => {
    const a = actions();
    render(
      <TopicDetail
        now={NOW}
        topic={detail({ status: "idle", stalePrompt: true, lastWorkedAt: "2026-11-04T12:00:00" })}
        entries={[]}
        actions={a}
      />,
    );
    expect(screen.getByText("Idle for 21 days. Mark as stale?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark stale" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(a.onMarkStale).toHaveBeenCalledOnce();
    expect(a.onDismissStale).toHaveBeenCalledOnce();
  });

  it("has no stale prompt otherwise", () => {
    render(<TopicDetail now={NOW} topic={detail()} entries={[]} actions={actions()} />);
    expect(screen.queryByRole("group", { name: "Mark as stale?" })).toBeNull();
  });

  it("lists parents with Jira key, status and lock, and the epic of a ticket", () => {
    render(
      <TopicDetail
        now={NOW}
        topic={detail({
          parents: [
            {
              kind: "ticket",
              slug: "t1",
              title: "Wave I",
              status: "wip",
              jiraKey: "MTG-214",
              jiraStatus: "In Progress",
              locked: true,
            },
            {
              kind: "epic",
              slug: "e1",
              title: "Axiom",
              status: "wip",
              jiraKey: null,
              jiraStatus: null,
              locked: false,
            },
          ],
        })}
        ticketEpics={{ t1: "MTG next phase 2" }}
        entries={[]}
        actions={actions()}
      />,
    );
    expect(screen.getByText("MTG-214 In Progress")).toBeTruthy();
    // Jira owns the first parent's status; the epic has a manual status of wip, shown in its chip.
    expect(document.querySelector(".parents .cs:not(:has(+ .lock))")?.textContent).toBe("wip");
    expect(screen.getByText("Wave I")).toBeTruthy();
    expect(screen.getByLabelText("Status owned by Jira")).toBeTruthy();
    expect(screen.getByText("in MTG next phase 2")).toBeTruthy();
    expect(screen.getAllByLabelText("Status owned by Jira")).toHaveLength(1);
  });

  it("hides the manual parent status when it is to do", () => {
    render(
      <TopicDetail
        now={NOW}
        topic={detail({
          parents: [
            {
              kind: "epic",
              slug: "e",
              title: "Axiom",
              status: "to do",
              jiraKey: null,
              jiraStatus: null,
              locked: false,
            },
          ],
        })}
        entries={[]}
        actions={actions()}
      />,
    );
    expect(screen.getByText("Axiom")).toBeTruthy();
    expect(screen.queryByText("to do")).toBeNull();
  });

  it("offers Open in T3 for T3 threads and a resume command for Claude Code threads", () => {
    render(
      <TopicDetail
        now={NOW}
        topic={detail({
          threads: [
            thread({
              id: 1,
              title: "T",
              provider: "t3",
              open: { kind: "url", url: "t3code://threads/e/t" },
            }),
            thread({
              id: 2,
              title: "C",
              provider: "claude-code",
              open: { kind: "command", command: "claude --resume s" },
            }),
          ],
        })}
        entries={[]}
        actions={actions()}
      />,
    );
    const link = screen.getByRole("link", { name: "Open in T3" });
    expect(link.getAttribute("href")).toBe("t3code://threads/e/t");
    expect(screen.getByRole("button", { name: "Copy resume command" }).getAttribute("title")).toBe(
      "Copy: claude --resume s",
    );
  });

  it("shows threads, a links row of chips, and a watching row with Confirm only when suggested", () => {
    const a = actions();
    render(
      <TopicDetail
        now={NOW}
        topic={detail({
          threads: [thread({ id: 1, title: "Main", provider: "claude-code", status: "wip" })],
          links: [
            { id: 10, kind: "pr", target: "o/r#1", label: "First PR" },
            { id: 11, kind: "repository", target: "~/projects/x", label: null },
            { id: 12, kind: "artifact", target: "https://example.com/a", label: null },
          ],
          monitorTargets: [
            { id: 5, linkId: 10, kind: "pr-checks", state: "suggested" },
            { id: 6, linkId: 11, kind: "deploy-health", state: "confirmed" },
          ],
        })}
        entries={[entry({ id: 1 })]}
        actions={a}
      />,
    );
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Main")).toBeTruthy();
    expect(screen.getByText("Links")).toBeTruthy();
    expect(screen.getByText("Watching")).toBeTruthy();
    const pr = screen.getByText("First PR");
    expect(pr.getAttribute("href")).toBe("https://github.com/o/r/pull/1");
    expect(pr.getAttribute("target")).toBe("_blank");
    expect(pr.getAttribute("rel")).toBe("noreferrer");
    expect(pr.getAttribute("title")).toBe("First PR: o/r#1");
    const repo = screen.getByText("~/projects/x");
    expect(repo.getAttribute("href")).toBeNull();
    expect(repo.getAttribute("title")).toBe("~/projects/x");
    // Artifacts are a menu, not chips.
    expect(screen.queryByText("https://example.com/a", { selector: ".lchip" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Artifacts · 1/ })).toBeTruthy();
    expect(screen.getByText(/deploy-health ~\/projects\/x ✓/)).toBeTruthy();
    expect(screen.getByText("pr-checks o/r#1").className).toContain("suggested");
    const confirms = screen.getAllByRole("button", { name: /^Confirm/ });
    expect(confirms).toHaveLength(1);
    fireEvent.click(confirms[0] as HTMLElement);
    expect(a.onConfirmMonitor).toHaveBeenCalledWith(5);
  });

  it("has no Artifacts button without artifacts, and keeps other kinds as chips", () => {
    render(
      <TopicDetail
        now={NOW}
        topic={detail({
          links: [
            { id: 1, kind: "spec", target: "docs/s.md", label: null },
            { id: 2, kind: "branch", target: "feat/x", label: null },
          ],
        })}
        entries={[]}
        actions={actions()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Artifacts/ })).toBeNull();
    expect(screen.getByText("docs/s.md").className).toContain("lchip");
    expect(screen.getByText("feat/x").className).toContain("lchip");
  });

  it("puts the Artifacts button after the other link kinds, with the count", () => {
    const { container } = render(
      <TopicDetail
        now={NOW}
        topic={detail({
          links: [
            { id: 1, kind: "artifact", target: "a.md", label: "A", description: "About A" },
            { id: 2, kind: "artifact", target: "b.png", label: null },
            { id: 3, kind: "branch", target: "feat/x", label: null },
          ],
        })}
        entries={[]}
        actions={actions()}
      />,
    );
    const lines = [...container.querySelectorAll(".lline")];
    expect(lines).toHaveLength(2);
    expect(lines[0]?.textContent).toContain("feat/x");
    expect(lines[1]?.querySelector("button")?.getAttribute("aria-label")).toBe("Artifacts · 2");
    expect(lines[1]?.querySelector(".lkind")?.textContent).toBe("artifact");
    expect(screen.getByText("About A")).toBeTruthy();
  });

  it("shows no links or watching row, and no empty block, without links and targets", () => {
    const { container } = render(
      <TopicDetail now={NOW} topic={detail()} entries={[]} actions={actions()} />,
    );
    expect(screen.queryByText("Links")).toBeNull();
    expect(screen.queryByText("Watching")).toBeNull();
    expect(screen.queryByText(/None yet/)).toBeNull();
    expect(container.querySelector(".two")).toBeNull();
  });

  it("passes the density to the history and wires delete", () => {
    const a = actions();
    const { container } = render(
      <TopicDetail
        now={NOW}
        topic={detail()}
        entries={[entry({ id: 4 })]}
        density="dense"
        actions={a}
      />,
    );
    expect(container.querySelector(".hist.dense")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete entry 4" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(a.onDeleteEntry).toHaveBeenCalledWith(4);
  });
});

describe("TopicDetail T3 picker", () => {
  it("offers the Attach T3 thread button in the Threads section", () => {
    render(<TopicDetail now={NOW} topic={detail()} entries={[]} actions={actions()} />);
    expect(screen.getByRole("button", { name: "Attach T3 thread" })).toBeTruthy();
  });

  describe("links to local reviews", () => {
    const here = (path: string, repo = path) => ({
      path,
      repo,
      worktree: path,
      linked: path !== repo,
      branch: "feat",
    });
    const gone = (path: string) => ({
      path,
      repo: null,
      worktree: null,
      linked: false,
      branch: null,
    });
    let asked: string[][];

    beforeEach(() => {
      resetLocalPaths();
      asked = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url !== "/api/review/local/paths") return new Response("{}", { status: 404 });
          const paths = (JSON.parse(String(init?.body)) as { paths: string[] }).paths;
          asked.push(paths);
          const known = new Map([
            ["/home/u/proj", here("/home/u/proj")],
            ["/home/u/wt/feat", here("/home/u/wt/feat", "/home/u/proj")],
          ]);
          return new Response(
            JSON.stringify({ paths: paths.map((p) => known.get(p) ?? gone(p)) }),
            { headers: { "content-type": "application/json" } },
          );
        }),
      );
    });
    afterEach(() => vi.unstubAllGlobals());

    const links = [
      { id: 1, kind: "repository", target: "/home/u/proj", label: null },
      { id: 2, kind: "worktree", target: "/home/u/wt/feat", label: null },
      { id: 3, kind: "worktree", target: "/srv/elsewhere/wt", label: null },
      { id: 4, kind: "branch", target: "feat", label: null },
      { id: 5, kind: "project", target: "/home/u/proj", label: null },
    ];

    it("turns repository, worktree, project and branch text into links, one request", async () => {
      const loc = memoryLocation({ path: "/", record: true });
      render(
        <Router hook={loc.hook}>
          <TopicDetail now={NOW} topic={detail({ links })} entries={[]} actions={actions()} />
        </Router>,
      );
      // The text turns into a link once the server has answered.
      await waitFor(() =>
        expect(screen.getByText("/home/u/wt/feat").getAttribute("href")).not.toBeNull(),
      );
      const wt = screen.getByText("/home/u/wt/feat");
      expect(wt.getAttribute("href")).toBe("/review/local%3A%2Fhome%2Fu%2Fwt%2Ffeat");
      expect(wt.getAttribute("title")).toBe("/home/u/wt/feat");
      const repos = screen.getAllByText("/home/u/proj");
      expect(repos.map((r) => r.getAttribute("href"))).toEqual([
        "/review/local%3A%2Fhome%2Fu%2Fproj",
        "/review/local%3A%2Fhome%2Fu%2Fproj",
      ]);
      expect(screen.getByText("feat").getAttribute("href")).toBe(
        "/review/local%3A%2Fhome%2Fu%2Fproj%3Afeat",
      );
      // Not on this machine: plain text, as before.
      const away = screen.getByText("/srv/elsewhere/wt");
      expect(away.getAttribute("href")).toBeNull();
      expect(away.getAttribute("title")).toBe("/srv/elsewhere/wt");
      // One batched request, each path once.
      expect(asked).toEqual([["/home/u/proj", "/home/u/wt/feat", "/srv/elsewhere/wt"]]);
      fireEvent.click(wt);
      expect(loc.history?.at(-1)).toBe("/review/local%3A%2Fhome%2Fu%2Fwt%2Ffeat");
    });

    it("keeps a branch plain when the topic has no repo here, and asks nothing without paths", async () => {
      const { rerender } = render(
        <TopicDetail
          now={NOW}
          topic={detail({
            links: [
              { id: 1, kind: "repository", target: "/srv/elsewhere", label: null },
              { id: 2, kind: "branch", target: "feat", label: null },
            ],
          })}
          entries={[]}
          actions={actions()}
        />,
      );
      await waitFor(() => expect(asked).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.getByText("feat").getAttribute("href")).toBeNull();
      expect(screen.getByText("/srv/elsewhere").getAttribute("href")).toBeNull();
      rerender(
        <TopicDetail
          now={NOW}
          topic={detail({ links: [{ id: 2, kind: "branch", target: "feat", label: null }] })}
          entries={[]}
          actions={actions()}
        />,
      );
      expect(asked).toHaveLength(1);
    });

    it("links the target in a Watching chip too", async () => {
      render(
        <TopicDetail
          now={NOW}
          topic={detail({
            links: [links[0] as (typeof links)[number]],
            monitorTargets: [{ id: 6, linkId: 1, kind: "deploy-health", state: "confirmed" }],
          })}
          entries={[]}
          actions={actions()}
        />,
      );
      await waitFor(() =>
        expect(
          screen.getByText("/home/u/proj", { selector: ".mchip-review" }).getAttribute("href"),
        ).toBe("/review/local%3A%2Fhome%2Fu%2Fproj"),
      );
    });
  });
});
