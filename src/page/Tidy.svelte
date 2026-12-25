<script lang="ts">
  import { flushSync, tick, untrack } from "svelte";
  import { app, changePage, remember, say } from "../state.svelte.ts";
  import type { Leaf, Node, Page, Pick } from "../types.ts";
  import { arrows } from "../arrows.ts";
  import Around from "./Around.svelte";
  import Borders from "./Borders.svelte";
  import { drag, target, type Drop, type Held } from "./drag.svelte.ts";
  import Empty from "./Empty.svelte";
  import { arrive, stands } from "./glide.ts";
  import { besideWidth, calm, focus, frame, narrow, opened, set, stage, undoing } from "./open.svelte.ts";
  import Sheet from "./Sheet.svelte";
  import SheetMenu from "./SheetMenu.svelte";
  import { belonging, head, itself, least, nameOf, sizeOf } from "./sheets.ts";
  import Thread from "./Thread.svelte";
  import * as tree from "./tree.ts";
  import type { Laid, Rect, Spot } from "./tree.ts";

  let { page }: { page: Page } = $props();
  arrive(untrack(() => tree.leaves(page.root)).map((l) => l.id));
  let W = $state(0);
  let H = $state(0);
  let box = $state<HTMLElement>();

  /** What is left beside a scroll bar. `bind:clientWidth` hears nothing when one comes or goes. */
  function room(el: HTMLElement) {
    const measure = () => void ([W, H] = [el.clientWidth, el.clientHeight]);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }

  /** The page while a border is pulled. */
  let pulled = $state.raw<Node | null>(null);
  /** A sheet just let go of glides from there. */
  let landing = $state.raw<{ id: string; at: Rect } | null>(null);
  /** Nothing glides while the window is pulled. */
  let still = $state(true);
  const root = $derived(pulled ?? page.root);
  const all = $derived(tree.leaves(root));
  const open = $derived(opened());
  const filled = $derived(open.fill ? tree.find(root, open.fill) : undefined);

  // ---------------------------------------------------------------- where everything lies

  const empty = (l: Leaf, pick: Pick) => !stage.answering.includes(l.id) && !itself(tree.shown(l), pick) && belonging(tree.shown(l), pick)?.length === 0;
  /** With "Only these": the sheets without any of them, unless that is all. */
  const shut = $derived.by(() => {
    const { pick } = app;
    const some = pick?.only ? all.filter((l) => tree.shown(l).id !== pick.from && empty(l, pick)) : [];
    return some.length && some.length < all.length ? new Set(some.map((l) => l.id)) : undefined;
  });
  const lay = (n: Node | null, w: number): Laid => (shut ? tree.layout(tree.aside(n!, shut), w, H, least, { ids: shut, head: head() }) : tree.layout(n, w, H, least));
  /** Whether every sheet is only narrower, in the same place and in the same size of its form. */
  const comfortable = (some: Leaf[], less: Laid, full: Laid) =>
    less.h === full.h &&
    some.every((l) => {
      const [a, b] = [less.at[l.id]!, full.at[l.id]!];
      const size = sizeOf(tree.shown(l), a.w, a.h);
      return a.y === b.y && a.h === b.h && size >= 0 && size === sizeOf(tree.shown(l), b.w, b.h);
    });
  /** `from`: where the note beside it begins. */
  function whole(n: Node | null, beside: boolean): Laid & { from?: number } {
    const full = lay(n, W);
    if (!beside) return full;
    const from = W - besideWidth(W);
    const less = lay(n, from);
    if (from && comfortable(tree.leaves(n), less, full)) return { ...less, from };
    // Not comfortable: the note lies over the right part of the page, which stays as it is. It never cuts a sheet.
    const all = Object.values(full.at);
    const [seam] = all.map((r) => r.x).filter((x) => x > W * 0.3 && W - x >= 300 && all.every((r) => r.x >= x || r.x + r.w <= x)).sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
    return { ...(seam || !from ? full : less), from: seam ?? from };
  }
  const laid = $derived.by((): ReturnType<typeof whole> => {
    if (narrow.current) return { at: Object.fromEntries(all.map((l, i) => [l.id, { x: i * W, y: 0, w: W, h: H }])), borders: [], w: W, h: H };
    return whole(root, !!open.beside && !open.wide);
  });
  /** What lies under the note, or behind the sheet that fills the page. Nobody sees it, so the keyboard passes it by. */
  const cover = $derived(laid.from ?? Infinity);
  const under = (id: string) => !narrow.current && (filled ? filled.id !== id : laid.at[id]!.x >= cover);
  /** A sheet can also lie only partly under the note, which makes way for whoever goes on into there. */
  function onfocusin(e: FocusEvent) {
    const x = (el: Element) => el.getBoundingClientRect().left;
    const el = e.target as Element;
    const sheet = el.closest<HTMLElement>("[data-leaf]");
    // Where the sheet is going, since it may be on its way out from under the note.
    if (sheet && laid.at[sheet.dataset.leaf!]!.x + x(el) - x(sheet) >= cover) set({ beside: undefined });
  }
  const at = (id: string): Rect & { z?: number } =>
    landing?.id === id ? { ...landing.at, z: 1 } : filled?.id === id && !narrow.current ? { x: 0, y: box?.scrollTop ?? 0, w: W, h: H, z: 2 } : laid.at[id]!;

  const near = $derived(!!open.beside);
  $effect.pre(() => {
    void near; // the sheets have their new places at once, under the note that comes or goes
    stage.size = [W, H];
    still = true;
    const timer = setTimeout(() => (still = false), 150);
    return () => clearTimeout(timer);
  });

  // The page is shorter with "Only these", and comes back as it was scrolled.
  const some = $derived(!!shut);
  $effect.pre(() => {
    if (!some) return;
    const above = untrack(() => box?.scrollTop ?? 0);
    return () => void tick().then(() => box && (box.scrollTop = above));
  });

  // Moving an element in the page loses what was scrolled in it, so it is put back.
  const scrolled = new Map<Element, number>();
  $effect(() => {
    void all.map((l) => l.id).join();
    for (const [e, top] of scrolled) {
      if (!e.isConnected) scrolled.delete(e);
      else if (e.scrollTop !== top) e.scrollTop = top;
    }
  });

  // ---------------------------------------------------------------- letting go of something

  // A long page may have rolled along under what was held. Nothing was put there, so it rolls back.
  let rolled: number | undefined;
  $effect(() => {
    if (!drag.held) return;
    rolled = untrack(() => box?.scrollTop);
    return () => void (box && rolled !== undefined && (box.scrollTop = rolled));
  });

  const sides = { left: "to the left of", right: "to the right of", top: "above", bottom: "below" };
  const edges = { left: "along the whole left side", right: "along the whole right side", top: "across the top", bottom: "across the bottom" };

  /** Which side of what. The heading of a sheet means together, the middle means change places. null: it stays. */
  function spot(x: number, y: number, held: Held): Spot | null {
    if (!page.root) return { at: "all" };
    const whole = held.from && !held.sheet;
    const near = (list: [tree.Side, number][]) => list.sort((a, b) => a[1] - b[1])[0]!;
    const [edge, far] = near([["left", x], ["right", laid.w - x], ["top", y + 8], ["bottom", H - y]]); // the top is narrow, since a heading there means something else
    if (all.length > 1 && far < 16) return { at: edge };
    const [px, py] = [x, y + box!.scrollTop];
    const [id, r] = Object.entries(laid.at).find(([id, r]) => (!filled || filled.id === id) && (filled || (px >= r.x && px <= r.x + r.w + 1 && py >= r.y && py <= r.y + r.h + 1))) ?? [];
    if (!id || !r || (id === held.from && whole)) return null;
    const a = filled ? at(id) : r;
    const [u, v] = [(px - a.x) / a.w, (py - a.y) / a.h];
    if (py - a.y < head() + 2 && u > 0.12 && u < 0.88 && !held.what.startsWith("page:")) return id === held.from ? null : { id, at: "with" };
    const [side, part] = near([["left", u], ["right", 1 - u], ["top", v], ["bottom", 1 - v]]);
    if (whole && part > 0.27) return { id, at: "swap" };
    return id === held.from && part > 0.3 ? null : { id, at: side };
  }
  /** Where on the page it will lie, once everybody has moved over. */
  function landed(after: Node | null, ids: string[]): Rect {
    const now = whole(after, !!open.beside && !open.wide && open.beside.id !== ids[0]);
    const rects = ids.map((id) => now.at[id]!);
    const [x, y] = [Math.min(...rects.map((r) => r.x)), Math.min(...rects.map((r) => r.y))];
    return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
  }
  function says({ id, at: where }: Spot, held: Held) {
    const to = id && nameOf(tree.shown(tree.find(page.root, id)!));
    const place =
      where === "all" ? "fills the page" : where === "swap" ? `changes places with ${to}` : where === "with" ? `shares a place with ${to}` : id ? `${sides[where]} ${to}` : edges[where];
    if (held.what.startsWith("page:")) {
      const n = tree.leaves(held.root).length;
      return `${n > 1 ? `copies of ${n} sheets` : "a copy of its sheet"}, ${where === "all" ? "on the whole page" : place}`;
    }
    return held.from && /^(part|note|find|form):/.test(held.what) && where !== "with" && where !== "swap" ? `moves ${place}` : place;
  }

  let last: { key: string; held: Held; drop: Drop | null } | undefined;
  function over(x: number, y: number, held: Held): Drop | null {
    if (narrow.current) return null;
    const zero = box!.getBoundingClientRect();
    [x, y] = [x - zero.left, y - zero.top];
    // What lies over the page is not the page.
    if (open.beside && (open.wide || x > cover)) return null;
    if (!held.root) return (last?.held === held ? last : (last = { key: "", held, drop: { says: held.what.startsWith("page:") ? "All of it is here already" : "" } })).drop;
    // A long page rolls along near its ends.
    if (laid.h > H + 4) box!.scrollTop += y < 40 ? -9 : y > H - 40 ? 9 : 0;
    const to = spot(x, y, held);
    const key = JSON.stringify([to, box!.scrollTop]);
    if (last?.key === key && last.held === held) return last.drop;
    last = { key, held, drop: to && dropAt(to, held) };
    return last.drop;
  }
  function dropAt(to: Spot, held: Held): Drop | null {
    const load = { root: held.root!, from: held.from, sheet: held.sheet };
    const after = tree.land(page.root, load, to);
    if (to.at !== "with" && tree.shape(after) === tree.shape(page.root)) return null; // it lies there already
    const fresh = tree.leaves(held.root).map((l) => l.id);
    const r = to.at === "with" ? { ...at(to.id!), h: head() + 2 } : landed(after, fresh);
    const zero = box!.getBoundingClientRect();
    // The page rolls just as far as it takes to see it.
    const now = box!.scrollTop;
    const top = r.y - (r.y + r.h > now + H ? Math.min(r.y, r.y + r.h - H) : Math.min(now, r.y));
    return {
      says: says(to, held),
      at: { x: zero.left + r.x, y: zero.top + top, w: r.w, h: Math.min(H, r.h) },
      root: to.at === "with" || to.at === "swap" ? undefined : after,
      fresh,
      light: !!to.id && !!frame(to.id)?.querySelector("[data-panel]"),
      drop() {
        const id = to.at === "with" ? to.id! : fresh[0]!;
        rolled = undefined;
        if (held.from === id && to.at !== "with") {
          still = true;
          landing = { id, at: r };
          flushSync();
          frame(id)?.getBoundingClientRect();
          still = false;
          landing = null;
        }
        if (open.beside?.id === fresh[0]) remember("open", null);
        else if (open.fill) set({ fill: undefined });
        changePage(`${held.from ? "Moving" : "Adding"} ${held.name}`, (p) => void (p.root = after));
        if (held.what.startsWith("page:")) say(`Copied from ${held.name}. That page is as it was.`, undoing);
        void focus(id).then(() => frame(id)?.scrollIntoView({ block: "nearest", behavior: calm.current ? "auto" : "smooth" }));
      },
    };
  }

  // ---------------------------------------------------------------- one at a time, on a phone

  let slide = $state(0);
  const now = $derived(all[Math.min(slide, all.length - 1)]);
  $effect(() => {
    if (narrow.current && now && !open.beside) stage.choices = choices;
    return () => (stage.choices = null);
  });
  const goTo = (i: number, smooth = true) => box?.scrollTo({ left: i * W, behavior: smooth && !calm.current ? "smooth" : "auto" });
  $effect(() => {
    const i = all.findIndex((l) => l.id === stage.flash);
    if (narrow.current && i >= 0) untrack(() => goTo(i, false));
  });
