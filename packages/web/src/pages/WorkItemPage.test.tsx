import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import type { EpicItem, Parent, TicketItem } from "../api";
import { slugify } from "../components/WorkItemPicker";
import { expectAccessible } from "../test/axe";
import { FakeServer, linkTasks, task, topic } from "../test/fakeApi";

// Task sizes, topic status, parents, and ticket and epic pages
// (docs/spec/01-tracker.md, "Managing the tracker from the UI").

let server: FakeServer;

beforeEach(() => {
  server = new FakeServer();
  server.install();
});
afterEach(() => vi.unstubAllGlobals());

function open(path = "/") {
  const loc = memoryLocation({ path, record: true });
  render(<App router={{ hook: loc.hook }} />);
  return loc;
}

const ticketItem = (over: Partial<TicketItem> & { slug: string }): TicketItem => ({
  title: `Ticket ${over.slug}`,
  status: "to do",
  jiraKey: null,
  jiraStatus: null,
  locked: false,
  topicCount: 0,
  epics: [],
  ...over,
});
const epicItem = (over: Partial<EpicItem> & { slug: string }): EpicItem => ({
  title: `Epic ${over.slug}`,
  status: "to do",
  jiraKey: null,
  jiraStatus: null,
  locked: false,
  topicCount: 0,
  ticketCount: 0,
  ...over,
});
const parentOf = (kind: "ticket" | "epic", it: TicketItem | EpicItem): Parent => ({
  kind,
  slug: it.slug,
  title: it.title,
  status: it.status,
  jiraKey: it.jiraKey,
  jiraStatus: it.jiraStatus,
  locked: it.locked,
});

function seed() {
  const ep = epicItem({ slug: "ep", title: "Platform", ticketCount: 1, topicCount: 2 });
  const tk = ticketItem({
    slug: "tk",
    title: "Login flow",
    topicCount: 1,
    epics: [{ slug: "ep", title: "Platform" }],
  });
  const jira = ticketItem({
    slug: "jr",
    title: "From Jira",
    jiraKey: "AX-7",
    jiraStatus: "In Review",
    locked: true,
  });
  server.epics = [ep];
  server.tickets = [tk, jira];
  server.topics = [
    topic({ slug: "a", title: "Alpha", status: "wip", parents: [parentOf("ticket", tk)] }),
    topic({ slug: "b", title: "Beta", status: "idle", parents: [parentOf("epic", ep)] }),
    topic({ slug: "c", title: "Gamma", status: "idle" }),
  ];
}

