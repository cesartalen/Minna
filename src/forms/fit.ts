import type { Attachment } from "svelte/attachments";
import { app, zoom } from "../state.svelte.ts";

/** Everything here makes a text suit its sheet. A form never asks how large it is: the page tells it `w` and `h`. */

// ------------------------------------------------------------------ what is shown at which size

type Size = [w: number, h: number];
/** From here on there is room for everything, and the sheet scrolls. Below it a form is brief, and nothing scrolls. */
const FULL = { newspaper: [480, 458], phrasebook: [320, 438], year: [440, 388], list: [260, 358], index: [280, 318] } satisfies Record<string, Size>;
const LEAST = { newspaper: [300, 236], phrasebook: [300, 214], year: [280, 222], list: [236, 176], index: [236, 190] } satisfies Record<keyof typeof FULL, Size>;
export type Name = keyof typeof FULL;
const LEVELS = ["poster", "brief", "full", "full"] as const;

/** As the page wants it, smallest first. A phone is narrow but tall, which is room enough. */
export const sizes = (form: Name, poster: string, brief: string, full: string): [string, number, number][] => {
  const [w, h] = FULL[form];
  const all: [string, number, number][] = [[poster, 0, 0], [brief, 225, 128], [full, Math.min(w, 320), 560], [full, w, h]];
  return all.map(([title, w, h]) => [title, w * zoom(), h * zoom()]);
};
export const level = (form: Name, w: number, h: number) => LEVELS[sizes(form, "", "", "").findLastIndex((s) => w >= s[1] && h >= s[2])] ?? "poster";
export const least = (form: Name): Size => {
  const more = zoom() * [0.94, 1, 1.12][app.arrangement.look.dense]!;
  return [LEAST[form][0] * more, LEAST[form][1] * more];
};

// ------------------------------------------------------------------ when to fit

/** What a fitting depends on: the size, the look, and whatever else is in the sheet. */
export const now = (w: number, h: number, ...more: unknown[]) => [w, h, app.arrangement.look, ...more];
const last = new WeakMap<Element, { at: number; deps: unknown[] }>();

/** Fits at once, and again when the letters have arrived. While a border is pulled only the quick part is done, and all of it at rest. */
function settle(el: HTMLElement, deps: unknown[], fit: (quick: boolean) => void) {
  const was = last.get(el);
  const at = performance.now();
  last.set(el, { at, deps });
  const pulled = !!was && at - was.at < 120 && deps.slice(2).every((d, i) => d === was.deps[i + 2]);
  let gone = false;
  const all = () => gone || fit(false);
  fit(pulled);
  const timer = pulled ? setTimeout(all, 140) : undefined;
  if (document.fonts.status === "loading") document.fonts.ready.then(all);
  return () => {
    gone = true;
    clearTimeout(timer);
  };
}

const find = (el: Element, what: string) => [...el.querySelectorAll<HTMLElement>(what)];
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const overflows = (el: Element) => el.scrollHeight > el.clientHeight + 1;

// ------------------------------------------------------------------ brief: whole things only

/**
 * Shows as many `data-opt` as fit whole, the first ones first, in the largest letters that lose none of them.
 * `data-more` appears where there is room left, `data-yield` gives way when it would be alone, `data-group` hides with its contents.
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
    const seen = () => all.filter((e) => !e.hidden);

    function cut(scale: number, alone = false): number {
      box.style.setProperty("--g", `${scale}`);
      for (const e of [...all, ...groups]) e.hidden = false;
      for (const e of extra) e.hidden = true;
      if (yields && alone) yields.hidden = true;
      if (find(box, "h2, h3, b, strong, [data-yield] button").some((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)) {
        if (scale > 1) return -1;
        if (yields && !alone) return cut(scale, true);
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
      if (quick) return void cut(Number(box.style.getPropertyValue("--g")) || 1);
      box.style.setProperty("--air", "0px");
      let [best, most, tried] = [1, cut(1), 1];
      for (const scale of scales) {
        if (scale > 1.06 && best < scale - 0.17) break;
        const count = cut((tried = scale));
        if (count > most || (count === most && scale > 1)) [best, most] = [scale, count];
      }
      // Other letters are on their way, and may be narrower.
      if (all.length && most < 1) return document.fonts.status === "loading" ? undefined : none();
      if (tried !== best) cut(best);
      reveal(box, extra);
      share(box, seen(), air);
    });
  };

/** Things say more, one by one, for as long as it fits. */
function reveal(box: HTMLElement, extra: HTMLElement[]) {
  if (overflows(box)) return;
  for (const e of extra) {
    if (!e.parentElement!.offsetHeight) continue;
    e.hidden = false;
    if (overflows(box)) e.hidden = true;
  }
}

