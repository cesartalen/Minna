import { flushSync, mount, unmount } from "svelte";
import { notes } from "../notes.svelte.ts";
import { app, leaf, offers, openPage, uid } from "../state.svelte.ts";
import type { Minna, Node } from "../types.ts";
import Card from "./Card.svelte";
import { already, opened, sheetOf } from "./open.svelte.ts";
import { nameOf, pageName } from "./sheets.ts";
import { copy, find, leaves, shown, without, type Rect } from "./tree.ts";

/**
 * Anything with `data-drag` can be pulled onto a page, also inside a plugin's form:
 *   part:italian   note:<id>   find:<words>   page:<id>   form:night   and a sheet of any kind as JSON: {"form":"scrap","note":"…"}
 * What has `data-note` and no `data-drag` is that note. A click still works: the drag begins after 6 pixels, on a touch screen
 * after a moment's rest (at once where CSS says `touch-action: none`). To take a pull for yourself, call `preventDefault` on
 * its `pointerdown`, as the wall does for headings.
 *
 * While something is held only a light card and a preview move. What can be dropped on says so with `target`:
 *   <div {@attach target(over)}>   `over` gives what letting go here would do, or null
 */
export interface Held {
  what: string;
  name: string;
  /** What it would put on a page, with ids of its own if it is not there yet. null for an empty page. */
  root: Node | null;
  /** The leaf on the open page it comes from, or where the same thing already is. */
  from: string | null;
  /** Set when only this sheet, one of several in `from`, is held. */
  sheet: string | null;
}
export interface Drop {
  /** Words after the name on the card: "to the left of The house". */
  says: string;
  /** Where the preview lies, in the window. */
  at?: Rect;
  /** The page as it would be, for the small map, and what is new in it. */
  root?: Node | null;
  fresh?: string[];
  /** The preview lies on a strong panel. */
  light?: boolean;
  /** Runs once, on release. */
  drop?(): void;
}
/** Asked every frame, also while the pointer rests. Give the same object as long as nothing changes. */
export type Over = (x: number, y: number, held: Held) => Drop | null;

class Drag {
  /** What is held now. */
  held = $state.raw<Held | null>(null);
}
export const drag = new Drag();

/** The browser has a drag of its own for chosen text, pictures and links, which would take the pointer. In a field it moves words. */
const stay = (e: DragEvent) => {
  const on = e.target instanceof Element ? e.target : (e.target as Text).parentElement;
  if (!on?.closest("input, textarea, [contenteditable]")) e.preventDefault();
};
const targets = new Map<HTMLElement, Over>();
export const target = (over: Over) => (el: HTMLElement) => {
  if (!targets.size) {
    document.addEventListener("pointerdown", down);
    document.addEventListener("dragstart", stay);
  }
  targets.set(el, over);
  return () => {
    targets.delete(el);
    if (targets.size) return;
    document.removeEventListener("pointerdown", down);
    document.removeEventListener("dragstart", stay);
  };
};

/** For a plugin, which says what letting go would do in words and with the element it is about. */
export const into = (el: HTMLElement, over: Parameters<Minna["drop"]>[1], fail: (e: unknown) => void) => {
  let was = "";
  let now: Drop | null = null;
  return target((x, y, { what }) => {
    try {
      // The first is what covers the window meanwhile.
      const would = el.contains(document.elementsFromPoint(x, y)[1] ?? null) && over(what, x, y);
      if (!would) return (now = null);
      const { x: left, y: top, width: w, height: h } = (would.at ?? el).getBoundingClientRect();
      const is = [would.says, left, top, w, h].join();
      if (!now || is !== was) now = { says: `${would.says}`, at: { x: left, y: top, w, h } };
      was = is;
      now.drop = () => would.drop();
      return now;
    } catch (e) {
      over = () => null;
      fail(e);
      return null;
    }
  })(el);
};

/** Follows a pull that has begun, at most once a frame. Escape, a lost pointer and what it returns end it with `ok` false. */
export function pull(start: PointerEvent, move: (e: PointerEvent) => void, end: (ok: boolean) => void) {
  const over = new AbortController();
  const { signal } = over;
  let last: PointerEvent | undefined;
  let frame = 0;
  const run = () => {
    frame = 0;
    if (last) move(last);
  };
  const stop = (ok: boolean) => {
    if (signal.aborted) return;
    over.abort();
    if (frame) cancelAnimationFrame(frame);
    if (frame && ok) run();
    end(ok);
  };
  const mine = (then: (e: PointerEvent) => void) => (e: PointerEvent) => void (e.pointerId === start.pointerId && then(e));
  addEventListener("pointermove", mine((e) => { last = e; frame ||= requestAnimationFrame(run); }), { signal });
  addEventListener("pointerup", mine(() => stop(true)), { signal });
  addEventListener("pointercancel", mine(() => stop(false)), { signal });
  addEventListener("blur", () => stop(false), { signal });
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    stop(false);
  }, { signal, capture: true });
  return () => stop(false);
}

const REST = 350;

