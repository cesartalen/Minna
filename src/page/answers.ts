/** What the sheets say back when something is chosen: the marked things in them, in view or not. */

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Each marked thing once, although a form may show the same note in two places. */
export function lits(body: Element): HTMLElement[] {
  const seen = new Set<string>();
  return [...body.querySelectorAll<HTMLElement>("[data-lit]")].filter((e) => {
    const id = e.dataset.note!;
    return e.getClientRects().length > 0 && !seen.has(id) && !!seen.add(id);
  });
}
const scroller = (e: Element, body: Element) => {
  for (let s = e.parentElement; s && body.contains(s); s = s.parentElement) if (s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY)) return s;
  return null;
};
/** Above, in, or below what the sheet shows now. */
export function whereIs(e: Element, body: Element): -1 | 0 | 1 {
  const [r, b] = [e.getBoundingClientRect(), (scroller(e, body) ?? body).getBoundingClientRect()];
  return r.bottom <= b.top + 14 ? -1 : r.top >= b.bottom - 14 ? 1 : 0;
}
/** Scrolls in the sheet only, never the page. */
export function bring(e: Element, body: Element) {
  const s = scroller(e, body);
  s?.scrollTo({ top: s.scrollTop + e.getBoundingClientRect().top - s.getBoundingClientRect().top - Math.min(160, s.clientHeight / 3), behavior: calm() ? "auto" : "smooth" });
}

export interface Answer { count: number; more: string }
/** For the heading: how many there are, of which `belonging` may be more than what is drawn, and what is out of sight. */
export function answer(body: Element, belonging = 0): Answer {
  const all = lits(body);
  const count = Math.max(all.length, belonging);
  const out = all.map((e) => whereIs(e, body)).filter(Boolean);
  const hidden = count - all.length;
  const rest = out.length + hidden;
  if (!rest) return { count, more: "" };
  if (rest === count) return { count, more: "Show it" };
  return { count, more: `${rest} more${hidden ? "" : out.some((o) => o > 0) ? " below" : " above"}` };
}
