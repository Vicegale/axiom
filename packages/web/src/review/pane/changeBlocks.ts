/** `]`: where the next block of changes in the rendered diff is (spec 10, Keyboard). */

const isChange = (tr: Element) =>
  tr.classList.contains("rk-add") ||
  tr.classList.contains("rk-del") ||
  tr.querySelector("td.rk-add, td.rk-del") !== null;

/** Distance a block must be below the top of the pane to count as "next" (Baton: more than 100 px). */
export const NEXT_BLOCK_MIN = 100;

/**
 * The first changed row below the sticky header that starts a block (the row above it in its frame
 * is not a change) and sits more than 100 px under the pane's top. Read from the rendered rows, so
 * it follows split or unified, folds and gaps. Null when there is none.
 */
export function nextChangeBlock(pane: HTMLElement): HTMLElement | null {
  const top = pane.getBoundingClientRect().top;
  for (const tr of pane.querySelectorAll<HTMLElement>(".rv-frame tr.rv-r")) {
    if (!isChange(tr)) continue;
    const above = tr.previousElementSibling;
    if (above && isChange(above)) continue;
    if (tr.getBoundingClientRect().top - top > NEXT_BLOCK_MIN) return tr;
  }
  return null;
}

/** Scrolls the pane so the next change block sits just under the sticky header. */
export function scrollToNextChange(pane: HTMLElement): boolean {
  const row = nextChangeBlock(pane);
  if (!row) return false;
  const head = pane.querySelector<HTMLElement>(".rv-diff-head");
  const room = (head?.getBoundingClientRect().height ?? 0) + 16;
  pane.scrollBy({
    top: row.getBoundingClientRect().top - pane.getBoundingClientRect().top - room,
  });
  return true;
}
