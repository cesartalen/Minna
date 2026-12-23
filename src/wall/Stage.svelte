<script lang="ts">
  import { untrack } from "svelte";
  import Icon from "../Icon.svelte";
  import { drag, pull, target, type Drop, type Held } from "../page/drag.svelte.ts";
  import Empty from "../page/Empty.svelte";
  import { besideWidth, flash, opened } from "../page/open.svelte.ts";
  import Sheet from "../page/Sheet.svelte";
  import { belonging, formOf, head, itself, least, nameOf, sizeOf } from "../page/sheets.ts";
  import Thread from "../page/Thread.svelte";
  import { bestSpot, drop, leaves, shown, type Rect } from "../page/tree.ts";
  import { app, changePage, leaf, remember, say, uid } from "../state.svelte.ts";
  import type { Json, Leaf, Page } from "../types.ts";
  import { Writing } from "../write/writing.svelte.ts";
  import { here } from "./here.ts";
  import * as wall from "./wall.ts";
  import type { Area, Free, Guide, Place, Sides, View } from "./wall.ts";

  let { page }: { page: Page } = $props();
  let W = $state(0);
  let H = $state(0);
  let box: HTMLElement;

  const open = $derived(opened());
  /** What a note beside the page and the tools at the foot leave to see. */
  const room = $derived<[number, number]>([open.beside && !open.wide ? W - besideWidth(W) : W, H - 52]);
  const all = $derived(leaves(page.root));
  const byId = $derived(new Map(all.map((l) => [l.id, l])));

  // ---------------------------------------------------------------- where everything lies

  /** Kept without undo: where one looks, and the places of sheets that came here some other way than by being put down. */
  interface Seen { view?: View; given?: Record<string, Place> }
  const key = untrack(() => `wall/${page.id}`);
  const seen = $derived((app.remembered[key] ?? {}) as unknown as Seen);
  const base = $derived.by((): Free => {
    const free = page.data?.free as unknown as Free | undefined;
    return wall.kept({ at: { ...seen.given, ...free?.at }, areas: free?.areas ?? [] }, new Set(byId.keys()));
  });
  /** The wall while something is pulled. It is committed once, on release. */
  let hold = $state.raw<Free | null>(null);
  const free = $derived(hold ?? base);

  let view = $state.raw<View>(untrack(() => seen.view) ?? { x: 0, y: 0, zoom: 1 });
  /** How close the sheets are set. While zooming they are only pictures of that, and are set again at rest. */
  let drawn = $state.raw(untrack(() => view.zoom));
  const rects = $derived(
    Object.fromEntries(
      all.flatMap((l) => {
        const p = free.at[l.id];
        if (!p || l.id === open.fill) return [];
        const [x, y] = [Math.round(p.x * drawn), Math.round(p.y * drawn)];
        const h = shut.has(l.id) ? head() : Math.round((p.y + p.h) * drawn) - y;
        return [[l.id, { x, y, w: Math.round((p.x + p.w) * drawn) - x, h, z: p.z }]];
      }),
    ),
  );
  /** With "Only these": the sheets without any of them are just their headings. */
  const shut = $derived.by(() => {
    const { pick } = app;
    const none = (l: Leaf) => shown(l).id !== pick!.from && !itself(shown(l), pick!) && belonging(shown(l), pick!)?.length === 0;
    return new Set(pick?.only ? all.filter(none).map((l) => l.id) : []);
  });

  const commit = (what: string, to: Free) => {
    changePage(what, (p) => void ((p.data ??= {}).free = to as unknown as Json));
    hold = null;
  };
  const name = (id: string) => nameOf(shown(byId.get(id)!));

  // New sheets get a place as soon as they are seen here.
  $effect.pre(() => {
    const fresh = all.filter((l) => !base.at[l.id]);
    if (!W || !H || !fresh.length) return;
    untrack(() => {
      const begins = !Object.keys(base.at).length && !base.areas.length;
      let next = base;
      if (begins) next = wall.put(base, all.length === 1 ? { [all[0]!.id]: { x: 0, y: 0, w: size(all[0]!)[0], h: size(all[0]!)[1] } } : wall.first(page.root, [W, H - 52]));
      else for (const l of fresh) next = wall.put(next, { [l.id]: wall.spot(next, size(l), window_()) });
      const given = { ...seen.given, ...Object.fromEntries(fresh.map((l) => [l.id, next.at[l.id]!])) };
      if (begins) view = wall.centred(view, wall.extent(next), room);
      else go(wall.shows(view, given[fresh[0]!.id]!, room));
      remember(key, { view, given } as unknown as Json);
    });
  });
  const size = (l: Leaf): [number, number] => {
    const [w, h] = least(l);
    return [Math.max(shown(l).note ? 460 : 400, Math.round(w)), Math.max(shown(l).note ? 520 : 320, Math.round(h))];
  };

  // ---------------------------------------------------------------- looking around

  const window_ = (): Rect => ({ x: view.x, y: view.y, w: room[0] / view.zoom, h: room[1] / view.zoom });
  /** The point on the wall under the pointer. */
  function point(e: { clientX: number; clientY: number }) {
    const r = box.getBoundingClientRect();
    return { x: view.x + (e.clientX - r.x) / view.zoom, y: view.y + (e.clientY - r.y) / view.zoom };
  }
  let glides = $state(false);
  let settles = $state(false);
  let resting: ReturnType<typeof setTimeout> | undefined;
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Sets the sheets again at the new distance, and remembers where one looks. */
  function rest() {
    glides = false;
    drawn = view.zoom;
    remember(key, { ...seen, view } as unknown as Json);
  }
  const soon = (ms: number) => {
    clearTimeout(resting);
    resting = setTimeout(rest, ms);
  };
  $effect(() => () => {
    if (untrack(() => view !== seen.view)) rest();
    clearTimeout(resting);
  });
  function go(to: View) {
    if (to.x === view.x && to.y === view.y && to.zoom === view.zoom) return;
    glides = !calm;
    view = to;
    soon(calm ? 0 : 300);
  }
  const zoomTo = (zoom: number) => go(wall.centred(wall.zoomed(view, zoom, [room[0] / 2, room[1] / 2]), wall.extent(base), room));
  const STEPS = [0.15, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];
  const closer = (way: 1 | -1) => zoomTo((way > 0 ? STEPS.find((s) => s > view.zoom + 0.01) : STEPS.findLast((s) => s < view.zoom - 0.01)) ?? view.zoom);
  function seeAll() {
    const some = wall.extent(base);
    if (some) go(wall.seeAll(some, room));
  }

  /** Something in a sheet that can still roll that way takes the wheel. */
  function rolls(e: WheelEvent) {
    for (let el = e.target as Element | null; el && el !== box; el = el.parentElement) {
      const [x, y] = [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight];
      if (x < 1 && y < 1) continue;
      const { overflowX, overflowY } = getComputedStyle(el);
      if ((e.deltaY && y >= 1 && /auto|scroll/.test(overflowY)) || (e.deltaX && x >= 1 && /auto|scroll/.test(overflowX))) return true;
    }
    return false;
  }
  function onwheel(e: WheelEvent) {
    if (!e.ctrlKey && rolls(e)) return;
    e.preventDefault();
    glides = false;
    const everything = wall.extent(base);
    if (e.ctrlKey) {
      const r = box.getBoundingClientRect();
      const to = wall.zoomed(view, view.zoom * Math.exp(-e.deltaY / 500), [e.clientX - r.x, e.clientY - r.y]);
      view = to.zoom < view.zoom ? wall.centred(to, everything, room) : wall.held(to, everything, room);
    } else view = wall.held({ ...view, x: view.x + e.deltaX / view.zoom, y: view.y + e.deltaY / view.zoom }, everything, room);
    soon(140);
  }
  const wheel = (el: HTMLElement) => {
    el.addEventListener("wheel", onwheel, { passive: false });
    return () => el.removeEventListener("wheel", onwheel);
  };
  let before = "";
  $effect(() => {
    const size = `${W} ${H}`;
    if (W && H && size !== before) untrack(() => (view = before === "" ? wall.held(view, wall.extent(base), room) : wall.centred(view, wall.extent(base), room)));
    before = size;
  });
  // What changes places by itself, as when tidying up or undoing, glides there.
  let was: Free | undefined;
  $effect.pre(() => {
    const now = base;
    if (was && was !== now) {
      settles = true;
      const timer = setTimeout(() => (settles = false), 350);
      was = now;
      return () => clearTimeout(timer);
    }
    was = now;
  });

  // ---------------------------------------------------------------- pulling

  let guides = $state.raw<Guide[]>([]);
  let chip = $state.raw<{ x: number; y: number; text: string } | null>(null);
  /** The leaf or area that is pulled. */
  let active = $state.raw("");
  /** The area that what is pulled would join. */
  let into = $state.raw("");

  /** Follows a pull in the wall's own measure. Near the edges the wall rolls along. `end` tells whether anything moved. */
  function follow(e: PointerEvent, move: (dx: number, dy: number, e: PointerEvent) => void, end: (moved: boolean, ok: boolean) => void, rolls = true) {
    e.preventDefault();
    const from = point(e);
    let last = e;
    let moved = false;
    let frame = 0;
    const step = () => {
      const to = point(last);
      move(to.x - from.x, to.y - from.y, last);
    };
    const roll = () => {
      const r = box.getBoundingClientRect();
      const by = (at: number, size: number) => (at < 24 ? -10 : at > size - 24 ? 10 : 0) / view.zoom;
      const [x, y] = [by(last.clientX - r.x, room[0]), by(last.clientY - r.y, H)];
      if (x || y) {
        view = { ...view, x: view.x + x, y: view.y + y };
        step();
      }
      frame = requestAnimationFrame(roll);
    };
    glides = false;
    pull(
      e,
      (now) => {
        last = now;
        if (!moved && Math.hypot(now.clientX - e.clientX, now.clientY - e.clientY) < 5) return;
        if (!moved && rolls) frame = requestAnimationFrame(roll);
        moved = true;
        step();
      },
      (ok) => {
        cancelAnimationFrame(frame);
        [guides, chip, active, into] = [[], null, "", ""];
        if (moved) soon(0);
        end(moved, ok);
      },
    );
  }

  /** The edges that a sheet or an area can line up with. */
  const edges = (id: string, has: string[] = []) => [
    ...Object.entries(base.at).flatMap(([x, p]) => (x === id || has.includes(x) ? [] : [p])),
    ...base.areas.flatMap((a) => (a.id === id ? [] : [a, wall.grown(a, -wall.MARGIN)])),
  ];
  function lined(r: Rect, others: Rect[], sides: Sides, e: { altKey: boolean }) {
    const to = e.altKey ? { r, guides: [] } : wall.snap(r, others, sides, 7 / view.zoom);
    guides = to.guides;
    return to.r;
  }

  /** Too small to use: all of it is a handle, and a click comes closer. */
  const tiny = (r: Rect) => r.w < 110 || r.h < head() + 34;
  const outside = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  /** A heading pulled off the wall is held like anything else, so that it can be let go of on another page. */
  let handing = false;
  function handOver(e: PointerEvent, id: string) {
    const as: PointerEventInit = { bubbles: true, cancelable: true, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: true, clientX: e.clientX, clientY: e.clientY };
    dispatchEvent(new PointerEvent("pointercancel", as));
    handing = true;
    // The page's own pull begins a few pixels from here.
    box.querySelector(`[data-drag="leaf:${CSS.escape(id)}"]`)?.dispatchEvent(new PointerEvent("pointerdown", { ...as, clientX: e.clientX + 9 }));
    handing = false;
  }

  function pullSheet(e: PointerEvent, id: string, sides: Sides) {
    const start = base.at[id];
    if (!start) return;
    const from = base;
    const others = edges(id);
    follow(
      e,
      (dx, dy, now) => {
        if (sides === wall.ALL && outside(now)) return handOver(now, id);
        active = id;
        const r = lined(wall.pulled(start, sides, dx, dy), others, sides, now);
        hold = wall.put(from, { [id]: r });
        const at = { x: now.clientX, y: now.clientY };
        if (sides === wall.ALL) {
          // Said before it joins a place or leaves one.
          const [was, to] = [from, hold].map((f) => f.areas.find((a) => a.has.includes(id)));
          into = to && to.id !== was?.id ? to.id : "";
          chip = to?.id === was?.id ? null : { ...at, text: to ? `Joins ${to.name || "this place"}` : `Leaves ${was!.name || "this place"}` };
          return;
        }
        const sheet = shown(byId.get(id)!);
        const called = formOf(sheet)?.sizes?.[sizeOf(sheet, r.w * view.zoom, r.h * view.zoom)]?.[0];
        chip = { ...at, text: called ?? `${r.w} by ${r.h}` };
      },
      (moved, ok) => {
        if (!moved && ok && tiny(rects[id] ?? start)) go(wall.centred(wall.zoomed(view, 1, [e.clientX - box.getBoundingClientRect().x, e.clientY - box.getBoundingClientRect().y]), wall.extent(base), room));
        if (moved && ok && hold) commit(`${sides === wall.ALL ? "Moving" : "Sizing"} ${name(id)}`, hold);
        else hold = null;
      },
    );
  }
  function pullArea(e: PointerEvent, a: Area, sizes = false) {
    if (e.button) return;
    const from = base;
    const others = edges(a.id, a.has);
    follow(
      e,
      (dx, dy, now) => {
        active = a.id;
        const sides = sizes ? { right: true, bottom: true } : wall.ALL;
        const r = lined(wall.pulled(a, sides, dx, dy), others, sides, now);
        hold = sizes ? wall.sizeArea(from, a.id, r.w, r.h) : wall.moveArea(from, a.id, r.x - a.x, r.y - a.y);
      },
      (moved, ok) => {
        if (moved && ok && hold) commit(`${sizes ? "Sizing" : "Moving"} ${a.name || "a place"}`, hold);
        else hold = null;
        // The whole tab is a handle, and a click on it renames.
        if (!moved && ok && !sizes) naming = a.id;
      },
    );
  }

  function onpointerdown(e: PointerEvent) {
    if (handing) return;
    const on = e.target as Element;
    if (e.button === 1 || (!e.button && !placing && (on === box || on === layer))) {
      const from = view;
      quiet = true;
      box.focus({ preventScroll: true });
      pans = true;
      e.preventDefault();
      const all = wall.extent(base);
      pull(
        e,
        (now) => (view = wall.held({ ...from, x: from.x - (now.clientX - e.clientX) / from.zoom, y: from.y - (now.clientY - e.clientY) / from.zoom }, all, room)),
        () => {
          pans = false;
          soon(0);
        },
      );
    } else if (placing && !e.button) pullFrame(e);
    else if (!e.button && e.isPrimary) {
      const id = on.closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
      const side = on.closest<HTMLElement>("[data-side]")?.dataset.side;
      const grip = on.closest<HTMLElement>("[data-drag]");
      if (id && side) pullSheet(e, id, SIDES[side]!);
      else if (id && on.matches(".whole")) pullSheet(e, id, wall.ALL);
      else if (id && grip?.dataset.drag === `leaf:${id}` && !on.closest("button")) {
        // The keys go on from here, but the ring waits for them.
        quiet = true;
        grip.focus({ preventScroll: true });
        pullSheet(e, id, wall.ALL);
      }
    }
  }
  let layer: HTMLElement;
  let pans = $state(false);
  let quiet = $state(false);
  const SIDES: Record<string, Sides> = {
    top: { top: true }, bottom: { bottom: true }, left: { left: true }, right: { right: true },
    "top left": { top: true, left: true }, "top right": { top: true, right: true }, "bottom left": { bottom: true, left: true }, "bottom right": { bottom: true, right: true },
  };

  /** A press on a sheet that lies under another brings it up. Not worth an undo step. */
  function onclick(e: MouseEvent) {
    const id = (e.target as Element).closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
    const p = id && base.at[id];
    if (p && Object.values(base.at).some((o) => o.z > p.z && !wall.apart(o, p, 0))) commit("", { ...base, at: { ...base.at, [id]: { ...p, z: wall.top(base.at) + 1 } } });
  }

  /** A double click where nothing lies begins a note there. */
  function ondblclick(e: MouseEvent) {
    if (e.target !== box && e.target !== layer && !(e.target as Element).matches(".area, .empty")) return;
    const { x, y } = point(e);
    const sheet = { id: uid(), form: "here" };
    const l = leaf(sheet);
    here.set(sheet.id, new Writing(null, { text: "" }));
    const at = { x: Math.round(x - 20), y: Math.round(y - 20), w: 400, h: 340 };
    changePage("Writing on the wall", (p) => {
      p.root = bestSpot(p.root, l, [W, H], undefined, least);
      (p.data ??= {}).free = wall.put(base, { [l.id]: at }) as unknown as Json;
    });
    go(wall.shows(view.zoom < 0.8 ? wall.zoomed(view, 1, [e.clientX - box.getBoundingClientRect().x, e.clientY - box.getBoundingClientRect().y]) : view, at, room));
  }

  // ---------------------------------------------------------------- places with a name

  let placing = $state(false);
  /** The area whose name is being written. */
  let naming = $state.raw("");
  /** The sheet the keyboard was in last. */
  let lately = "";

  function place(e: MouseEvent) {
    placing = !placing && e.detail > 0;
    if (placing) say("Pull a frame around the things that belong together.");
    if (e.detail) return;
    // From the keyboard: around the sheet one was in, or in the middle.
    const p = base.at[lately];
    const [w, h] = [720, 460];
    const { x, y } = wall.spot(base, [w, h], window_());
    newArea(p && !base.areas.some((a) => a.has.includes(lately)) ? p : { x, y, w, h });
  }
  function newArea(r: Rect) {
    const id = uid();
    commit("Making a place", wall.parted(wall.frame(base, id, r), id));
    naming = id;
    const made = base.areas.find((a) => a.id === id);
    if (made) go(wall.shows(view, wall.whole(made), room));
  }
  function pullFrame(e: PointerEvent) {
    const from = base;
    const { x, y } = point(e);
    let r: Rect | undefined;
    follow(
      e,
      (dx, dy) => {
        r = { x: Math.round(Math.min(x, x + dx)), y: Math.round(Math.min(y, y + dy)), w: Math.round(Math.abs(dx)), h: Math.round(Math.abs(dy)) };
        hold = wall.frame(from, "new", r);
      },
      (_, ok) => {
        hold = null;
        placing = false;
        // A plain click gives an ordinary size.
        if (ok) newArea(r && r.w > 60 && r.h > 60 ? r : { x: Math.round(x), y: Math.round(y), w: 720, h: 460 });
      },
    );
  }
  const areas = (change: (all: Area[]) => Area[]): Free => ({ ...base, areas: change(base.areas) });
  function rename(a: Area, to: string) {
    naming = "";
    const name = to.trim();
    if (name !== a.name) commit(name ? `Naming ${name}` : "Taking away a name", areas((all) => all.map((x) => (x.id === a.id ? { ...x, name } : x))));
  }
  function remove(a: Area) {
    commit(`Taking away the place ${a.name}`.trim(), areas((all) => all.filter((x) => x.id !== a.id)));
    say("The place is gone. What lay there is untouched.");
    box.focus({ preventScroll: true });
  }
  function tidyUp() {
    const to = wall.straighten(base);
    commit("Tidying up the wall", to);
    const some = wall.extent(to);
    if (some) go(wall.centred(view, some, room));
  }

  // ---------------------------------------------------------------- the keyboard

  const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  /** Many presses in a row are one step, committed when the keys are let go of. */
  let nudged = "";
  function onkeydown(e: KeyboardEvent) {
    const on = e.target as HTMLElement;
    if (on.closest("input, textarea, [contenteditable]")) return;
    const id = on.closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
    const area = free.areas.find((a) => a.id === on.closest<HTMLElement>("[data-area]")?.dataset.area);
    const [dx, dy] = (ARROWS[e.key] ?? [0, 0]).map((d) => d * 16) as [number, number];
    const moves = e.altKey && e.shiftKey && !e.ctrlKey;
    const sizes = e.altKey && e.ctrlKey && !e.shiftKey;
    if ((dx || dy) && (moves || sizes) && (id || area)) {
      const p = id && free.at[id];
      if (p) hold = wall.put(free, { [id]: wall.pulled(p, moves ? wall.ALL : { right: true, bottom: true }, dx, dy) });
      else if (area) hold = moves ? wall.moveArea(free, area.id, dx, dy) : wall.sizeArea(free, area.id, area.w + dx, area.h + dy);
      nudged = `${moves ? "Moving" : "Sizing"} ${id ? name(id) : area!.name || "a place"}`;
      const now = id ? hold?.at[id] : hold?.areas.find((a) => a.id === area!.id);
      if (now) go(wall.shows(view, now, room));
    } else if (e.ctrlKey || e.altKey || e.metaKey) return;
    else if (e.key === "Escape" && placing) placing = false;
    else if (e.key === "+" || e.key === "=") closer(1);
    else if (e.key === "-") closer(-1);
    else if (e.key === "0") zoomTo(1);
    else if (area && (e.key === "Delete" || e.key === "Backspace")) remove(area);
    else if (on === box && (dx || dy)) go(wall.held({ ...view, x: view.x + (dx * 6) / view.zoom, y: view.y + (dy * 6) / view.zoom }, wall.extent(base), room));
    else return;
    e.preventDefault();
  }
  function settle() {
    if (nudged && hold) commit(nudged, hold);
    nudged = "";
  }
  let pressed = false;
  /** What the keyboard comes to is brought into sight. */
  function onfocusin(e: FocusEvent) {
    const on = e.target as HTMLElement;
    const id = on.closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
    if (id) lately = id;
    if (pressed || on === box || !on.matches(":focus-visible")) return;
    const p = id && on.matches("[data-drag]") && base.at[id];
    const r = on.getBoundingClientRect();
    const to = p || { ...point({ clientX: r.x, clientY: r.y }), w: r.width / view.zoom, h: r.height / view.zoom };
    const { x, y, w, h } = window_();
    if (to.x < x || to.y < y || to.x + to.w > x + w || to.y + to.h > y + h) go(wall.shows(view, to, room));
  }

  // ---------------------------------------------------------------- letting go of something from elsewhere

  let last: { held: Held; key: string; drop: Drop } | undefined;
  function over(x: number, y: number, held: Held): Drop | null {
    const { root } = held;
    if (open.fill || (open.beside && x > box.getBoundingClientRect().x + room[0])) return null;
    if (!root) return null;
    const some = leaves(root);
    const at = point({ clientX: x, clientY: y });
    const [w, h] = size(some[0]!);
    // A sheet that is here already keeps its size.
    const sizes: Record<string, Rect> = some.length > 1 ? wall.first(root, [960, 680]) : { [some[0]!.id]: base.at[some[0]!.id] ?? { x: 0, y: 0, w, h } };
    const all = wall.around(Object.values(sizes))!;
    const others = edges(held.sheet ? "" : (held.from ?? ""));
    const r = lined({ x: Math.round(at.x - 120 / view.zoom), y: Math.round(at.y - 24 / view.zoom), w: all.w, h: all.h }, others, wall.ALL, { altKey: false });
    const key = [r.x, r.y, view.x, view.y, view.zoom].join();
    if (last?.held === held && last.key === key) return last.drop;
    const into = wall.areaAt(base.areas, r);
    const zero = box.getBoundingClientRect();
    const left = Math.max(zero.x, zero.x + (r.x - view.x) * view.zoom);
    const top = Math.max(zero.y, zero.y + (r.y - view.y) * view.zoom);
    const copies = held.what.startsWith("page:") ? (some.length > 1 ? `copies of ${some.length} sheets, ` : "a copy of its sheet, ") : "";
    const places = Object.fromEntries(Object.entries(sizes).map(([id, s]) => [id, { ...s, x: r.x + s.x - all.x, y: r.y + s.y - all.y }]));
    last = {
      held,
      key,
      drop: {
        says: copies + (into ? `in ${into.name || "this place"}` : "anywhere on the wall"),
        at: { x: left, y: top, w: Math.min(zero.x + (r.x + r.w - view.x) * view.zoom, zero.right) - left, h: Math.min(zero.y + (r.y + r.h - view.y) * view.zoom, zero.bottom) - top },
        drop() {
          if (open.beside?.id === some[0]!.id) remember("open", null);
          const had = some.every((l) => byId.has(l.id));
          const to = wall.put(base, places);
          changePage(`${held.from ? "Moving" : "Adding"} ${held.name}`, (p) => {
            if (!had) p.root = bestSpot(held.sheet ? drop(p.root, held.sheet) : p.root, root, [W, H], undefined, least);
            (p.data ??= {}).free = to as unknown as Json;
          });
          go(wall.shows(view, r, room));
          flash(some[0]!.id);
        },
      },
    };
    return last.drop;
  }
  $effect(() => {
    if (!drag.held) guides = [];
  });

  // The dots keep their distance from each other as one goes further away.
  const dots = $derived(24 * view.zoom * 2 ** Math.max(0, Math.ceil(Math.log2(14 / (24 * view.zoom)))));
  const tab = $derived(Math.max(15, Math.min(28, 28 * drawn)));