/** Rows share what is left below them. */
function share(box: HTMLElement, all: HTMLElement[], most: number) {
  const rows = all.filter((e) => e.matches("[data-row]"));
  if (!rows.length) return;
  const tops = new Set(rows.map((e) => Math.round(e.getBoundingClientRect().top))).size;
  const { height, bottom } = box.getBoundingClientRect();
  const left = (bottom - Math.max(...rows.map((e) => e.getBoundingClientRect().bottom))) * (box.clientHeight / height);
  box.style.setProperty("--air", `${clamp(left / 2 / tops - 0.5, 0, most)}px`);
  if (rows.some((e) => e.getBoundingClientRect().bottom > bottom + 1)) box.style.setProperty("--air", "0px");
}

/** The largest letters that fit. */
export const grow =
  (deps: unknown[], most: number): Attachment<HTMLElement> =>
  (box) =>
    settle(box, deps, () => {
      const text = box.firstElementChild as HTMLElement;
      const fits = (size: number) => ((text.style.fontSize = `${size}px`), text.offsetHeight <= box.clientHeight && text.scrollWidth <= box.clientWidth);
      let [low, high] = [12, most];
      while (high - low > 1) {
        const middle = (low + high) / 2;
        if (fits(middle)) low = middle;
        else high = middle;
      }
      fits(Math.floor(low));
      // Even the smallest letters may be too many: then as many whole lines as there is room for.
      const line = parseFloat(getComputedStyle(text).lineHeight);
      text.style.webkitLineClamp = `${Math.max(1, Math.floor(box.clientHeight / line))}`;
    });

/** Letters as large as the style says, or smaller by `--k` until everything fits. */
export const shrink =
  (deps: unknown[]): Attachment<HTMLElement> =>
  (box) =>
    settle(box, deps, () => {
      const fits = (k: number) => (box.style.setProperty("--k", `${k}`), !overflows(box));
      for (let k = 1; !fits(k) && k > 0.3; k -= 0.06);
    });

// ------------------------------------------------------------------ full: what scrolls

/** When everything fits and there is still room, things say more, and a short text is set larger. */
export const fill =
  (deps: unknown[], scales: number[]): Attachment<HTMLElement> =>
  (text) => {
    const box = text.parentElement!;
    const extra = find(text, "[data-more]");
    return settle(text, deps, () => {
      text.style.zoom = "";
      for (const e of extra) e.hidden = true;
      if (!overflows(box)) {
        reveal(box, extra);
        for (const scale of scales) {
          text.style.zoom = `${scale}`;
          if (!overflows(box) && box.scrollWidth <= box.clientWidth) break;
          text.style.zoom = "";
        }
      }
      whole(box);
    });
  };

