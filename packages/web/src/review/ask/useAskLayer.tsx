import { type ReactNode, useCallback, useMemo, useState } from "react";
import "../../styles/review-ask.css";
import type { RemoteReviewTarget } from "../lib/review-id";
import type { ReviewFile } from "../types";
import { AskBox } from "./AskBox";
import { rememberedChoice } from "./choice";
import { lineText, pick, type Selection } from "./selection";
import { Thread, type ThreadContext } from "./Thread";
import type { AskSide, ReviewQuestion } from "./types";
import type { QuestionsState } from "./useQuestions";

/** What the page gives a file's pane when AI is on. */
export interface AskContext {
  state: QuestionsState;
  target: RemoteReviewTarget;
  headSha: string;
  /** Paths the PR changes. */
  changed: ReadonlySet<string>;
  openFile: (path: string) => void;
}

/** What the diff body draws: the hover buttons' state, the draft box and the threads. */
export interface AskLayer {
  selection: Selection | null;
  onPick: (side: AskSide, no: number, shift: boolean) => void;
  /** The ask box under the last selected line. */
  draft: ReactNode;
  /** Threads of this file, each with the line it hangs under. */
  threads: Array<{ id: string; side: AskSide; end: number; node: ReactNode }>;
}

/** Groups a file's questions into threads (oldest first), in the order their first turns were asked. */
export function threadsOf(questions: readonly ReviewQuestion[], path: string): ReviewQuestion[][] {
  const byThread = new Map<string, ReviewQuestion[]>();
  for (const q of questions) {
    if (q.path !== path) continue;
    const list = byThread.get(q.threadId);
    if (list) list.push(q);
    else byThread.set(q.threadId, [q]);
  }
  return [...byThread.values()];
}

/** The selection, the draft box and the threads of one file's pane. Undefined when AI is off. */
export function useAskLayer(ask: AskContext | undefined, file: ReviewFile): AskLayer | undefined {
  const [selection, setSelection] = useState<Selection | null>(null);
  const onPick = useCallback(
    (side: AskSide, no: number, shift: boolean) => setSelection((s) => pick(s, side, no, shift)),
    [],
  );
  const questions = ask?.state.questions;
  const groups = useMemo(
    () => (questions ? threadsOf(questions, file.path) : []),
    [questions, file.path],
  );

  if (!ask) return undefined;
  const ctx: ThreadContext = {
    target: ask.target,
    headSha: ask.headSha,
    changed: ask.changed,
    openFile: ask.openFile,
    state: ask.state,
  };
  const label = selection
    ? `Ask about ${lineText(selection.start, selection.end)}${selection.side === "old" ? " (before the change)" : ""}`
    : "";
  const draft = selection ? (
    <AskBox
      key={`${selection.side}:${selection.start}-${selection.end}`}
      label={label}
      options={ask.state.options}
      initial={rememberedChoice(ask.state.options)}
      onCancel={() => setSelection(null)}
      onSend={async (text, choice) => {
        await ask.state.send({
          ...choice,
          question: text,
          path: file.path,
          side: selection.side,
          start: selection.start,
          end: selection.end,
        });
        setSelection(null);
      }}
    />
  ) : null;
  return {
    selection,
    onPick,
    draft,
    threads: groups.map((turns) => {
      const first = turns[0] as ReviewQuestion;
      return {
        id: first.threadId,
        side: first.side,
        end: first.end,
        node: <Thread turns={turns} ctx={ctx} />,
      };
    }),
  };
}
