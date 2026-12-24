import { calm } from "./open.svelte.ts";
import type { Rect } from "./tree.ts";

/**
 * From one layout to another every sheet glides from where it lay, with a picture of what was in it until it is drawn anew.
 * A layout calls `arrive` with its leaves when it is made, while the one before it is still whole, and tells its box with `{@attach stands}`.
 */
let box: HTMLElement | undefined;
let top = 0;
export const was = new Map<string, { at: Rect; body: Node }>();

export function stands(el: HTMLElement) {
  box = el;
  top = 0;
  // An element that has been taken out of the page has forgotten how far it was scrolled.
  el.addEventListener("scroll", () => (top = el.scrollTop), { passive: true });
}
const moved = (el: HTMLElement) => new DOMMatrix(el.style.transform);
export function arrive(ids: string[]) {
  was.clear();
  for (const el of box?.querySelectorAll<HTMLElement>("[data-leaf]") ?? []) {
    const id = el.dataset.leaf!;
    const m = moved(el.parentElement!).multiply(moved(el));
    const at = { x: m.e, y: m.f - top, w: parseFloat(el.style.width) * m.a, h: parseFloat(el.style.height) * m.a };
    const seen = at.x < innerWidth && at.y < innerHeight && at.x + at.w > 0 && at.y + at.h > 0;
    if (seen && ids.includes(id)) was.set(id, { at, body: el.querySelector(".body")!.cloneNode(true) });
  }
  setTimeout(() => was.clear(), 500); // what is put there later has not come from anywhere
}
export function glide(el: HTMLElement, from: Rect, to: Rect) {
  if (calm.current) return;
  const { e, f } = moved(el.parentElement!);
  const size = Math.abs(from.w - to.w) + Math.abs(from.h - to.h) > 2 ? { width: `${from.w}px`, height: `${from.h}px` } : {};
  el.animate([{ translate: `${from.x - e - to.x}px ${from.y - f - to.y}px`, ...size }, {}], { duration: 320, easing: "cubic-bezier(.25, .8, .25, 1)" });
}