/** Never half a line at the foot of what scrolls: at rest, a last line that would be cut is left out. */
export function whole(box: HTMLElement) {
  box.style.clipPath = "";
  // A drawing in the way of the edge ends there instead.
  for (const e of find(box, "[data-stretch]")) {
    e.style.height = "";
    const [r, b] = [e.getBoundingClientRect(), box.getBoundingClientRect()];
    const scale = r.height / e.offsetHeight || 1;
    if (!box.scrollTop && r.top + 90 * scale < b.bottom && r.bottom > b.bottom) e.style.height = `${(b.bottom - r.top) / scale}px`;
  }
  if (box.scrollHeight - box.scrollTop - box.clientHeight < 3) return;
  const edge = box.getBoundingClientRect();
  const near = edge.bottom - 160;
  const lines: [top: number, bottom: number][] = [];
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const range = new Range();
  while (walk.nextNode()) {
    const { data, parentElement } = walk.currentNode as Text;
    if (!data.trim()) continue;
    const around = parentElement!.getBoundingClientRect();
    if (around.top > edge.bottom || around.bottom < near) continue;
    range.selectNodeContents(walk.currentNode);
    // Lines are taller than their letters.
    for (const r of range.getClientRects()) if (r.bottom > near && r.top < edge.bottom) lines.push([r.top + r.height * 0.16, r.bottom - r.height * 0.16]);
  }
  for (const e of find(box, "[data-whole]")) {
    const r = e.getBoundingClientRect();
    if (r.bottom > near && r.top < edge.bottom) lines.push([r.top, r.bottom]);
  }
  let y = edge.bottom;
  for (let i = 0; i < 5; i++) {
    const cut = lines.filter(([top, bottom]) => top < y - 1 && bottom > y + 1);
    if (!cut.length) break;
    y = Math.min(...cut.map(([top]) => top)) - 5;
  }
  const scale = edge.height / box.offsetHeight || 1;
  if (y < edge.bottom - 1 && edge.bottom - y < 150) box.style.clipPath = `inset(0 0 ${Math.ceil((edge.bottom - y) / scale)}px 0)`;
}

/** Scrolls until `to` is `room` below the top. What is drawn on the way may move it, so it looks again when it is there. */
export function jump(to: HTMLElement, room = 0) {
  const box = to.closest<HTMLElement>(".scroll")!;
  const away = () => {
    const [a, b] = [to.getBoundingClientRect(), box.getBoundingClientRect()];
    return (a.top - b.top) / (b.height / box.offsetHeight || 1) - room;
  };
  const near = Math.abs(away()) < 3 * box.clientHeight && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const again = () => Math.abs(away()) > 2 && box.scrollBy({ top: away(), behavior: "instant" });
  box.addEventListener("scrollend", () => (again(), setTimeout(again, 80)), { once: true });
  box.scrollBy({ top: away(), behavior: near ? "smooth" : "instant" });
}

// ------------------------------------------------------------------ keys

/** One tab stop for all buttons in a list, and arrows between them. */
export const rove: Attachment<HTMLElement> = (list) => {
  const all = () => find(list, "button:not(:disabled)");
  let stop: HTMLElement | undefined;
  function put(e: HTMLElement | undefined) {
    if (stop) stop.tabIndex = -1;
    stop = e;
    if (e) e.tabIndex = 0;
  }
  function tidy() {
    const buttons = all();
    for (const e of buttons) if (e !== stop && !e.tabIndex) e.tabIndex = -1;
    if (!stop?.isConnected || !stop.offsetParent) put(buttons.find((e) => e.offsetParent));
  }
  const onfocus = (e: FocusEvent) => {
    const button = (e.target as Element).closest<HTMLElement>("button");
    if (button && button !== stop) put(button);
  };
  function onkey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[e.key];
    if (!step) return;
    const buttons = all().filter((b) => b.offsetParent);
    const next = buttons[clamp(buttons.indexOf(document.activeElement as HTMLElement) + step, 0, buttons.length - 1)];
    e.preventDefault();
    next?.focus();
  }
  tidy();
  const observer = new MutationObserver(tidy);
  observer.observe(list, { childList: true, subtree: true, attributeFilter: ["hidden", "disabled"] });
  list.addEventListener("focusin", onfocus);
  list.addEventListener("keydown", onkey);
  return () => {
    observer.disconnect();
    list.removeEventListener("focusin", onfocus);
    list.removeEventListener("keydown", onkey);
  };
};
