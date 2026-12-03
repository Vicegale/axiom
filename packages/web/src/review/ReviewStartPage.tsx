import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "wouter";
import { SkipLink } from "../components";
import { hrefs } from "../layouts/shared/routes";
import { useShell } from "../layouts/shared/useShell";
import { parseReviewTarget } from "./lib/review-id";
import { ReviewBar } from "./ReviewBar";
import "../styles/review.css";

/** `/review`: one field. A good PR or MR link (or a raw id) opens its review; nothing else is here. */
export function ReviewStartPage() {
  useShell();
  const [, navigate] = useLocation();
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const field = useId();
  const hint = useId();

  return (
    <div className="rv-app rv-start">
      <SkipLink />
      <ReviewBar />
      <main className="rv-start-main" id="main" tabIndex={-1} aria-label="Open a review">
        <form
          className="rv-paste"
          onSubmit={(e) => {
            e.preventDefault();
            const target = parseReviewTarget(text);
            if (!target || target.platform === "local") {
              setBad(true);
              return;
            }
            navigate(hrefs.reviewOf(target.id));
          }}
        >
          <label htmlFor={field}>Paste a GitHub PR or GitLab MR link</label>
          <div className="rv-paste-row">
            <input
              id={field}
              type="text"
              value={text}
              ref={input}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/owner/repo/pull/12"
              aria-invalid={bad}
              aria-describedby={bad ? hint : undefined}
              onChange={(e) => {
                setText(e.target.value);
                setBad(false);
              }}
            />
            <button type="submit" className="btn primary">
              Open
            </button>
          </div>
          <p id={hint} className="rv-paste-error" role="alert">
            {bad ? "Not a PR or MR link." : ""}
          </p>
        </form>
      </main>
    </div>
  );
}
