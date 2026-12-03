/** Split or unified: the saved choice and the width rule (spec 10, Storage: `axiom-review-layout`). */
import { useCallback, useEffect, useRef, useState } from "react";
import { readStored, writeStored } from "../../lib/storage";
import { chooseMode, type DiffMode } from "../diff";

export const LAYOUT_KEY = "axiom-review-layout";

export function loadLayout(): DiffMode | undefined {
  const v = readStored(LAYOUT_KEY);
  return v === "split" || v === "unified" ? v : undefined;
}

/** The explicit choice, remembered per browser. Undefined until the reader picks one. */
export function useLayoutChoice(): [DiffMode | undefined, (m: DiffMode) => void] {
  const [saved, setSaved] = useState(loadLayout);
  const choose = useCallback((m: DiffMode) => {
    setSaved(m);
    writeStored(LAYOUT_KEY, m);
  }, []);
  return [saved, choose];
}

/**
 * The mode to draw for the element's width: the saved choice wins; otherwise split from 960 px
 * and unified under 900 px, the previous mode in between (`chooseMode`). Added and deleted files
 * are unified (`locked`). Follows resizes of the element.
 */
export function useDiffMode(
  el: HTMLElement | null,
  saved: DiffMode | undefined,
  status: string | undefined,
): { mode: DiffMode; locked: boolean; width: number } {
  const [width, setWidth] = useState(0);
  const previous = useRef<DiffMode | undefined>(undefined);
  useEffect(() => {
    if (!el) return;
    setWidth(Math.round(el.clientWidth));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const base = chooseMode({ paneWidth: width, previous: previous.current, saved });
  previous.current = base;
  const locked = status === "added" || status === "deleted";
  return { mode: locked ? "unified" : base, locked, width };
}