describe("the topic page", () => {
  it("sets and clears a task's size from its row", async () => {
    seed();
    server.tasks.set("c", linkTasks([task({ key: "A", title: "First" })]));
    open("/topic/c");
    const size = (await screen.findByRole("combobox", { name: "Size of A" })) as HTMLSelectElement;
    expect(size.value).toBe("");
    fireEvent.change(size, { target: { value: "M" } });
    await waitFor(() =>
      expect(server.called("PATCH", "/api/topics/c/tasks/A")[0]?.body).toEqual({ size: "M" }),
    );
    await waitFor(() =>
      expect((screen.getByRole("combobox", { name: "Size of A" }) as HTMLSelectElement).value).toBe(
        "M",
      ),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Size of A" }), {
      target: { value: "" },
    });
    await waitFor(() =>
      expect(server.called("PATCH", "/api/topics/c/tasks/A")[1]?.body).toEqual({ size: null }),
    );
  });

  it("sets the topic's status by hand", async () => {
    seed();
    open("/topic/c");
    const status = (await screen.findByRole("combobox", {
      name: "Topic status",
    })) as HTMLSelectElement;
    expect(status.value).toBe("idle");
    fireEvent.change(status, { target: { value: "done" } });
    await waitFor(() =>
      expect(server.called("POST", "/api/topics/c/status")[0]?.body).toEqual({ status: "done" }),
    );
  });

  it("links parent chips to their pages, removes a parent and adds an existing one", async () => {
    seed();
    const loc = open("/topic/a");
    const reader = await screen.findByRole("main", { name: "Selected topic" });
    const chip = await within(reader).findByRole("link", { name: /Login flow/ });
    expect(chip.getAttribute("href")).toBe("/ticket/tk");

    fireEvent.click(screen.getByRole("button", { name: "Remove ticket Login flow" }));
    await waitFor(() =>
      expect(server.called("DELETE", "/api/topics/a/parents/ticket/tk")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(within(reader).queryByRole("link", { name: /Login flow/ })).toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add parent" }));
    const dialog = await screen.findByRole("dialog", { name: "Add parent" });
    // Both kinds are offered; filtering narrows the list.
    await within(dialog).findByRole("button", { name: "Add epic Platform" });
    fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: "ax-7" } });
    expect(within(dialog).queryByRole("button", { name: "Add epic Platform" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add ticket From Jira" }));
    await waitFor(() =>
      expect(server.called("PUT", "/api/topics/a/parents/ticket/jr")).toHaveLength(1),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(await within(reader).findByRole("link", { name: /From Jira/ }));
    expect(loc.history?.at(-1)).toBe("/ticket/jr");
  });

  it("creates an epic from the picker and adds it in one go", async () => {
    seed();
    open("/topic/c");
    fireEvent.click(await screen.findByRole("button", { name: "Add parent" }));
    const dialog = await screen.findByRole("dialog", { name: "Add parent" });
    fireEvent.click(within(dialog).getByRole("button", { name: "+ New epic" }));
    fireEvent.change(within(dialog).getByLabelText("Title"), {
      target: { value: "Billing & Plans" },
    });
    expect((within(dialog).getByLabelText("Slug") as HTMLInputElement).value).toBe("billing-plans");
    // A Jira key without its URL is refused before it reaches the server.
    fireEvent.change(within(dialog).getByLabelText("Jira key"), { target: { value: "AX-1" } });
    const submit = within(dialog).getByRole("button", { name: "Create and add epic" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Jira key"), { target: { value: "" } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(server.called("POST", "/api/epics")[0]?.body).toEqual({
        slug: "billing-plans",
        title: "Billing & Plans",
      }),
    );
    await waitFor(() =>
      expect(server.called("PUT", "/api/topics/c/parents/epic/billing-plans")).toHaveLength(1),
    );
  });
});

describe("ticket and epic pages", () => {
  it("lists epics with their tickets in the rail, and opens an epic's page", async () => {
    seed();
    const loc = open("/");
    const rail = await screen.findByRole("navigation", { name: "Mailboxes" });
    await within(rail).findByRole("heading", { name: "Tickets & epics" });
    const epicNav = await within(rail).findByRole("link", { name: /Platform/ });
    expect(within(rail).getByRole("link", { name: /Login flow/ }).className).toContain("nav-sub");
    fireEvent.click(epicNav);
    expect(loc.history?.at(-1)).toBe("/epic/ep");
    await screen.findByRole("heading", { level: 1, name: "Platform" });
    expect(epicNav.getAttribute("aria-current")).toBe("page");
    // Its ticket with the ticket's topic, then the topic directly under it.
    const tickets = screen
      .getByRole("heading", { name: "Tickets" })
      .closest("section") as HTMLElement;
    expect(
      within(tickets)
        .getByRole("link", { name: /Login flow/ })
        .getAttribute("href"),
    ).toBe("/ticket/tk");
    expect(within(tickets).getByRole("link", { name: "Alpha" })).toBeTruthy();
    const direct = screen
      .getByRole("heading", { name: "Topics directly under this epic" })
      .closest("section") as HTMLElement;
    expect(within(direct).getByRole("link", { name: "Beta" }).getAttribute("href")).toBe(
      "/topic/b",
    );
  });

  it("sets a ticket's status, edits it, and manages its epics and topics", async () => {
    seed();
    open("/ticket/tk");
    await screen.findByRole("heading", { level: 1, name: "Login flow" });
    fireEvent.change(screen.getByRole("combobox", { name: "Ticket status" }), {
      target: { value: "wip" },
    });
    await waitFor(() =>
      expect(server.called("POST", "/api/tickets/tk/status")[0]?.body).toEqual({ status: "wip" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit ticket" });
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Login v2" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.called("PATCH", "/api/tickets/tk")[0]?.body).toEqual({ title: "Login v2" }),
    );
    await screen.findByRole("heading", { level: 1, name: "Login v2" });

    fireEvent.click(screen.getByRole("button", { name: "Remove epic Platform" }));
    await waitFor(() =>
      expect(server.called("DELETE", "/api/tickets/tk/epics/ep")).toHaveLength(1),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add topic" }));
    const dialog = await screen.findByRole("dialog", { name: "Add topic" });
    expect(within(dialog).queryByRole("button", { name: "Add topic Alpha" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add topic Gamma" }));
    await waitFor(() =>
      expect(server.called("PUT", "/api/topics/c/parents/ticket/tk")).toHaveLength(1),
    );
    await screen.findByRole("link", { name: "Gamma" });

    fireEvent.click(screen.getByRole("button", { name: "Remove Alpha" }));
    await waitFor(() =>
      expect(server.called("DELETE", "/api/topics/a/parents/ticket/tk")).toHaveLength(1),
    );
  });

  it("shows a Jira-linked ticket's status as locked and unlinks it from the edit form", async () => {
    seed();
    open("/ticket/jr");
    await screen.findByRole("heading", { level: 1, name: "From Jira" });
    expect(screen.queryByRole("combobox", { name: "Ticket status" })).toBeNull();
    expect(screen.getByText(/AX-7 In Review/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit ticket" });
    fireEvent.change(within(form).getByLabelText("Jira key"), { target: { value: "" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(server.called("PATCH", "/api/tickets/jr")[0]?.body).toEqual({
        title: "From Jira",
        jira: null,
      }),
    );
    await screen.findByRole("combobox", { name: "Ticket status" });
  });

  it("says when a ticket does not exist", async () => {
    seed();
    open("/ticket/nope");
    expect((await screen.findByRole("alert")).textContent).toContain('No ticket called "nope"');
  });

  it("opens the same page in the Board and Console layouts, and from the Console tree", async () => {
    seed();
    server.settings = { ...server.settings, layout: "console" };
    const loc = open("/");
    const tree = await screen.findByRole("navigation", { name: "Hierarchy" });
    fireEvent.click(await within(tree).findByRole("link", { name: /Login flow/ }));
    expect(loc.history?.at(-1)).toBe("/ticket/tk");
    await screen.findByRole("heading", { level: 1, name: "Login flow" });
  });
});

describe("accessibility", () => {
  it("the topic page with its controls, the picker, and both work item pages pass axe", async () => {
    seed();
    server.tasks.set("a", linkTasks([task({ key: "A", title: "First", size: "S" })]));
    const loc = open("/topic/a");
    await screen.findByRole("combobox", { name: "Size of A" });
    await expectAccessible();
    fireEvent.click(screen.getByRole("button", { name: "Add parent" }));
    const dialog = await screen.findByRole("dialog", { name: "Add parent" });
    await within(dialog).findByRole("button", { name: "Add epic Platform" });
    await expectAccessible();
    fireEvent.click(within(dialog).getByRole("button", { name: "+ New ticket" }));
    await expectAccessible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await act(async () => loc.navigate("/epic/ep"));
    await screen.findByRole("heading", { level: 1, name: "Platform" });
    await expectAccessible();
    await act(async () => loc.navigate("/ticket/tk"));
    await screen.findByRole("heading", { level: 1, name: "Login flow" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await expectAccessible();
  });
});

describe("slugify", () => {
  it("makes lowercase kebab-case slugs", () => {
    expect(slugify("  Billing & Plans! ")).toBe("billing-plans");
    expect(slugify("Ünïcode Épic")).toBe("unicode-epic");
    expect(slugify("---")).toBe("");
  });
});
