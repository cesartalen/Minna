import { allPages, app, moving, remember } from "../state.svelte.ts";
import type { Json } from "../types.ts";
import { calm } from "../page/open.svelte.ts";
import * as wall from "./wall.ts";
import type { Rect } from "../page/tree.ts";
import type { View } from "./wall.ts";

export const STEPS = [0.05, 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];
const KEY = "wall";

const same = (a: View, b: View) => a.x === b.x && a.y === b.y && a.zoom === b.zoom;

/** What the window shows of a wall: rolling, zooming, gliding, and where one was last. Lengths of the window are in pixels, all others in the wall's own measure. */
export class Looking {
  now = $state.raw<View>({ x: 0, y: 0, zoom: 1 });
  /** How close the sheets are set. While zooming they are only pictures of that, and are set again at rest. */
  drawn = $state.raw(1);
  glides = $state.raw(false);
  /** Nobody has looked at it before. */
  first: boolean;
  box!: HTMLElement;
  /** The sheet that a press last came closer to. For a moment the wheel over it is meant for it, also if it cannot take it yet, as a web page that is on its way. */
  went = { id: "", when: -Infinity };
  #timer: ReturnType<typeof setTimeout> | undefined;
  #page: string;
  #room: () => [number, number];
  #all: () => Rect | null;

