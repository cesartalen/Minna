import type { Attachment } from "svelte/attachments";
import { calm } from "../page/open.svelte.ts";
import { enlarged, find, overflows, reveal, settle } from "./fit.ts";

/** What scrolls: it is filled when there is little of it, rests at whole lines, and can be told where to go. */

/** When everything fits and there is still room, things say more, and a short text is set larger. */
export const fill =
  (deps: unknown[], scales: number[]): Attachment<HTMLElement> =>
  (text) => {
    const box = text.parentElement!;
    const extra = find(text, "[data-more]");
    return settle(text, deps, (quick) => {
      if (quick) return unclip(box);
      const enlarge = (by: number) => text.style.setProperty("--fill", `${by}`);
      enlarge(1);
      for (const e of extra) e.hidden = true;
      reveal(box, extra);
      if (!overflows(box))
        for (const scale of scales.filter((s) => box.clientWidth / s >= 380)) {
          enlarge(scale);
          if (!overflows(box)) break;
          enlarge(1);
        }
      whole(box);
    });
  };

/** So little of a picture says nothing, and is not shown alone at an edge. */
const SLIVER = 60;
const sliver = (e: HTMLElement, seen: number) => seen > 0 && seen < SLIVER * enlarged(e);
/**
 * Never half a line where it scrolls: at rest, a line that would be cut at the foot is left out. See `evenTop` for the other end.
 * Text side by side does not share its lines, so each `data-column` ends where it suits it.
 */
export function whole(box: HTMLElement) {
  unclip(box);
  const edge = box.getBoundingClientRect();
  // A picture in the way of the edge ends there instead.
  for (const e of find(box, "[data-stretch]")) {
    e.style.height = "";
    const r = e.getBoundingClientRect();
    const scale = enlarged(e);
    if (!box.scrollTop && r.top + SLIVER * scale <= edge.bottom && r.bottom > edge.bottom) e.style.height = `${(edge.bottom - r.top) / scale}px`;
  }
  if (box.scrollHeight - box.scrollTop - box.clientHeight < 3) {
    const { out } = top(box);
    if (out) box.style.clipPath = `inset(${out}px 0 0)`;
    return;
  }
  const columns = find(box, "[data-column]").filter((e) => e.getBoundingClientRect().bottom > edge.bottom);
  for (const area of [...columns, box]) {
    const y = lastLine(area, edge.bottom, area === box ? columns : []);
    if (y < edge.bottom) area.style.clipPath = `inset(0 0 ${Math.ceil((area.getBoundingClientRect().bottom - y) / enlarged(area))}px 0)`;
  }
}
/** Something moves: all of it shows until it rests. */
export function unclip(box: HTMLElement) {
  for (const e of [box, ...find(box, "[data-column]")]) if (e.style.clipPath) e.style.clipPath = "";
}
/** How far it is to the nearest place where no line is cut at the top, or by what stays there. `out`: how much is left out at the top
 *  instead, when the end has come and only a tall title above would do: that would push out what one came to the end for. */
function top(box: HTMLElement) {
  const over = find(box, "[data-over]");
  const edge = over[0]?.getBoundingClientRect().bottom ?? box.getBoundingClientRect().top;
  const lines = linesIn(box, edge - 300, edge + 300, over);
  for (const e of find(box, "[data-stretch]")) if (sliver(e, e.getBoundingClientRect().bottom - edge)) lines.push([e.getBoundingClientRect().top, e.getBoundingClientRect().bottom]);
  const whole = (y: number) => !lines.some(([top, bottom]) => top < y - 1 && bottom > y + 1);
  if (!box.scrollTop || whole(edge)) return { by: 0, out: 0 };
  const scale = enlarged(box);
  const left = box.scrollHeight - box.clientHeight - box.scrollTop;
  const all = lines.flatMap(([top, bottom]) => [top - 4, bottom + 2]).filter(whole).map((y) => (y - edge) / scale).sort((a, b) => Math.abs(a) - Math.abs(b));
  const by = all.find((y) => y <= left) ?? 0;
  const out = all.find((y) => y > left);
  return out && !over[0] && by < -40 ? { by: left, out: out - left } : { by, out: 0 };
}
/** Goes there. Not while anything is fitted, since it would lead away from what one reads. */
export function evenTop(box: HTMLElement) {
  const { by } = top(box);
  if (Math.abs(by) >= 1) box.scrollBy({ top: by, behavior: calm.current ? "instant" : "smooth" });
}
/** Where to end so that no line is cut. */
function lastLine(area: HTMLElement, edge: number, not: HTMLElement[]) {
  const near = edge - 400;
  const lines = linesIn(area, near, edge, not);
  // A heading does not stand alone at the foot: it goes with the first line under it.
  for (const e of outside(area, "[data-heads]", not)) lines.push([e.getBoundingClientRect().top, e.getBoundingClientRect().bottom + 40]);
  for (const e of find(area, "[data-stretch]")) if (sliver(e, edge - e.getBoundingClientRect().top)) lines.push([e.getBoundingClientRect().top, e.getBoundingClientRect().bottom]);
  let y = edge;
  while (y > near) {
    const cut = lines.filter(([top, bottom]) => top < y && bottom > (y < edge ? y + 1 : y - 6)); // nor one that touches the edge
    if (!cut.length) return y;
    y = Math.min(...cut.map(([top]) => top)) - 3;
  }
  return edge; // letters larger than this
}
const outside = (area: HTMLElement, what: string, not: HTMLElement[]) => find(area, what).filter((e) => !not.some((n) => n.contains(e)));
/** The lines of text that are seen between two heights, but not those inside `not`. */
function linesIn(area: HTMLElement, from: number, till: number, not: HTMLElement[] = []) {
  const lines: [top: number, bottom: number][] = [];
  const add = (r: DOMRect, slack: number) => r.bottom > from && r.top < till && lines.push([r.top + slack * 2, r.bottom - slack]);
  const walk = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
  const range = new Range();
  while (walk.nextNode()) {
    const text = walk.currentNode as Text;
    const around = text.parentElement!.getBoundingClientRect();
    if (!text.data.trim() || around.top > till || around.bottom < from || not.some((e) => e.contains(text))) continue;
    range.selectNodeContents(text);
    for (const r of range.getClientRects()) add(r, r.height * 0.08); // lines are taller than their letters
  }
  for (const e of outside(area, "[data-whole]", not)) add(e.getBoundingClientRect(), 0);
  return lines;
}

/** How far below the top of what scrolls something lies. */
export const below = (box: HTMLElement, e: Element) => (e.getBoundingClientRect().top - box.getBoundingClientRect().top) / enlarged(box);
/** Scrolls until `to` is `room` below the top. What is drawn on the way may move it, so it looks again when it is there. */
export function jump(to: HTMLElement, room = 0) {
  const box = to.closest<HTMLElement>(".scroll")!;
  const away = () => below(box, to) - room;
  const near = Math.abs(away()) < 3 * box.clientHeight && !calm.current;
  const again = () => Math.abs(away()) > 2 && box.scrollBy({ top: away(), behavior: "instant" });
  box.addEventListener("scrollend", () => (again(), setTimeout(again, 80)), { once: true });
  box.scrollBy({ top: away(), behavior: near ? "smooth" : "instant" });
}
