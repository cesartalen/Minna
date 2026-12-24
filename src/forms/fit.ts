import type { Attachment } from "svelte/attachments";
import { app, zoom } from "../state.svelte.ts";

/** Everything here makes a text suit its sheet. A form never asks how large it is: the page tells it `w` and `h`. */

// ------------------------------------------------------------------ what is shown at which size

type Size = [w: number, h: number];
/** From here on there is room for everything, and the sheet scrolls. Below it a form is brief, and nothing scrolls. */
const FULL = { newspaper: [480, 458], phrasebook: [320, 438], year: [440, 388], list: [260, 358], index: [280, 318] } satisfies Record<string, Size>;
const LEAST = { newspaper: [300, 236], phrasebook: [300, 214], year: [280, 222], list: [236, 176], index: [236, 190] } satisfies Record<keyof typeof FULL, Size>;
export type Name = keyof typeof FULL;
const LEVELS = ["poster", "brief", "brief", "full", "full"] as const;

/** As the page wants it, smallest first. A phone is narrow but tall, which is room enough. */
export const sizes = (form: Name, poster = "", brief = "", full = ""): [string, number, number][] => {
  const [w, h] = FULL[form];
  const all: [string, number, number][] = [[poster, 0, 0], [brief, 140, 250], [brief, 225, 128], [full, Math.min(w, 320), 560], [full, w, h]];
  return all.map(([title, w, h]) => [title, w * zoom(), h * zoom()]);
};
export const level = (form: Name, w: number, h: number) => LEVELS[sizes(form).findLastIndex((s) => w >= s[1] && h >= s[2])] ?? "poster";
export const least = (form: Name): Size => {
  const more = zoom() * [0.94, 1, 1.12][app.look.dense]!;
  return [LEAST[form][0] * more, LEAST[form][1] * more];
};

// ------------------------------------------------------------------ when to fit

/** Nothing can be measured before the letters are here, and they are asked for at once. */
export const letters = Promise.all(["Mona", "Head", '"Text Serif"'].map((face) => document.fonts.load(`16px ${face}`)));
let here = false;
letters.finally(() => (here = true));

/** What a fitting depends on: the size, the look, and whatever else is in the sheet. */
export const now = (w: number, h: number, ...more: unknown[]) => [w, h, app.look, ...more];
/** How a text was fitted the last time, by all that it depends on, so that a page one comes back to is not measured anew. */
const fitted = new Map<string, { scale: number; bare: boolean }>();
const last = new WeakMap<Element, { at: number; deps: unknown[] }>();

/**
 * Fits at once, and again when the letters have arrived. While a border is pulled only the quick part is done, and all of it at rest.
 * A small step alone is already the first of a pull.
 */
export function settle(el: HTMLElement, deps: unknown[], fit: (quick: boolean) => void) {
  const was = last.get(el);
  const at = performance.now();
  last.set(el, { at, deps });
  const [dw, dh, ...changed] = deps.map((d, i) => (i < 2 ? Math.abs((d as number) - (was?.deps[i] as number)) : d !== was?.deps[i]));
  const pulled = !!was && (at - was.at < 120 || Math.max(dw as number, dh as number) < 60) && !changed.some(Boolean);
  let gone = false;
  function all() {
    if (gone) return;
    el.style.removeProperty("--wrap");
    fit(false);
  }
  // Breaking lines beautifully takes several times as long as breaking them.
  if (pulled) el.style.setProperty("--wrap", "wrap");
  else el.style.removeProperty("--wrap");
  fit(pulled);
  const timer = pulled ? setTimeout(all, 140) : undefined;
  if (!here) letters.finally(all);
  return () => {
    gone = true;
    clearTimeout(timer);
  };
}

export const find = (el: Element, what: string) => [...el.querySelectorAll<HTMLElement>(what)];
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export const overflows = (el: Element) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
/** How much larger it is on the screen than it knows itself: the size of text, times what a short text is enlarged by. */
export const enlarged = (el: HTMLElement) => el.getBoundingClientRect().height / el.offsetHeight || 1;

