<script lang="ts">
  import { flushSync, untrack } from "svelte";
  import Icon from "../Icon.svelte";
  import { drag, pull, target, type Drop, type Held } from "../page/drag.svelte.ts";
  import Empty from "../page/Empty.svelte";
  import { arrive, stands } from "../page/glide.ts";
  import { besideWidth, flash, opened } from "../page/open.svelte.ts";
  import Sheet from "../page/Sheet.svelte";
  import { belonging, formOf, head, itself, least, nameOf, sizeOf } from "../page/sheets.ts";
  import Thread from "../page/Thread.svelte";
  import { bestSpot, drop, leaves, shown, type Rect } from "../page/tree.ts";
  import { app, changePage, leaf, remember, say, uid } from "../state.svelte.ts";
  import type { Json, Leaf, Page } from "../types.ts";
  import { begin, WRITING } from "./here.ts";
  import * as wall from "./wall.ts";
  import { Looking, STEPS } from "./view.svelte.ts";
  import type { Area, Free, Guide, Sides } from "./wall.ts";

  let { page }: { page: Page } = $props();
  let W = $state(0);
  let H = $state(0);
  let box: HTMLElement;

  const open = $derived(opened());
  /** What a note beside the page and the tools at the foot leave to see. */
  const room = $derived<[number, number]>([open.beside && !open.wide ? W - besideWidth(W) : W, H - 52]);
  const all = $derived(leaves(page.root));
  const byId = $derived(new Map(all.map((l) => [l.id, l])));
  arrive(untrack(() => [...byId.keys()]));

  /** The next press begins the frame of a place. */
  let placing = $state(false);
  /** The area whose name is being written. */
  let naming = $state.raw("");

  // ---------------------------------------------------------------- where everything lies

  const base = $derived(wall.kept((page.data?.free as unknown as Free | undefined) ?? { at: {}, areas: [] }, new Set(byId.keys())));
  /** The wall while something is pulled. It is committed once, on release. */
  let hold = $state.raw<Free | null>(null);
  const free = $derived(hold ?? base);

  const look = new Looking(untrack(() => page.id), () => room, () => wall.extent(base));
  const view = $derived(look.now);
  const drawn = $derived(look.drawn);
  /** The same object for a sheet that lies as it did, so that only what moves is drawn again. */
  let before_: Record<string, Rect & { z: number }> = {};
  const rects = $derived.by(() => {
    const now: typeof before_ = {};
    for (const l of all) {
      const p = free.at[l.id];
      if (!p || l.id === open.fill) continue;
      const [x, y] = [Math.round(p.x * drawn), Math.round(p.y * drawn)];
      const h = shut.has(l.id) ? head() : Math.round((p.y + p.h) * drawn) - y;
      const r = { x, y, w: Math.round((p.x + p.w) * drawn) - x, h, z: p.z };
      const was = before_[l.id];
      now[l.id] = was && String(Object.values(was)) === String(Object.values(r)) ? was : r;
    }
    return (before_ = now);
  });
  /** With "Only these": the sheets without any of them are just their headings. */
  const shut = $derived.by(() => {
    const { pick } = app;
    const none = (l: Leaf) => shown(l).id !== pick!.from && !itself(shown(l), pick!) && belonging(shown(l), pick!)?.length === 0;
    return new Set(pick?.only ? all.filter(none).map((l) => l.id) : []);
  });

  /** What was pulled lies there already, and need not glide. */
  let lies = false;
  const commit = (what: string, to: Free) => {
    if (hold) lies = true;
    changePage(what, (p) => void ((p.data ??= {}).free = to as unknown as Json));
    hold = null;
  };
  const name = (id: string) => nameOf(shown(byId.get(id)!));

  // Sheets that came here some other way than by being put down get a place as soon as they are seen. That is no undo step.
  $effect.pre(() => {
    const fresh = all.filter((l) => !base.at[l.id]);
    if (!W || !H || !fresh.length) return;
    untrack(() => {
      const begins = !Object.keys(base.at).length && !base.areas.length;
      let next = base;
      if (begins) next = wall.put(base, all.length === 1 ? { [all[0]!.id]: { x: 0, y: 0, w: size(all[0]!)[0], h: size(all[0]!)[1] } } : wall.first(page.root, [W, H - 52]));
      else for (const l of fresh) next = wall.put(next, { [l.id]: wall.spot(next, size(l), look.window) });
      if (begins) look.now = wall.centred(view, wall.extent(next), room);
      else look.show(next.at[fresh[0]!.id]!);
      commit("", next);
    });
  });
  const size = (l: Leaf): [number, number] => {
    const [w, h] = least(l);
    return [Math.max(shown(l).note ? 460 : 400, Math.round(w)), Math.max(shown(l).note ? 520 : 320, Math.round(h))];
  };

  // ---------------------------------------------------------------- looking around

  let settles = $state(false);
  $effect(() => look.rest);
  let before = "";
  $effect(() => {
    const size = `${W} ${H}`;
    if (W && H && size !== before) untrack(() => (look.now = (before === "" ? wall.held : wall.centred)(view, wall.extent(base), room)));
    before = size;
  });
  // What changes places by itself, as when tidying up or undoing, glides there.
  let was: Free | undefined;
  $effect.pre(() => {
    const now = base;
    if (lies) lies = false;
    else if (was && was !== now) {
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

  /** Ends the pull that is going on, and nothing has moved. */
  let letGo: (() => void) | undefined;
  /** The click that comes after a pull is not a press. */
  let dragged = false;
  /** How fast the wall rolls, in pixels a millisecond, when somebody pulls at its very edge, or past it: slowly at first, so that a slip does not lose the place. */
  const EDGE = 6;
  const speed = (past: number, since: number) => (past <= 0 ? 0 : Math.min(1.2, 0.15 + past / 80) * Math.min(1, since / 500));

  /** Follows a pull in the wall's own measure. At the edges the wall rolls along. `end` tells whether anything moved. */
  function follow(e: PointerEvent, move: (dx: number, dy: number, e: PointerEvent) => void, end: (moved: boolean, ok: boolean) => void) {
    e.preventDefault();
    const from = look.point(e);
    let last = e;
    let moved = false;
    let frame = 0;
    let since = 0;
    let then = 0;
    const step = () => {
      const to = look.point(last);
      move(to.x - from.x, to.y - from.y, last);
    };
    /** How far past each edge: left, top, right, bottom. */
    const past = (e: PointerEvent) => {
      const [x, y] = look.inside(e);
      return [EDGE - x, EDGE - y, x - room[0] + EDGE, y - H + EDGE];
    };
    // Whoever takes hold of something by the edge is not asking to go there.
    const near = past(e).map((by) => by > -30);
    const roll = (now: number) => {
      const by = past(last).map((d, i) => {
        if (d < -30) near[i] = false;
        return near[i] ? 0 : d;
      });
      if (by.some((d) => d > 0)) {
        since ||= now;
        const [left, top, right, bottom] = by.map((d) => speed(d, now - since) * Math.min(50, now - then)) as [number, number, number, number];
        look.now = { ...look.now, x: look.now.x + (right - left) / look.now.zoom, y: look.now.y + (bottom - top) / look.now.zoom };
        step();
      } else since = 0;
      then = now;
      frame = requestAnimationFrame(roll);
    };
    look.glides = false;
    letGo = () => dispatchEvent(new PointerEvent("pointercancel", { pointerId: e.pointerId }));
    pull(
      e,
      (now) => {
        last = now;
        if (!moved && Math.hypot(now.clientX - e.clientX, now.clientY - e.clientY) < 5) return;
        if (!moved) frame = requestAnimationFrame(roll);
        moved = true;
        step();
      },
      (ok) => {
        cancelAnimationFrame(frame);
        letGo = undefined;
        dragged = moved;
        [guides, chip, active, into] = [[], null, "", ""];
        if (moved) look.soon(0);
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
  const tiny = (id: string) => {
    const { w, h } = rects[id]!;
    return !shut.has(id) && (afar || w < 110 || h < head() + 34);
  };
  /** So far outside the window that it can wait. */
  const away = (id: string) => {
    const { x, y, w, h } = look.window;
    return !!free.at[id] && wall.apart(free.at[id]!, { x, y, w, h }, 160 / view.zoom);
  };
  /** From afar the wall is a map: papers with their names, and the places as signs over them. */
  const afar = $derived(drawn < 0.45);
  /** How large a name can be there, and in how many lines. None at all rather than a piece of one. */
  const fitted = (text: string, w: number, h: number, most: number) => {
    const long = Math.max(...text.split(/\s+/).map((word) => word.length));
    const size = Math.round(Math.max(11, Math.min(most, h * 0.36, (w - 12) / (long * 0.48))));
    return { size, lines: Math.min(4, Math.floor((h - 8) / (size * 1.06))) };
  };
  const outside = (e: PointerEvent) => {
    const [x, y] = look.inside(e);
    return x < 0 || x > W || y < 0 || y > H;
  };
  /** A heading pulled off the wall is held like anything else, so that it can be let go of on another page. */
  let handing = false;
  /** Where in the sheet it was taken hold of, so that it is held there also when it comes back. */
  let grab = { id: "", x: 120, y: 24 };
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
    const on = look.point(e);
    grab = { id, x: on.x - start.x, y: on.y - start.y };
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
        if (!moved && ok && rects[id] && tiny(id)) look.zoomTo(1, look.inside(e));
        if (moved && ok && hold && byId.has(id)) commit(`${sides === wall.ALL ? "Moving" : "Sizing"} ${name(id)}`, hold);
        else hold = null;
      },
    );
  }
  function pullArea(e: PointerEvent, a: Area, by: "tab" | "frame" | "corner") {
    if (e.button || !e.isPrimary) return;
    const sizes = by === "corner";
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
        // The whole tab is a handle, and a click on it renames. A click elsewhere in the place means nothing.
        if (!moved && ok && by === "tab") naming = a.id;
      },
    );
  }

  function onpointerdown(e: PointerEvent) {
    if (handing) return;
    dragged = false;
    const on = e.target as Element;
    if (!e.isPrimary) {
      // A second finger beside one that pulls the wall comes closer. Beside one that holds something it is ignored.
      e.preventDefault();
      if (!panned) return;
      const one = panned;
      panned = undefined;
      return look.pinch(one, e, () => (pans = false));
    }
    if (e.button === 1 || (!e.button && !placing && (on === box || on === layer))) {
      const from = view;
      quiet = true;
      box.focus({ preventScroll: true });
      pans = true;
      e.preventDefault();
      panned = e;
      pull(
        e,
        (now) => {
          if (!panned) return;
          panned = now;
          look.now = look.roll(e.clientX - now.clientX, e.clientY - now.clientY, from);
        },
        () => {
          if (!panned) return;
          panned = undefined;
          pans = false;
          look.soon(0);
        },
      );
    } else if (placing && !e.button) pullFrame(e);
    else if (!e.button && e.isPrimary) {
      const id = on.closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
      const side = on.closest<HTMLElement>("[data-side]")?.dataset.side;
      const grip = on.closest<HTMLElement>("[data-drag]");
      if (id && side) pullSheet(e, id, SIDES[side]!);
      else if (id && on.closest(".whole")) pullSheet(e, id, wall.ALL);
      else if (id && grip?.dataset.drag === `leaf:${id}` && !on.closest("button")) {
        // The keys go on from here, but the ring waits for them.
        quiet = true;
        grip.focus({ preventScroll: true });
        pullSheet(e, id, wall.ALL);
      }
    }
  }
  /** The finger or button that pulls the wall itself. */
  let panned: PointerEvent | undefined;
  let layer: HTMLElement;
  let pans = $state(false);
  let quiet = $state(false);
  const SIDES: Record<string, Sides> = {
    top: { top: true }, bottom: { bottom: true }, left: { left: true }, right: { right: true },
    "top left": { top: true, left: true }, "top right": { top: true, right: true }, "bottom left": { bottom: true, left: true }, "bottom right": { bottom: true, right: true },
  };

  /** A press on a sheet that lies under another brings it up. Not worth an undo step. */
  function onclick(e: MouseEvent) {
    const id = !dragged && (e.target as Element).closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
    const p = id && base.at[id];
    if (p && Object.values(base.at).some((o) => o.z > p.z && !wall.apart(o, p, 0))) commit("", wall.raise(base, id));
  }

  const NOTE: [number, number] = [400, 340];
  /** A new note at that point on the wall, in the place `into` if there is one there. */
  function write(x: number, y: number, into?: string) {
    const sheet = { id: uid(), form: "here" };
    const l = leaf(sheet);
    begin(sheet.id);
    const at = { x: Math.round(x), y: Math.round(y), w: NOTE[0], h: NOTE[1] };
    changePage(WRITING, (p) => {
      p.root = bestSpot(p.root, l, [W, H], undefined, least);
      const next = wall.put(base, { [l.id]: at }, into);
      (p.data ??= {}).free = (into ? wall.parted(next, into, base.areas.find((a) => a.id === into)) : next) as unknown as Json;
    });
    if (!app.remembered[WROTE]) remember(WROTE, true);
    // Close enough to read what one writes, and no closer, so that what it lies beside stays in sight.
    if (view.zoom < 0.75) look.set(wall.zoomed(view, 0.75, [(x - view.x) * view.zoom, (y - view.y) * view.zoom]));
    look.show(at);
  }
  function writeNear() {
    const { x, y } = wall.spot(base, NOTE, look.window);
    write(x, y);
  }
  /** Nothing lies where the line is said. */
  const clear = $derived.by(() => {
    const line = { x: view.x, y: view.y + (H - 60) / view.zoom, w: 430 / view.zoom, h: 60 / view.zoom };
    return [...Object.values(free.at), ...free.areas].every((r) => wall.apart(r, line, 0));
  });
  /** Said until somebody has done it once, and on a wall that is nearly empty. */
  const WROTE = "wall wrote";
  const hint = $derived(!app.message && !naming && !placing && W > 700 && (all.length < 3 || !app.remembered[WROTE]) && clear);
  /** A double click begins a note there, or in the nearest free place when it lands on a sheet. */
  function ondblclick(e: MouseEvent) {
    const on = e.target as HTMLElement;
    if (e.button || on.closest("button, a, input, [contenteditable], [data-drag], [data-side], .corner, .whole")) return;
    if (on.closest("[data-leaf]")) return writeNear();
    const { x, y } = look.point(e);
    write(x - 20, y - 20, on.dataset.frame);
  }

  // ---------------------------------------------------------------- places with a name

  /** The sheet the keyboard was in last. */
  let lately = "";

  function place(e: MouseEvent) {
    placing = !placing;
    if (!placing) app.message = null;
    else say("Pull a frame around the things that belong together.");
    if (!e.detail) placeHere();
  }
  /** From the keyboard: around the sheet one was in, or in the middle. */
  function placeHere() {
    placing = false;
    app.message = null;
    const p = base.at[lately];
    const [w, h] = [720, 460];
    const { x, y } = wall.spot(base, [w, h], look.window);
    newArea(p && !base.areas.some((a) => a.has.includes(lately)) ? p : { x, y, w, h });
  }
  function newArea(r: Rect) {
    const id = uid();
    const next = wall.parted(wall.frame(base, id, r), id);
    commit("Making a place", next);
    naming = id;
    look.showAll(wall.whole(next.areas.find((a) => a.id === id)!));
  }
  function pullFrame(e: PointerEvent) {
    const from = base;
    const { x, y } = look.point(e);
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
        app.message = null;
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
    if (some) look.go(wall.centred(view, some, room));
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
      if (now) look.show(now);
    } else if (e.ctrlKey || e.altKey || e.metaKey) return;
    else if (e.key === "+" || e.key === "=") look.closer(1);
    else if (e.key === "-") look.closer(-1);
    else if (e.key === "0") look.zoomTo(1);
    else if (on === box && e.key === "Enter") writeNear();
    else if (area && (e.key === "Delete" || e.key === "Backspace")) remove(area);
    else if (on === box && (dx || dy)) look.go(look.roll(dx * 6, dy * 6));
    else return;
    e.preventDefault();
  }
  /** Before anybody else hears of it. */
  function onkey(e: KeyboardEvent) {
    quiet = false;
    // While something is held the keyboard could only take it away. Alt keeps edges from holding on, and Escape is heard by the pull.
    if (letGo && !["Alt", "Shift", "Control", "Meta", "Escape"].includes(e.key)) letGo();
    else if (e.key === "Escape" && placing && !letGo) {
      placing = false;
      app.message = null;
    }
    else if (placing && !letGo && e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target as Element).closest("input, textarea, [contenteditable]")) {
      // The name is written before there is a frame, so there has to be one, and this letter is the first in it.
      placeHere();
      flushSync();
      return e.stopImmediatePropagation();
    }
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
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
    // Reckoned from what it is in, whose place is known also while it glides there.
    const area = base.areas.find((a) => a.id === on.closest<HTMLElement>("[data-area]")?.dataset.area);
    const p = area ? wall.whole(area) : id && base.at[id];
    const [r, all] = [on, on.closest("[data-leaf]") ?? on].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect];
    if (!p) return;
    const to = area || on.matches("[data-drag]") ? p : { x: p.x + (r.x - all.x) / view.zoom, y: p.y + (r.y - all.y) / view.zoom, w: r.width / view.zoom, h: r.height / view.zoom };
    const { x, y, w, h } = look.window;
    if (to.x < x || to.y < y || to.x + to.w > x + w || to.y + to.h > y + h) look.show(to);
  }

  // ---------------------------------------------------------------- letting go of something from elsewhere

  let last: { held: Held; key: string; drop: Drop } | undefined;
  function over(x: number, y: number, held: Held): Drop | null {
    const { root } = held;
    if (open.fill || (open.beside && x > box.getBoundingClientRect().x + room[0])) return null;
    if (!root) return null;
    const some = leaves(root);
    const at = look.point({ clientX: x, clientY: y });
    const [w, h] = size(some[0]!);
    // A sheet that is here already keeps its size.
    const sizes: Record<string, Rect> = some.length > 1 ? wall.first(root, [960, 680]) : { [some[0]!.id]: base.at[some[0]!.id] ?? { x: 0, y: 0, w, h } };
    const all = wall.around(Object.values(sizes))!;
    const others = edges(held.sheet ? "" : (held.from ?? ""));
    const by = held.from && held.from === grab.id && !held.sheet ? grab : { x: 120 / view.zoom, y: 24 / view.zoom };
    const r = lined({ x: Math.round(at.x - by.x), y: Math.round(at.y - by.y), w: all.w, h: all.h }, others, wall.ALL, { altKey: false });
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
          look.show(r);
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
  /** The sign of a place. It stands on the frame, and from afar in the room between what is above and the first sheet in the place. */
  const sign = (a: Area) => {
    const w = a.w * drawn;
    const free = (wall.GAP + wall.TAB + wall.MARGIN) * drawn;
    const size = afar ? Math.max(11, Math.min(24, free / 1.15, (w - 8) / ((a.name || "Name this place").length * 0.5))) : Math.max(20, Math.min(28, 28 * drawn));
    return { size, w, x: a.x * drawn, y: a.y * drawn + (afar ? wall.MARGIN * drawn - size * 1.15 : -size * 1.4) };
  };
</script>

<svelte:window onkeydowncapture={onkey} onkeyup={(e) => !e.altKey && settle()} onblur={settle} onpointerdowncapture={() => (pressed = true)} onpointerup={() => setTimeout(() => (pressed = false))} onpointercancel={() => (pressed = false)} />

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<div
  class={["stage", { placing, pans, glides: look.glides, settles, quiet }]}
  role="group"
  aria-label="The wall. Arrows move it, plus and minus change how close it is, Enter begins a note"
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
  {@attach look.wheel}
  {@attach stands}
  {@attach target(over)}
>
  {#if W && !page.root && !base.areas.length && !drag.held}<div class="empty"><Empty {page} /></div>{/if}
  <div class="layer" bind:this={layer} style:transform="translate({Math.round(-view.x * view.zoom)}px, {Math.round(-view.y * view.zoom)}px) scale({view.zoom / drawn})">
    <Thread {rects} loose />
    {#each free.areas as a (a.id)}
      {const s = $derived(sign(a))}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class={["area", { active: active === a.id || a.id === "new", into: into === a.id }]}
        style:transform="translate({a.x * drawn}px, {a.y * drawn}px)" style:width="{a.w * drawn}px" style:height="{a.h * drawn}px"
        data-frame={a.id}
        onpointerdown={(e) => !placing && pullArea(e, a, "frame")}
      >
        <i class="corner" onpointerdown={(e) => { if (placing) return; e.stopPropagation(); pullArea(e, a, "corner"); }}></i>
      </div>
      <div
        class={["tab", { afar }]} data-area={a.id}
        style:transform="translate({s.x}px, {s.y}px)" style:font-size="{s.size}px" style:max-width="{s.w}px"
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
          <button class="name" title="Drag to move it with all that is in it. Click to rename" onpointerdown={(e) => pullArea(e, a, "tab")} onclick={(e) => { if (!e.detail) naming = a.id; }}>{a.name || "Name this place"}</button>
          <button class="tool sq" title="Take away the place, keep what is in it" aria-label="Take away the place {a.name}" onclick={() => remove(a)}><Icon of="close" /></button>
        {/if}
      </div>
    {/each}
    {#each all as l (l.id)}
      {#if rects[l.id]}
        <Sheet leaf={l} at={rects[l.id]!} unseen={tiny(l.id) || away(l.id)}>
          {#each Object.keys(SIDES) as side (side)}<i class="side {side}" data-side={side}></i>{/each}
          {#if tiny(l.id)}
            {const n = $derived(fitted(name(l.id), rects[l.id]!.w, rects[l.id]!.h, 24))}
            <span class="whole" title="{name(l.id)}. Click to come closer" style:font-size="{n.size}px">
              {#if n.lines > 0 && rects[l.id]!.w > 44}<b style:-webkit-line-clamp={n.lines}>{name(l.id)}</b>{/if}<i></i>
            </span>
          {/if}
        </Sheet>
      {/if}
    {/each}
    {#each guides as g (g.axis)}
      <i
        class="guide"
        style:transform="translate({(g.axis === "x" ? [g.at, g.from] : [g.from, g.at]).map((by) => `${by * drawn}px`).join()})"
        style:width="{g.axis === "x" ? 1 : (g.to - g.from) * drawn}px"
        style:height="{g.axis === "y" ? 1 : (g.to - g.from) * drawn}px"
      ></i>
    {/each}
  </div>
</div>

{#if page.root || base.areas.length}
  <div class="near" role="toolbar" aria-label="The wall" style:right="{W - room[0] + 16}px">
    <button class="tool" aria-pressed={placing} title="Pull a frame around what belongs together" onclick={place}>Name a place</button>
    <button class="tool" title="Line everything up, about where it is" onclick={tidyUp}>Tidy up</button>
    <i></i>
    <button class="tool sq" aria-label="Smaller" title="Smaller (Ctrl and wheel, or -)" disabled={view.zoom <= STEPS[0]!} onclick={() => look.closer(-1)}><Icon of="minus" /></button>
    <button class="tool percent" aria-label="{Math.round(view.zoom * 100)} percent. Back to full size" title="Back to full size (0)" onclick={() => look.zoomTo(1)}>{Math.round(view.zoom * 100)}%</button>
    <button class="tool sq" aria-label="Larger" title="Larger (Ctrl and wheel, or +)" disabled={view.zoom >= STEPS.at(-1)!} onclick={() => look.closer(1)}><Icon of="plus" /></button>
    <button class="tool" onclick={look.seeAll}>See all</button>
  </div>
{/if}
{#if hint}<p class="hint">Double click anywhere to write{#if all.length}<span>. Pull the wall to look around</span>{/if}</p>{/if}
{#if chip}<div class="chip" style:transform="translate({chip.x + 14}px, {chip.y + 14}px)">{chip.text}</div>{/if}

<style>
  .stage { position: relative; overflow: clip; min-height: 0; background: var(--wall) radial-gradient(color-mix(in srgb, var(--ink) 9%, transparent) 1px, transparent 1.2px); cursor: grab; touch-action: none; }
  .stage:focus-visible { outline-offset: -3px; }
  .quiet:focus-visible, .quiet :global(:is([data-drag]:focus-visible, h1, .small > b)) { outline: none !important; }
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
  .afar { height: 1.15em; border-radius: 3px; }
  .afar .name { padding: 0 4px; line-height: 1.15em; }
  .afar .tool { display: none; }
  .tab .tool { width: 1.4em; height: 100%; max-width: 30px; opacity: .8; }
  .tab .tool:hover { opacity: 1; background: #ffffff30; }

  .whole { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 6px; padding: 5px 7px 6px; overflow: hidden; font: 900 12px/1.06 Head, "Arial Narrow", sans-serif; cursor: grab; touch-action: none; user-select: none; }
  .whole b { flex: none; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; font-weight: inherit; }
  /* What is written there, too far away to read. */
  .whole i { flex: 1; min-height: 0; margin-right: 14%; opacity: .16; background: repeating-linear-gradient(currentColor 0 2px, transparent 2px 7px); mask: linear-gradient(90deg, #000 72%, transparent 72%) 0 0 / 100% 21px, linear-gradient(#000 0 14px, transparent 14px) 0 0 / 100% 21px; }
  .layer > :global([data-leaf]:has(.whole) .paper > *) { visibility: hidden; content-visibility: hidden; }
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
  :global([data-leaf]:has([data-panel]) > [data-side]) { color: #fff; }
  .guide { position: absolute; left: 0; top: 0; z-index: 9001; background: var(--blue); pointer-events: none; }

  @media (pointer: coarse) {
    .side:is(.left, .right) { width: 14px; }
    .side:is(.top, .bottom) { height: 14px; }
    .side.top { height: 6px; }
    .side.bottom.right, .corner { width: 40px; height: 40px; }
  }
  .hint { position: absolute; left: 20px; bottom: 16px; z-index: 0; padding: 8px 0; color: var(--sub); pointer-events: none; }

  .near { position: absolute; bottom: 16px; z-index: 3; display: flex; align-items: center; padding: 3px; border-radius: 7px; background: var(--bg); box-shadow: 0 0 0 1px var(--line), 0 8px 24px -10px #0a142850; }
  .near i { width: 1px; height: 18px; margin: 0 4px; background: var(--line); }
  .percent { min-width: 52px; padding: 0; font-weight: 600; }
  .near .tool[aria-pressed="true"] { background: var(--blue); color: var(--bg); }
  .chip { position: fixed; left: 0; top: 0; z-index: 60; pointer-events: none; padding: 7px 14px 8px; border-radius: 6px; background: var(--ink); color: var(--bg); font-size: 14px; font-weight: 600; white-space: nowrap; box-shadow: 0 14px 30px -6px #0a142860; }

  @media (prefers-reduced-motion: no-preference) {
    .glides { transition: background-position .28s var(--ease), background-size .28s var(--ease); }
    .glides .layer { transition: transform .28s var(--ease); }
    .settles .layer > :global([data-leaf]) { transition: transform .32s var(--ease), width .32s var(--ease), height .32s var(--ease); }
    .settles :is(.area, .tab) { transition: transform .32s var(--ease), width .32s var(--ease), height .32s var(--ease); }
    .area { transition: background .15s; }
  }
</style>
