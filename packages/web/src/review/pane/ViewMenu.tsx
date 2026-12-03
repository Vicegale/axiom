import { useId, useRef } from "react";
import type { DiffMode } from "../diff";
import type { ViewSettings } from "../lib/viewSettings";

/** How many of the checkbox options are on (the "N" of "View · N"). */
export function checkboxesOn(s: ViewSettings): number {
  return [s.wrap, s.ignoreWhitespace, s.outlineNewFiles].filter(Boolean).length;
}

/**
 * The header's View button and its menu (B8.2): Split or Unified, Real or Effective, Wrap lines,
 * Hide whitespace changes, Outline new files. The radios show what is drawn now; picking Split
 * or Unified saves an explicit choice that wins over the width rule. A local review also has
 * Include uncommitted changes under Diff, off and hinted when its branch is checked out nowhere.
 */
export function ViewMenu({
  settings,
  onChange,
  mode,
  modeLocked,
  onMode,
  local,
}: {
  settings: ViewSettings;
  onChange: (patch: Partial<ViewSettings>) => void;
  /** What the diff pane draws now. */
  mode: DiffMode;
  /** The selected file is added or deleted: always unified. */
  modeLocked: boolean;
  onMode: (mode: DiffMode) => void;
  /** Local reviews only: whether the branch is checked out in a worktree (`pr.uncommitted.available`). */
  local?: { available: boolean };
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const withUncommitted = local?.available === true && settings.uncommitted;
  const on = checkboxesOn(settings) + (withUncommitted ? 1 : 0);

  function onToggle(e: { nativeEvent: Event }) {
    const el = menu.current;
    const anchor = button.current;
    if ((e.nativeEvent as Event & { newState?: string }).newState === "open" && el && anchor) {
      const r = anchor.getBoundingClientRect();
      const width = Math.min(288, window.innerWidth - 16);
      el.style.width = `${width}px`;
      el.style.left = `${Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8))}px`;
      el.style.top = `${r.bottom + 4}px`;
    }
  }

  return (
    <>
      <button
        type="button"
        ref={button}
        className="btn ghost rv-view"
        popoverTarget={id}
        title="How the diff is drawn"
      >
        {on > 0 ? `View · ${on}` : "View"}
      </button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        className="rv-pop"
        role="dialog"
        aria-label="View"
        onToggle={onToggle}
      >
        <fieldset>
          <legend>Layout</legend>
          {(["split", "unified"] as const).map((m) => (
            <label key={m} className={modeLocked ? "off" : undefined}>
              <input
                type="radio"
                name={`${id}-mode`}
                checked={mode === m}
                disabled={modeLocked}
                onChange={() => onMode(m)}
              />
              <span>
                {m === "split" ? "Split" : "Unified"}
                {modeLocked && m === "unified" ? (
                  <span className="meta"> (added and deleted files are always unified)</span>
                ) : null}
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Diff</legend>
          <label>
            <input
              type="radio"
              name={`${id}-view`}
              checked={settings.diffView === "effective"}
              onChange={() => onChange({ diffView: "effective" })}
            />
            <span>
              Effective
              <span className="meta"> (what merging would change)</span>
            </span>
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-view`}
              checked={settings.diffView === "real"}
              onChange={() => onChange({ diffView: "real" })}
            />
            <span>
              Real
              <span className="meta"> (everything since the merge base)</span>
            </span>
          </label>
          {local ? (
            <label className={local.available ? undefined : "off"}>
              <input
                type="checkbox"
                checked={withUncommitted}
                disabled={!local.available}
                onChange={(e) => onChange({ uncommitted: e.target.checked })}
              />
              <span>
                Include uncommitted changes
                {local.available ? null : (
                  <span className="meta"> (Not checked out in any worktree)</span>
                )}
              </span>
            </label>
          ) : null}
        </fieldset>
        <label className={mode === "split" ? "off" : undefined}>
          <input
            type="checkbox"
            checked={settings.wrap}
            disabled={mode === "split"}
            onChange={(e) => onChange({ wrap: e.target.checked })}
          />
          <span>
            Wrap lines
            {mode === "split" ? <span className="meta"> (split always wraps)</span> : null}
          </span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.ignoreWhitespace}
            onChange={(e) => onChange({ ignoreWhitespace: e.target.checked })}
          />
          <span>Hide whitespace changes</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.outlineNewFiles}
            onChange={(e) => onChange({ outlineNewFiles: e.target.checked })}
          />
          <span>Outline new files</span>
        </label>
      </div>
    </>
  );
}