// ------------------------------------------------------------------ brief: whole things only

/**
 * Shows as many `data-opt` as fit whole, the first ones first, in the largest letters that lose none of them.
 * `data-more` appears where there is room left, `data-yield` gives way when it would be alone, `data-group` hides with its contents.
 * What follows with a `data-count` leads to the rest, and goes when that many are shown.
 * What comes before is made `data-bare` if that is enough to keep `data-yield`.
 * `none` runs when not even the first fits: then one line says it better.
 */
export const trim =
  (deps: unknown[], none: () => void, scales = [0.92, 1.06, 1.14, 1.24, 1.38, 1.52, 1.68], air = 40): Attachment<HTMLElement> =>
  (box) => {
    const all = find(box, "[data-opt]");
    const outer = all.filter((e) => e.querySelector("[data-opt]"));
    const inner = all.filter((e) => !outer.includes(e));
    const extra = find(box, "[data-more]");
    const groups = find(box, "[data-group]");
    const yields = box.querySelector<HTMLElement>("[data-yield]");
    const above = box.previousElementSibling as HTMLElement | null;
    const foot = box.nextElementSibling?.matches("[data-count]") ? (box.nextElementSibling as HTMLElement) : undefined;
    const seen = () => all.filter((e) => !e.hidden);

    function cut(scale: number, alone = false, some = all): number {
      box.style.setProperty("--g", `${scale}`);
      for (const e of [...some, ...groups]) e.hidden = false;
      for (const e of extra) e.hidden = true;
      if (yields && alone) yields.hidden = true;
      const wide = find(box, "h2, h3, p, b, strong, small, [data-yield] button").filter((e) => e.clientWidth && (e.scrollWidth > e.clientWidth || (scale > 1 && e.localName === "b" && e.scrollHeight > e.clientHeight + 2))); // nor is a title cut to make it larger
      if (wide.length) {
        if (scale > 1) return -1;
        if (yields && !alone) return cut(scale, true);
        for (const e of wide) e.style.overflowWrap = "anywhere";
      }
      const { bottom, right } = box.getBoundingClientRect();
      for (const list of [inner, outer, inner, outer])
        for (const e of list.filter((e) => !e.hidden && over(e.getBoundingClientRect(), bottom, right))) e.hidden = true;
      for (const e of groups) e.hidden = !e.querySelector(":scope > :not([hidden])");
      if (yields && !alone && seen().every((e) => e === yields) && bottom - yields.getBoundingClientRect().bottom > 40) {
        const without = cut(scale, true);
        if (without > 0) return without;
        yields.hidden = false;
        return 1;
      }
      return box.scrollHeight > box.clientHeight + 2 ? -1 : seen().length;
    }
    const over = (r: DOMRect, bottom: number, right: number) => r.bottom > bottom + 1 || r.left > right - 20 || r.right > right + 2;

    return settle(box, deps, (quick) => {
      // One more at a time while there gets more room, since all of them would take too long.
      if (quick) return void cut(Number(box.style.getPropertyValue("--g")) || 1, false, all.filter((e) => e.hidden && !e.parentElement!.closest("[data-opt][hidden]")).slice(0, 1));
      box.style.setProperty("--air", "0px");
      if (foot) foot.hidden = false;
      if (above) delete above.dataset.bare;
      for (const e of find(box, "[style*=overflow-wrap]")) e.style.overflowWrap = "";
      const key = [deps[0], deps[1], JSON.stringify(app.look), box.firstElementChild?.className, box.parentElement!.textContent].join("\n");
      const known = fitted.get(key);
      let scale = known?.scale;
      if (known?.bare && above) above.dataset.bare = "";
      if (scale) put(scale, cut(scale));
      else {
        scale = largest();
        if (above && yields?.hidden) {
          above.dataset.bare = "";
          scale = largest();
          if (yields.hidden) delete above.dataset.bare;
        }
        if (fitted.size > 300) fitted.clear();
        if (here) fitted.set(key, { scale, bare: above?.dataset.bare === "" });
      }
      if (all.length && !seen().length) return here ? none() : undefined;
      if (foot) foot.hidden = seen().length >= Number(foot.dataset.count);
      reveal(box, extra);
      share(box, seen(), air);
    });
    function largest() {
      let [best, most, tried] = [1, cut(1), 1];
      for (const scale of scales) {
        if (scale < 1 && most === all.length) continue;
        // Larger letters never show more: when smaller ones did, or a step was lost, the rest would be too.
        if (scale > 1 && best < Math.max(1, scale - 0.17)) break;
        const count = cut((tried = scale));
        if (count > most || (count === most && scale > 1)) [best, most] = [scale, count];
      }
      if (tried !== best) cut(best);
      return put(best, most);
    }
    function put(scale: number, count: number) {
      if (count < 1) for (const e of all) e.hidden = true;
      return scale;
    }
  };

