import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryLocation } from "wouter/memory-location";
import { App } from "../App";
import { FakeServer, topic } from "../test/fakeApi";

let server: FakeServer;

beforeEach(() => {
  server = new FakeServer();
  server.topics = [topic({ slug: "quiet", title: "Quiet topic", muted: true })];
  server.install();
  const FakeNotification = {
    permission: "default" as NotificationPermission,
    requestPermission: vi.fn(async () => {
      FakeNotification.permission = "granted";
      return "granted" as NotificationPermission;
    }),
  };
  vi.stubGlobal("Notification", FakeNotification);
});
afterEach(() => vi.unstubAllGlobals());

function open() {
  render(<App router={{ hook: memoryLocation({ path: "/settings" }).hook }} />);
}

describe("Settings page", () => {
  it("offers all three layouts and saves the choice", async () => {
    open();
    const inbox = (await screen.findByLabelText("Inbox")) as HTMLInputElement;
    expect(inbox.checked).toBe(true);
    expect((screen.getByLabelText("Board") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Console") as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText("coming soon")).toBeNull();
    fireEvent.click(screen.getByLabelText("Board"));
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[0]?.body).toEqual({ layout: "board" }),
    );
  });

  it("saves the theme", async () => {
    open();
    fireEvent.click(await screen.findByLabelText("Light"));
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[0]?.body).toEqual({ theme: "light" }),
    );
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
  });

  it("shows each notification kind as on unless muted, and saves the muted list", async () => {
    server.settings.mutedKinds = ["jira changed"];
    open();
    const jira = (await screen.findByLabelText("Jira status changed")) as HTMLInputElement;
    expect(jira.checked).toBe(false);
    expect((screen.getByLabelText("Thread error") as HTMLInputElement).checked).toBe(true);
    // Eight notification kinds, and the Review section's AI box.
    expect(screen.getAllByRole("checkbox")).toHaveLength(9);
    fireEvent.click(screen.getByLabelText("Thread error"));
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[0]?.body).toEqual({
        mutedKinds: ["jira changed", "error"],
      }),
    );
    fireEvent.click(screen.getByLabelText("Jira status changed"));
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[1]?.body).toEqual({ mutedKinds: ["error"] }),
    );
  });

  it("has a Review section: AI on, Sonnet, medium, 5 minutes, saved as a whole", async () => {
    open();
    const ai = (await screen.findByLabelText("AI on the review page")) as HTMLInputElement;
    expect(ai.checked).toBe(true);
    expect((screen.getByLabelText("Reading plan model") as HTMLSelectElement).value).toBe("sonnet");
    expect((screen.getByLabelText("Effort") as HTMLSelectElement).value).toBe("medium");
    const mins = screen.getByLabelText(
      "Minutes before a review call is stopped",
    ) as HTMLInputElement;
    expect(mins.value).toBe("5");
    fireEvent.click(ai);
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[0]?.body).toEqual({
        review: { ai: false, plan: { model: "sonnet", effort: "medium" }, timeoutMin: 5 },
      }),
    );
    fireEvent.change(screen.getByLabelText("Reading plan model"), { target: { value: "opus" } });
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[1]?.body).toMatchObject({
        review: { plan: { model: "opus", effort: "medium" } },
      }),
    );
    // The section remounts when the saved settings change, so look the box up again.
    fireEvent.change(screen.getByLabelText("Minutes before a review call is stopped"), {
      target: { value: "9" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save the review timeout" }));
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[2]?.body).toMatchObject({
        review: { timeoutMin: 9 },
      }),
    );
  });

  it("lists muted topics and unmutes them", async () => {
    open();
    await screen.findByText("Quiet topic", { selector: ".muted-list span" });
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    await waitFor(() =>
      expect(server.called("POST", "/api/topics/quiet/mute")[0]?.body).toEqual({ muted: false }),
    );
    await screen.findByText("No topics are muted.");
  });

  it("saves the stale threshold", async () => {
    open();
    const input = (await screen.findByLabelText("Days idle before the prompt")) as HTMLInputElement;
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "30" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(server.called("PUT", "/api/settings")[0]?.body).toEqual({ staleAfterDays: 30 }),
    );
  });

  it("shows the browser permission and requests it", async () => {
    open();
    await screen.findByText("Not asked yet.");
    fireEvent.click(screen.getByRole("button", { name: "Allow browser notifications" }));
    await screen.findByText(/Granted/);
    expect(screen.queryByRole("button", { name: "Allow browser notifications" })).toBeNull();
  });
});
