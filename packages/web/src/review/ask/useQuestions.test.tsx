import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQuestions } from "./useQuestions";

const OPTIONS = {
  tools: ["claude-code", "t3"],
  claudeCode: { models: ["sonnet"], efforts: ["medium"] },
  t3: { instances: ["claudeAgent"], models: ["claude-haiku-5-5"], efforts: ["low"] },
  default: { tool: "claude-code", model: "sonnet", effort: "medium" },
};
const CHOICE = { tool: "claude-code", model: "sonnet", effort: "medium" } as const;

let posts: Array<Record<string, unknown>>;
beforeEach(() => {
  posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (input === "/api/review/settings") {
        return json({ ai: true, plan: { model: "sonnet", effort: "medium" }, ask: OPTIONS });
      }
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return json({ id: "q1", status: "done" }, 202);
      }
      return json([]);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const NEW = { ...CHOICE, question: "Why?", path: "a.ts", side: "new", start: 1, end: 1 } as const;

describe("useQuestions on a local review", () => {
  it("tells the server a new thread was asked with uncommitted changes shown", async () => {
    const { result } = renderHook(() => useQuestions("local:/r:b...main", true));
    await waitFor(() => expect(result.current).not.toBeNull());
    await act(async () => result.current?.send({ ...NEW }));
    expect(posts).toEqual([{ ...NEW, uncommitted: true }]);
  });

  it("leaves a follow-up alone (the thread keeps its own choice) and says nothing when the switch is off", async () => {
    const on = renderHook(() => useQuestions("local:/r:b...main", true));
    await waitFor(() => expect(on.result.current).not.toBeNull());
    await act(async () =>
      on.result.current?.send({ ...CHOICE, question: "More?", threadId: "q1" }),
    );
    expect(posts[0]).toEqual({ ...CHOICE, question: "More?", threadId: "q1" });
    const off = renderHook(() => useQuestions("local:/r:b...main", false));
    await waitFor(() => expect(off.result.current).not.toBeNull());
    await act(async () => off.result.current?.send({ ...NEW }));
    expect(posts[1]).toEqual({ ...NEW });
  });
});