/** Things say more, one by one, for as long as it fits. */
export function reveal(box: HTMLElement, extra: HTMLElement[]) {
  if (!overflows(box))
    for (const e of extra) {
      if (!e.parentElement!.offsetHeight) continue;
      e.hidden = false;
      if (overflows(box)) e.hidden = true;
    }
  // For the style. A rule with :has() and [hidden] is worked out again at every step of a fitting, which made a search five times slower.
  for (const e of extra) e.parentElement!.toggleAttribute("data-says", !e.hidden);
}

/** Rows share what is left below them. */
function share(box: HTMLElement, all: HTMLElement[], most: number) {
  const rows = all.filter((e) => e.matches("[data-row]"));
  if (!rows.length) return;
  const tops = new Set(rows.map((e) => Math.round(e.getBoundingClientRect().top))).size;
  const { bottom } = box.getBoundingClientRect();
  const left = (bottom - Math.max(...rows.map((e) => e.getBoundingClientRect().bottom))) / enlarged(box);
  box.style.setProperty("--air", `${clamp(left / 2 / tops - 0.5, 0, most)}px`);
  if (rows.some((e) => e.getBoundingClientRect().bottom > bottom + 1)) box.style.setProperty("--air", "0px");
}

/** The largest letters that fit. They get smaller before a long word is broken, but not so small that the sheet looks empty. */
export const grow =
  (deps: unknown[], most: number): Attachment<HTMLElement> =>
  (box) =>
    settle(box, deps, () => {
      const text = box.firstElementChild as HTMLElement;
      const fits = (size: number) => ((text.style.fontSize = `${size}px`), text.offsetHeight <= box.clientHeight && text.scrollWidth <= box.clientWidth);
      text.style.webkitLineClamp = "";
      let low = 12;
      for (const breaks of [["none", "normal"], ["manual", "normal"], ["manual", "anywhere"]] as const) {
        if (low >= 24) break;
        [text.style.hyphens, text.style.overflowWrap] = breaks;
        let high = most;
        low = 12;
        while (high - low > 1) {
          const middle = (low + high) / 2;
          if (fits(middle)) low = middle;
          else high = middle;
        }
      }
      // Even the smallest letters may be too many: then as many whole lines as there is room for.
      if (!fits(Math.floor(low * 0.98))) text.style.webkitLineClamp = `${Math.max(1, Math.floor(box.clientHeight / parseFloat(getComputedStyle(text).lineHeight)))}`;
    });

/** Letters as large as the style says, or smaller by `--k` until everything fits. */
export const shrink =
  (deps: unknown[]): Attachment<HTMLElement> =>
  (box) =>
    settle(box, deps, () => {
      const fits = (k: number) => (box.style.setProperty("--k", `${k}`), !overflows(box));
      for (let k = 1; !fits(k) && k > 0.3; k -= 0.06);
    });
