import { useCallback, useState } from "react";
import { readStored, writeStored } from "../../lib/storage";

/** The View setting, remembered per browser (spec 10, Storage: `axiom-review-view`). R2 reads and
 *  writes groupBy, typeOrder, hideViewed and diffView; R3 adds the diff pane's own keys (wrap,
 *  ignoreWhitespace, outlineNewFiles). Unknown keys already stored are kept on every write. */
export const VIEW_KEY = "axiom-review-view";

export type GroupBy = "type" | "folder" | "plan";
export type TypeOrder = "path" | "top" | "bottom";

export interface ViewSettings {
  /** The diff asked for: the effective one by default. */
  diffView: "real" | "effective";
  wrap: boolean;
  ignoreWhitespace: boolean;
  outlineNewFiles: boolean;
  groupBy: GroupBy;
  typeOrder: TypeOrder;
  hideViewed: boolean;
  /** Local reviews: the head is a snapshot of the worktree with its uncommitted changes. */
  uncommitted: boolean;
}

export const VIEW_DEFAULTS: ViewSettings = {
  diffView: "effective",
  wrap: false,
  ignoreWhitespace: false,
  outlineNewFiles: false,
  groupBy: "type",
  typeOrder: "path",
  hideViewed: false,
  uncommitted: false,
};

function readRaw(): Record<string, unknown> {
  const text = readStored(VIEW_KEY);
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

export function loadViewSettings(): ViewSettings {
  const r = readRaw();
  return {
    diffView: pick(r.diffView, ["real", "effective"], VIEW_DEFAULTS.diffView),
    wrap: bool(r.wrap, VIEW_DEFAULTS.wrap),
    ignoreWhitespace: bool(r.ignoreWhitespace, VIEW_DEFAULTS.ignoreWhitespace),
    outlineNewFiles: bool(r.outlineNewFiles, VIEW_DEFAULTS.outlineNewFiles),
    // "plan" is kept; the page shows By type until a reading plan exists.
    groupBy: pick(r.groupBy, ["type", "folder", "plan"], VIEW_DEFAULTS.groupBy),
    typeOrder: pick(r.typeOrder, ["path", "top", "bottom"], VIEW_DEFAULTS.typeOrder),
    hideViewed: bool(r.hideViewed, VIEW_DEFAULTS.hideViewed),
    uncommitted: bool(r.uncommitted, VIEW_DEFAULTS.uncommitted),
  };
}

/** True when a list setting differs from its default (the Arrange button's highlight). */
export function listArranged(s: ViewSettings): boolean {
  return (
    s.groupBy !== VIEW_DEFAULTS.groupBy ||
    s.typeOrder !== VIEW_DEFAULTS.typeOrder ||
    s.hideViewed !== VIEW_DEFAULTS.hideViewed
  );
}

export function useViewSettings(): [ViewSettings, (patch: Partial<ViewSettings>) => void] {
  const [settings, setSettings] = useState(loadViewSettings);
  const update = useCallback((patch: Partial<ViewSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    writeStored(VIEW_KEY, JSON.stringify({ ...readRaw(), ...patch }));
  }, []);
  return [settings, update];
}