function down(e: PointerEvent) {
  const on = e.target as Element;
  if (e.button || !e.isPrimary || e.defaultPrevented || drag.held || on.closest("input, textarea, select, [contenteditable]")) return;
  const el = on.closest<HTMLElement>("[data-drag], [data-note]");
  // The buttons in a heading are for pressing.
  if (!el || (el.dataset.drag?.startsWith("leaf:") && on.closest("button"))) return;
  const what = el.dataset.drag ?? `note:${el.dataset.note}`;
  const waits = e.pointerType === "touch" && getComputedStyle(el).touchAction !== "none";
  let begun: ReturnType<typeof begin>;
  let failed = false;
  const touched = (e: TouchEvent) => { if (begun) e.preventDefault(); }; // or the browser would scroll and take the pointer
  const start = (e: PointerEvent) => {
    begun = begin(what, cancel);
    failed = !begun;
    begun?.move(e);
  };
  const timer = waits ? setTimeout(() => start(e), REST) : undefined;
  if (waits) document.addEventListener("touchmove", touched, { passive: false });
  const cancel = pull(
    e,
    (now) => {
      if (begun) return begun.move(now);
      if (failed || Math.hypot(now.clientX - e.clientX, now.clientY - e.clientY) < 6) return;
      if (waits) clearTimeout(timer);
      else start(now);
    },
    (ok) => {
      clearTimeout(timer);
      document.removeEventListener("touchmove", touched);
      begun?.end(ok);
    },
  );
}

function hold(what: string): Held | null {
  const [, kind, ref = ""] = /^(\w+):(.*)$/s.exec(what) ?? [];
  const { root } = openPage();
  if (kind === "leaf" || kind === "sheet") {
    const l = [...leaves(root), opened().beside].find((l) => l && (kind === "leaf" ? l.id === ref : l.tabs.some((s) => s.id === ref)));
    if (!l) return null;
    const sheet = kind === "sheet" && l.tabs.length > 1 ? l.tabs.find((s) => s.id === ref)! : null;
    return { what, name: nameOf(sheet ?? shown(l)), root: sheet ? leaf(sheet) : l, from: find(root, l.id) ? l.id : null, sheet: sheet?.id ?? null };
  }
  if (kind === "page") {
    const other = app.arrangement.pages.find((p) => p.id === ref);
    if (!other) return null;
    // What the open page has already is left out.
    const fresh = leaves(other.root).filter((l) => l.tabs.every(already)).reduce((n, l) => without(n, l.id), other.root);
    return { what, name: pageName(other), root: fresh && copy(fresh, uid), from: null, sheet: null };
  }
  const sheet = sheetOf(what);
  if (!sheet) return null;
  const had = already(sheet);
  if (!had) return { what, name: nameOf(sheet), root: leaf(sheet), from: null, sheet: null };
  const alone = had.leaf.tabs.length === 1;
  return { what, name: nameOf(sheet), root: alone ? had.leaf : leaf(had.sheet), from: had.leaf.id, sheet: alone ? null : had.sheet.id };
}

/** The open page itself, which is another object as soon as anything on it has changed. */
const here = () => app.arrangement.pages.find((p) => p.id === app.page) ?? offers.get(app.page)?.page ?? app.page;

function begin(what: string, cancel: () => void) {
  const held = hold(what);
  if (!held) return;
  const page = here();
  const sheets = leaves(held.root).flatMap((l) => l.tabs);
  /** A note or a part can be taken away by somebody else. */
  const gone = () => sheets.filter((s) => (s.note && s.form !== "file" && !notes.get(s.note)) || (s.part && !notes.part(s.part))).length;
  const were = gone();
  // Everything can be dropped on, so nothing is folded away meanwhile.
  const { pick } = app;
  const whole = pick?.only ? (app.pick = { ...pick, only: false }) : null;
  drag.held = held;
  getSelection()?.removeAllRanges();
  const card = mount(Card, { target: document.body, props: { name: held.name } });
  flushSync();
  let [x, y] = [0, 0];
  let now: Drop | null = null;
  const look = () => {
    if (here() !== page || gone() > were) return cancel(); // what is held belongs to the page as it was
    let drop: Drop | null = null;
    let on: HTMLElement | undefined;
    for (const [el, over] of targets) {
      const r = el.getBoundingClientRect();
      if (x < r.left || x >= r.right || y < r.top || y >= r.bottom || (on && el.contains(on))) continue; // the innermost is asked
      const would = over(x, y, held);
      if (would) [drop, on] = [would, el];
    }
    if (drop !== now) card.show((now = drop));
  };
  // It goes on while the pointer rests, so that a long page can roll by.
  let frame = requestAnimationFrame(function next() {
    look();
    frame = requestAnimationFrame(next);
  });
  return {
    move(e: PointerEvent) {
      [x, y] = [e.clientX, e.clientY];
      card.move(x, y);
    },
    end(ok: boolean) {
      cancelAnimationFrame(frame);
      ok &&= here() === page && gone() === were;
      if (ok) look();
      drag.held = null;
      if (whole && app.pick === whole && !(ok && now?.drop)) app.pick = pick;
      void unmount(card);
      // The press that began the drag must not also open what it began on. The next press may.
      const swallow = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
      addEventListener("click", swallow, { capture: true, once: true });
      const free = () => removeEventListener("click", swallow, true);
      addEventListener("pointerdown", free, { capture: true, once: true });
      setTimeout(free, 60);
      if (ok) now?.drop?.();
    },
  };
}
