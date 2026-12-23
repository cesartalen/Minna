/** What the sheets say back when something is chosen: the marked things in them, in view or not. */

import { calm } from "./open.svelte.ts";

/**
 * Each marked thing once, although a form may show the same note in two places. With `own` only those: a story also leads
 * to notes that lie elsewhere, and how many of these are drawn depends on the size.
 */
export function lits(body: Element, own?: string[] | null): HTMLElement[] {
  const seen = new Set<string>();
  return [...body.querySelectorAll<HTMLElement>("[data-lit]")].filter((e) => {
    const id = e.dataset.note!;
    return (!own || own.includes(id)) && e.getClientRects().length > 0 && !seen.has(id) && !!seen.add(id);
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
const glide = (box: Element, top: number) => box.scrollTo({ top, behavior: calm.current ? "auto" : "smooth" });
export interface Went { box: Element; from: number; to: number }
/** It is still where it went by itself, give or take a line that a form evens out: nobody has scrolled since. */
const stayed = ({ box, to }: Went) => box.isConnected && Math.abs(box.scrollTop - to) < 30;
/** Scrolls in the sheet only, never the page. undefined: nothing in it scrolls. Gives the way back, also from an earlier one. */
export function bring(e: Element, body: Element, before?: Went): Went | undefined {
  const box = scroller(e, body);
  if (!box) return;
  const from = before && box === before.box && stayed(before) ? before.from : box.scrollTop;
  const top = box.scrollTop + e.getBoundingClientRect().top - box.getBoundingClientRect().top - Math.min(160, box.clientHeight / 3);
  const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, top));
  glide(box, to);
  return { box, from, to };
}
export function goBack(went: Went) {
  if (stayed(went)) glide(went.box, went.from);
  return undefined;
}

export interface Answer { count: number; more: string }
/** For the heading: how many there are, of which `own` may be more than what is drawn, and what is out of sight. */
export function answer(body: Element, own?: string[]): Answer {
  const all = lits(body, own);
  const count = Math.max(all.length, own?.length ?? 0);
  const out = all.map((e) => whereIs(e, body)).filter(Boolean);
  const hidden = count - all.length;
  const rest = out.length + hidden;
  if (!rest) return { count, more: "" };
  if (rest === count) return { count, more: "Show it" };
  return { count, more: `${rest} more${hidden ? "" : out.some((o) => o > 0) ? " below" : " above"}` };
}