</script>

<svelte:window onkeydowncapture={() => (quiet = false)} onkeyup={(e) => !e.altKey && settle()} onblur={settle} onpointerdowncapture={() => (pressed = true)} onpointerup={() => setTimeout(() => (pressed = false))} onpointercancel={() => (pressed = false)} />

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<div
  class={["stage", { placing, pans, glides, settles, quiet }]}
  role="group"
  aria-label="The wall. Arrows move it, plus and minus change how close it is"
  tabindex="0"
  bind:this={box}
  bind:clientWidth={W}
  bind:clientHeight={H}
  style:background-size="{dots}px {dots}px"
  style:background-position="{-view.x * view.zoom}px {-view.y * view.zoom}px"
  {onpointerdown}
  {onclick}
  {ondblclick}
  {onkeydown}
  {onfocusin}
  onfocusout={settle}
  {@attach wheel}
  {@attach target(over)}
>
  {#if W && !page.root && !base.areas.length && !drag.held}<div class="empty"><Empty {page} /></div>{/if}
  <div class="layer" bind:this={layer} style:transform="translate({Math.round(-view.x * view.zoom)}px, {Math.round(-view.y * view.zoom)}px) scale({view.zoom / drawn})">
    <Thread {rects} loose />
    {#each free.areas as a (a.id)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class={["area", { active: active === a.id || a.id === "new", into: into === a.id }]}
        style:transform="translate({a.x * drawn}px, {a.y * drawn}px)" style:width="{a.w * drawn}px" style:height="{a.h * drawn}px"
        onpointerdown={(e) => !placing && pullArea(e, a)}
      >
        <i class="corner" onpointerdown={(e) => { e.stopPropagation(); pullArea(e, a, true); }}></i>
      </div>
      <div
        class="tab" data-area={a.id}
        style:transform="translate({a.x * drawn}px, {a.y * drawn - tab * 1.4}px)" style:font-size="{tab}px" style:max-width="{a.w * drawn}px"
      >
        {#if naming === a.id}
          <input
            value={a.name} placeholder="Name this place" aria-label="Name of this place" spellcheck="false" autocomplete="off"
            {@attach (el) => { el.focus({ preventScroll: true }); el.select(); }}
            onkeydown={(e) => {
              if (e.key !== "Enter" && e.key !== "Escape") return;
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Escape") e.currentTarget.value = a.name;
              const tab = e.currentTarget.parentElement!;
              e.currentTarget.blur();
              requestAnimationFrame(() => tab.querySelector("button")?.focus({ preventScroll: true }));
            }}
            onblur={(e) => rename(a, e.currentTarget.value)}
          />
        {:else}
          <button class="name" title="Drag to move it with all that is in it. Click to rename" onpointerdown={(e) => pullArea(e, a)} onclick={(e) => { if (!e.detail) naming = a.id; }}>{a.name || "Name this place"}</button>
          <button class="tool sq" title="Take away the place, keep what is in it" aria-label="Take away the place {a.name}" onclick={() => remove(a)}><Icon of="close" /></button>
        {/if}
      </div>
    {/each}
    {#each all as l (l.id)}
      {#if rects[l.id]}
        <Sheet leaf={l} at={rects[l.id]!}>
          {#each Object.keys(SIDES) as side (side)}<i class="side {side}" data-side={side}></i>{/each}
          {#if tiny(rects[l.id]!)}<span class="whole" title="{name(l.id)}. Click to come closer">{rects[l.id]!.w > 40 ? name(l.id) : ""}</span>{/if}
        </Sheet>
      {/if}
    {/each}
    {#each guides as g (g.axis)}
      <i
        class="guide"
        style:transform={g.axis === "x" ? `translate(${g.at * drawn}px, ${g.from * drawn}px)` : `translate(${g.from * drawn}px, ${g.at * drawn}px)`}
        style:width={g.axis === "x" ? "1px" : `${(g.to - g.from) * drawn}px`}
        style:height={g.axis === "y" ? "1px" : `${(g.to - g.from) * drawn}px`}
      ></i>
    {/each}
  </div>
</div>

{#if page.root || base.areas.length}
  <div class="near" role="toolbar" aria-label="The wall" style:right="{W - room[0] + 16}px">
    <button class="tool" aria-pressed={placing} title="Pull a frame around what belongs together" onclick={place}>Name a place</button>
    <button class="tool" title="Line everything up, about where it is" onclick={tidyUp}>Tidy up</button>
    <i></i>
    <button class="tool sq" aria-label="Smaller" title="Smaller (Ctrl and wheel, or -)" disabled={view.zoom <= STEPS[0]!} onclick={() => closer(-1)}><Icon of="minus" /></button>
    <button class="tool percent" aria-label="{Math.round(view.zoom * 100)} percent. Back to full size" title="Back to full size (0)" onclick={() => zoomTo(1)}>{Math.round(view.zoom * 100)}%</button>
    <button class="tool sq" aria-label="Larger" title="Larger (Ctrl and wheel, or +)" disabled={view.zoom >= STEPS.at(-1)!} onclick={() => closer(1)}><Icon of="plus" /></button>
    <button class="tool" onclick={seeAll}>See all</button>
  </div>
{/if}
{#if chip}<div class="chip" style:transform="translate({chip.x + 14}px, {chip.y + 14}px)">{chip.text}</div>{/if}

<style>
  .stage { position: relative; overflow: clip; min-height: 0; background: var(--wall) radial-gradient(color-mix(in srgb, var(--ink) 9%, transparent) 1px, transparent 1.2px); cursor: grab; touch-action: none; }
  .stage:focus-visible { outline-offset: -3px; }
  .quiet:focus-visible, .quiet :global([data-drag]:focus-visible) { outline: none; }
  .pans, .pans :global(*) { cursor: grabbing; }
  .placing, .placing :global(*) { cursor: crosshair !important; }
  .empty { position: absolute; inset: 0; overflow: auto; cursor: default; }
  /* A picture of its own, so that zooming only scales it. At rest its scale is 1, and the letters are sharp. */
  .layer { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
  .layer > :global([data-leaf]) { border-radius: 3px; cursor: default; box-shadow: 0 0 0 1px var(--line), 0 1px 2px #0a14280f, 0 10px 26px -12px #0a142838; }

  .area { position: absolute; left: 0; top: 0; z-index: 0; border-radius: 0 6px 6px; background: color-mix(in srgb, var(--blue) 7%, var(--wall)); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--blue) 45%, var(--wall)); touch-action: none; }
  .active { background: color-mix(in srgb, var(--blue) 12%, var(--wall)); box-shadow: inset 0 0 0 2.5px var(--blue); }
  .into { box-shadow: inset 0 0 0 5px var(--blue); }
  .tab { position: absolute; left: 0; top: 0; z-index: 9000; display: flex; align-items: center; height: 1.4em; border-radius: 6px 6px 0 0; background: var(--blue); color: var(--bg); }
  .name, .tab input { min-width: 0; height: 100%; padding: 0 .5em; font: 900 1em/1.2 Head, "Arial Narrow", sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .name { flex: 0 1 auto; cursor: grab; touch-action: none; }
  .tab input { field-sizing: content; min-width: 4em; max-width: 100%; }
  .tab input::placeholder { color: var(--bg); opacity: 1; }
  .tab :global(:focus-visible) { outline: 2px solid var(--bg); outline-offset: -4px; }
  .tab .tool { width: 28px; height: 28px; margin-right: 4px; opacity: 0; }
  .tab:is(:hover, :focus-within) .tool { opacity: 1; }

  .whole { position: absolute; inset: 0; padding: 4px 6px; overflow: hidden; font: 650 12.5px/14px var(--face); font-stretch: 75%; cursor: grab; touch-action: none; user-select: none; }
  .layer > :global([data-leaf]:has(.whole) .paper > *) { visibility: hidden; }
  .layer > :global([data-leaf]:has(.panel) .whole) { color: #fff; }
  .side { position: absolute; touch-action: none; }
  .top { top: 0; left: 0; right: 0; height: 5px; cursor: ns-resize; }
  .bottom { bottom: 0; left: 0; right: 0; height: 6px; cursor: ns-resize; }
  .left { left: 0; top: 0; bottom: 0; width: 5px; cursor: ew-resize; }
  .right { right: 0; top: 0; bottom: 0; width: 6px; cursor: ew-resize; }
  .side:is(.top, .bottom):is(.left, .right) { width: 12px; height: 12px; cursor: nwse-resize; }
  .side.top.right, .side.bottom.left { cursor: nesw-resize; }
  .side.top.left { right: auto; bottom: auto; }
  .side.top.right { left: auto; bottom: auto; }
  .side.bottom.left { right: auto; top: auto; }
  .side.bottom.right { left: auto; top: auto; width: 20px; height: 20px; }
  .corner { position: absolute; right: 0; bottom: 0; width: 24px; height: 24px; color: var(--blue); cursor: nwse-resize; touch-action: none; }
  .corner::after, .side.bottom.right::after { content: ""; position: absolute; right: 5px; bottom: 5px; width: 8px; height: 8px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; opacity: .55; }
  .guide { position: absolute; left: 0; top: 0; z-index: 9001; background: var(--blue); pointer-events: none; }

  .near { position: absolute; bottom: 16px; z-index: 3; display: flex; align-items: center; padding: 3px; border-radius: 7px; background: var(--bg); box-shadow: 0 0 0 1px var(--line), 0 8px 24px -10px #0a142850; }
  .near i { width: 1px; height: 18px; margin: 0 4px; background: var(--line); }
  .percent { min-width: 52px; padding: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
  .near [aria-pressed="true"] { background: var(--blue); color: var(--bg); }
  .chip { position: fixed; left: 0; top: 0; z-index: 60; pointer-events: none; padding: 7px 14px 8px; border-radius: 6px; background: var(--ink); color: var(--bg); font-size: 14px; font-weight: 600; white-space: nowrap; box-shadow: 0 14px 30px -6px #0a142860; }

  @media (prefers-reduced-motion: no-preference) {
    .glides { transition: background-position .28s var(--ease), background-size .28s var(--ease); }
    .glides .layer { transition: transform .28s var(--ease); }
    .settles .layer > :global([data-leaf]) { transition: transform .32s var(--ease), width .32s var(--ease), height .32s var(--ease); }
    .settles :is(.area, .tab) { transition: transform .32s var(--ease), width .32s var(--ease), height .32s var(--ease); }
    .area { transition: background .15s; }
  }
</style>
