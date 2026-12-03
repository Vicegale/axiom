import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { AskOptions } from "../plan/types";
import { effortsOf, modelsOf, remember, switchTool, TOOL_LABEL } from "./choice";
import type { AskChoice, AskTool } from "./types";

export const MAX_QUESTION = 2000;

interface Props {
  /** "Ask about lines 12–18", or "Follow up". */
  label: string;
  options: AskOptions;
  initial: AskChoice;
  /** Sends the question; a rejection's message shows in the box and the text stays. */
  onSend: (text: string, choice: AskChoice) => Promise<void>;
  onCancel: () => void;
}

/** The box under the selected lines and inside a thread (spec 10: three pickers next to Send). */
export function AskBox({ label, options, initial, onSend, onCancel }: Props) {
  const [text, setText] = useState("");
  const [choice, setChoice] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  useEffect(() => area.current?.focus(), []);

  const trimmed = text.trim();
  const send = async () => {
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSend(trimmed, choice);
      remember(choice);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  const models = modelsOf(options, choice.tool);
  const efforts = effortsOf(options, choice.tool);

  return (
    <form
      className="rv-askbox"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label className="rv-ask-label" htmlFor={fieldId}>
        {label}
      </label>
      <textarea
        id={fieldId}
        ref={area}
        className="rv-ask-text"
        rows={3}
        maxLength={MAX_QUESTION}
        value={text}
        placeholder="Ask about this code…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {error ? (
        <p className="rv-ask-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="rv-ask-foot">
        <span className="rv-ask-hint">Reads the whole repo at this commit · Enter to send</span>
        <span className="rv-ask-pickers">
          <select
            aria-label="Tool"
            value={choice.tool}
            onChange={(e) => setChoice(switchTool(options, choice, e.target.value as AskTool))}
          >
            {options.tools.map((t) => (
              <option key={t} value={t}>
                {TOOL_LABEL[t]}
              </option>
            ))}
          </select>
          <select
            aria-label="Model"
            value={choice.model}
            onChange={(e) => setChoice({ ...choice, model: e.target.value })}
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <select
            aria-label="Effort"
            value={choice.effort}
            onChange={(e) => setChoice({ ...choice, effort: e.target.value })}
          >
            {efforts.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </span>
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn sm primary" disabled={!trimmed || busy}>
          {busy ? "Sending…" : "Send"}
        </button>
      </div>
    </form>
  );
}