  /** `room` is the part of the window that nothing lies over, `all` everything on the wall. */
  constructor(page: string, room: () => [number, number], all: () => Rect | null) {
    [this.#page, this.#room, this.#all] = [page, room, all];
    const kept = this.#kept()[page];
    this.first = !kept;
    this.now = kept ?? this.now;
    this.drawn = this.now.zoom;
  }
  #kept = () => (app.remembered[KEY] ?? {}) as unknown as Record<string, View>;

  /** Sets the sheets again at the new distance, and remembers where one looks. Pages that are gone are forgotten. */
  rest = () => {
    clearTimeout(this.#timer);
    moving.delete(this.rest);
    this.glides = false;
    this.drawn = this.now.zoom;
    const kept = this.#kept();
    if (kept[this.#page] === this.now) return;
    const pages = Object.fromEntries(allPages(app.arrangement).flatMap((p) => (kept[p.id] ? [[p.id, kept[p.id]]] : [])));
    remember(KEY, { ...pages, [this.#page]: this.now } as unknown as Json);
  };
  soon(ms: number) {
    clearTimeout(this.#timer);
    moving.add(this.rest);
    this.#timer = setTimeout(this.rest, ms);
  }
  /** At once, and it comes to rest when no more follows. */
  set(to: View, ms = 140) {
    this.glides = false;
    this.now = to;
    this.soon(ms);
  }
  go(to: View) {
    if (same(to, this.now)) return;
    this.glides = !calm.current;
    this.now = to;
    this.soon(this.glides ? 300 : 0);
  }
  /** Brings a rectangle into sight, no closer than one is. */
  show = (r: Rect) => this.go(wall.shows(this.now, r, this.#room()));
  /** The same, and all of it: from further away if it is larger than the window. */
  showAll(r: Rect) {
    const [w, h] = this.#room();
    const zoom = Math.min(this.now.zoom, wall.seeAll(r, [w, h]).zoom);
    this.go(wall.shows(wall.zoomed(this.now, zoom, [w / 2, h / 2]), r, [w, h]));
  }
  /** The point `at` in the window stays where it is, except that a wall with room to spare lies in the middle. */
  zoomTo(zoom: number, at: [number, number] = [this.#room()[0] / 2, this.#room()[1] / 2]) {
    this.go(wall.centred(wall.zoomed(this.now, zoom, at), this.#all(), this.#room()));
  }
  /** Full size, with `r` in sight. The point `at` in the window stays where it is, if it can. */
  near(r: Rect, at: [number, number], id: string, when: number) {
    this.went = { id, when };
    this.go(wall.shows(wall.centred(wall.zoomed(this.now, 1, at), this.#all(), this.#room()), r, this.#room()));
  }
  closer = (way: 1 | -1) => {
    const { zoom } = this.now;
    this.zoomTo((way > 0 ? STEPS.find((s) => s > zoom + 0.01) : STEPS.findLast((s) => s < zoom - 0.01)) ?? zoom);
  };
  /** Where one was before everything was in sight. */
  #near = $state.raw<View | undefined>();
  get back() {
    const all = this.#near && this.#all();
    return all && same(this.now, wall.seeAll(all, this.#room())) ? this.#near : undefined;
  }
  /** And back again. */
  seeAll = () => {
    const { back } = this;
    const all = this.#all();
    if (back) return this.go(back);
    if (!all) return;
    const to = wall.seeAll(all, this.#room());
    if (!same(this.now, to)) this.#near = this.now;
    this.go(to);
  };
  /** By so many pixels. */
  roll = (dx: number, dy: number, from = this.now) => wall.held({ ...from, x: from.x + dx / from.zoom, y: from.y + dy / from.zoom }, this.#all(), this.#room());

  /** What is seen of the wall. */
  get window(): Rect {
    const [w, h] = this.#room();
    return { x: this.now.x, y: this.now.y, w: w / this.now.zoom, h: h / this.now.zoom };
  }
  /** From the window's upper left corner. */
  inside(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.box.getBoundingClientRect();
    return [e.clientX - r.x, e.clientY - r.y];
  }
  /** The point on the wall under the pointer. */
  point(e: { clientX: number; clientY: number }) {
    const [x, y] = this.inside(e);
    return { x: this.now.x + x / this.now.zoom, y: this.now.y + y / this.now.zoom };
  }

  /** Something in a sheet that rolls takes the wheel, also when it is at its end, or the wall would run off after it. */
  #rolls(e: WheelEvent) {
    for (let el = e.target as Element | null; el && el !== this.box; el = el.parentElement) {
      const [x, y] = [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight];
      if (x < 1 && y < 1) continue;
      const { overflowX, overflowY } = getComputedStyle(el);
      if ((e.deltaY && y >= 1 && /auto|scroll/.test(overflowY)) || (e.deltaX && x >= 1 && /auto|scroll/.test(overflowX))) return true;
    }
    return false;
  }
  #zoomed(from: View, zoom: number, at: [number, number]) {
    const to = wall.zoomed(from, zoom, at);
    return (to.zoom < this.now.zoom ? wall.centred : wall.held)(to, this.#all(), this.#room());
  }
  wheel = (el: HTMLElement) => {
    this.box = el;
    const onwheel = (e: WheelEvent) => {
      if (!e.ctrlKey && this.#rolls(e)) return;
      e.preventDefault();
      if (!e.ctrlKey && e.timeStamp - this.went.when < 3000 && (e.target as Element).closest<HTMLElement>("[data-leaf]")?.dataset.leaf === this.went.id) return;
      this.set(e.ctrlKey ? this.#zoomed(this.now, this.now.zoom * Math.exp(-e.deltaY / 500), this.inside(e)) : this.roll(e.deltaX, e.deltaY));
    };
    el.addEventListener("wheel", onwheel, { passive: false });
    return () => el.removeEventListener("wheel", onwheel);
  };
  /** Two fingers: what lies under them stays under them. Ends when one of them is lifted. */
  pinch(one: PointerEvent, two: PointerEvent, end: () => void) {
    const over = new AbortController();
    const from = this.now;
    const at = new Map([one, two].map((e) => [e.pointerId, this.inside(e)]));
    const both = () => {
      const [a, b] = [...at.values()] as [[number, number], [number, number]];
      return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, far: Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1])) };
    };
    const start = both();
    const move = (e: PointerEvent) => {
      if (!at.has(e.pointerId)) return;
      at.set(e.pointerId, this.inside(e));
      const { x, y, far } = both();
      this.set(this.#zoomed(this.roll(start.x - x, start.y - y, from), from.zoom * (far / start.far), [x, y]));
    };
    const stop = (e: PointerEvent) => {
      if (!at.has(e.pointerId)) return;
      over.abort();
      this.rest();
      end();
    };
    addEventListener("pointermove", move, { signal: over.signal });
    addEventListener("pointerup", stop, { signal: over.signal });
    addEventListener("pointercancel", stop, { signal: over.signal });
  }
}
