import { lazy, Suspense, useEffect, useState } from "react";
import type { ReviewTarget } from "../lib/review-id";
import { AskBox } from "./AskBox";
import { normalize, rememberedChoice, TOOL_LABEL } from "./choice";
import { blobUrl, chipLabel, took } from "./links";
import { lineText } from "./selection";
import type { AskChoice, ReviewQuestion } from "./types";
import type { QuestionsState } from "./useQuestions";

const AnswerMarkdown = lazy(() => import("./AnswerMarkdown"));

export interface ThreadContext {
  target: ReviewTarget;
  /** The PR's head now: a thread asked at another head is stale. */
  headSha: string;
  /** Paths the PR changes: a citation of one opens it in the page. */
  changed: ReadonlySet<string>;
  openFile: (path: string) => void;
  state: QuestionsState;
}

/** "Reading the repo… 23s": counts up from when the turn started. */
function Elapsed({ since }: { since: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const start = since ? Date.parse(since) : now;
  return <>{Math.max(0, Math.floor((now - start) / 1000))}s</>;
}

/** "Question about line 12", "3 questions about lines 12–18", with "(before)" and the stale mark. */
export function threadHeading(turns: ReviewQuestion[], stale: boolean): string {
  const first = turns[0] as ReviewQuestion;
  const n = turns.length;
  const where = lineText(first.start, first.end);
  const what = n === 1 ? "Question" : `${n} questions`;
  return `${what} about ${where}${first.side === "old" ? " (before)" : ""}${stale ? " · asked before the latest push" : ""}`;
}

function Turn({ q, ctx }: { q: ReviewQuestion; ctx: ThreadContext }) {
  return (
    <div className="rv-turn">
      <p className="rv-q">{q.question}</p>
      {q.status === "running" ? (
        <p className="rv-running" role="status">
          Reading the repo… <Elapsed since={q.startedAt} />
        </p>
      ) : q.status === "failed" ? (
        <p className="rv-fail" role="alert">
          {q.error ?? "The question failed."}
        </p>
      ) : (
        <div className="rv-answer">
          <div className="dv-prose rv-answer-body">
            <Suspense fallback={<p className="rv-running">Loading the answer.</p>}>
              <AnswerMarkdown text={q.answer ?? ""} />
            </Suspense>
          </div>
          {q.citations.length > 0 ? (
            <ul className="rv-cites" aria-label="Citations">
              {q.citations.map((c) => {
                const label = chipLabel(c.path, c.start, c.end);
                return (
                  <li key={`${c.path}:${c.start}-${c.end}`}>
                    {ctx.changed.has(c.path) ? (
                      <button
                        type="button"
                        className="rv-cite"
                        title={`${c.path} (open in this page)`}
                        onClick={() => ctx.openFile(c.path)}
                      >
                        {label}
                      </button>
                    ) : ctx.target.platform === "local" ? (
                      // A file the diff does not change has no page to open on a local review.
                      <span className="rv-cite" title={c.path}>
                        {label}
                      </span>
                    ) : (
                      <a
                        className="rv-cite"
                        title={`${c.path} (open on the platform)`}
                        href={blobUrl(ctx.target, q.headSha, c.path, c.start, c.end)}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {label}
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      )}
      {q.status !== "running" ? (
        <p className="rv-meta">
          {q.tool ? TOOL_LABEL[q.tool] : ""}
          {q.model ? ` · ${q.model}` : ""}
          {q.durationMs !== null ? ` · ${took(q.durationMs)}` : ""}
          {q.t3Url ? (
            <>
              {" · "}
              <a href={q.t3Url}>Open in T3</a>
            </>
          ) : null}
          {q.checkoutReset ? " · T3 changed files in the checkout; Axiom reset them" : ""}
        </p>
      ) : null}
    </div>
  );
}

/** One thread of questions under the last line it asks about: collapsible, with Follow up. */
export function Thread({ turns, ctx }: { turns: ReviewQuestion[]; ctx: ThreadContext }) {
  const [open, setOpen] = useState(true);
  const [following, setFollowing] = useState(false);
  const first = turns[0] as ReviewQuestion;
  const last = turns[turns.length - 1] as ReviewQuestion;
  const stale = first.headSha !== ctx.headSha;
  const running = turns.some((t) => t.status === "running");
  const heading = threadHeading(turns, stale);

  const options = ctx.state.options;
  // A follow-up starts from the thread's own choice.
  const initial = last.tool
    ? normalize(options, {
        tool: last.tool,
        model: last.model ?? undefined,
        effort: last.effort ?? undefined,
      })
    : rememberedChoice(options);

  const send = async (text: string, choice: AskChoice) => {
    await ctx.state.send({ ...choice, question: text, threadId: first.threadId });
    setFollowing(false);
  };

  return (
    <section className="rv-thread" aria-label={heading} data-stale={stale ? "" : undefined}>
      <button
        type="button"
        className="rv-thread-head"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="rv-thread-chev" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        {heading}
        {running ? <span className="rv-thread-run"> · working</span> : null}
      </button>
      {open ? (
        <div className="rv-thread-body">
          {turns.map((q) => (
            <Turn key={q.id} q={q} ctx={ctx} />
          ))}
          {!running && !following ? (
            <button type="button" className="btn sm" onClick={() => setFollowing(true)}>
              Follow up
            </button>
          ) : null}
          {!running && following ? (
            <AskBox
              label="Follow up"
              options={options}
              initial={initial}
              onSend={send}
              onCancel={() => setFollowing(false)}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