</script>

{#snippet choices(close: () => void)}<SheetMenu leaf={now!} {close} />{/snippet}

<Around {page} from={laid.from}>
  <div class="tidy">
    {#if narrow.current && all.length > 1}
      <div class="strip" role="tablist" aria-label="Sheets on this page" {@attach arrows}>
        {#each all as l, i (l.id)}
          <button role="tab" aria-selected={l === now} onclick={() => goTo(i)} {@attach (el) => { if (l === now) el.scrollIntoView({ block: "nearest", inline: "nearest" }); }}>{nameOf(tree.shown(l))}</button>
        {/each}
      </div>
    {/if}
    <div
      class={["stage", { still: still || pulled }]}
      role="group"
      aria-label="The page"
      bind:this={box}
      {@attach room}
      {@attach stands}
      onscroll={() => (slide = Math.round(box!.scrollLeft / Math.max(1, W)))}
      onscrollcapture={(e) => e.target !== box && scrolled.set(e.target as Element, (e.target as Element).scrollTop)}
      {onfocusin}
      {@attach target(over)}
    >
      {#if W && !page.root && !drag.held}<Empty {page} />{/if}
      {#if W}
        <Thread rects={filled ? {} : laid.at} />
        {#each all as l (l.id)}<Sheet leaf={l} at={at(l.id)} inert={under(l.id)} />{/each}
        {#if !filled}
          <Borders {page} {laid} {cover} bind:pulled />
        {/if}
      {/if}
    </div>
  </div>
</Around>

<style>
  .tidy { display: grid; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); min-height: 0; }
  .stage { grid-row: 2; position: relative; overflow: hidden auto; background: var(--col); }

  @media (prefers-reduced-motion: no-preference) {
    .stage:not(.still) > :global([data-leaf]) { transition: transform .32s var(--ease), width .32s var(--ease), height .32s var(--ease), opacity .2s; }
  }
  @media (max-width: 760px) {
    .stage { overflow: auto hidden; scroll-snap-type: x mandatory; scrollbar-width: none; background: var(--bg); }
    .stage > :global([data-leaf]) { transition: none; }
    .strip { zoom: var(--tz); display: flex; overflow: auto; scrollbar-width: none; padding: 0 calc(var(--p) - 10px); background: var(--col); border-bottom: 1px solid var(--line); }
    .strip button { flex: none; height: 44px; padding: 0 10px; border-radius: 0; font-size: 16px; font-weight: 550; color: var(--sub); white-space: nowrap; }
    .strip button:focus-visible { outline-offset: -2px; }
    .strip [aria-selected="true"] { font-weight: 680; color: var(--ink); box-shadow: inset 0 -3px var(--blue); }
  }
</style>
