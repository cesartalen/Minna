<script lang="ts">
  import { flushSync, tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { app, changePage, remember, say } from "../state.svelte.ts";
  import type { Leaf, Node, Page, Pick } from "../types.ts";
  import Around from "./Around.svelte";
  import { drag, pull, target, type Drop, type Held } from "./drag.svelte.ts";
  import Empty from "./Empty.svelte";
  import Icon from "../Icon.svelte";
  import { besideWidth, focus, frame, opened, stage, undoing } from "./open.svelte.ts";
  import Sheet from "./Sheet.svelte";
  import { belonging, formOf, head, itself, least, nameOf, sizeOf } from "./sheets.ts";
  import Thread from "./Thread.svelte";
  import * as tree from "./tree.ts";
  import type { Border, Laid, Rect, Spot } from "./tree.ts";

  let { page }: { page: Page } = $props();
  const narrow = new MediaQuery("max-width: 760px");
  let W = $state(0);
  let H = $state(0);
  let box = $state<HTMLElement>();

  /** The page while a border is pulled. It is committed once, on release. */
  let pulled = $state.raw<Node | null>(null);
  /** A sheet just let go of glides from there. */
  let landing = $state.raw<{ id: string; at: Rect } | null>(null);
  /** Nothing glides while a border or the window is pulled. */
  let still = $state(true);
  const root = $derived(pulled ?? page.root);
  const all = $derived(tree.leaves(root));
  const open = $derived(opened());
  const filled = $derived(open.fill ? tree.find(root, open.fill) : undefined);

  // ---------------------------------------------------------------- where everything lies

  const empty = (l: Leaf, pick: Pick) => !stage.answering.has(l.id) && !itself(tree.shown(l), pick) && belonging(tree.shown(l), pick)?.length === 0;
  /** With "Only these": the sheets without any of them, unless that is all. */
  const shut = $derived.by(() => {
    const { pick } = app;
    const some = pick?.only ? all.filter((l) => tree.shown(l).id !== pick.from && empty(l, pick)) : [];
    return some.length && some.length < all.length ? new Set(some.map((l) => l.id)) : undefined;
  });
  const lay = (w: number): Laid => (shut ? tree.layout(tree.aside(root!, shut), w, H, least, { ids: shut, head: head() }) : tree.layout(root, w, H, least));
  /** Whether every sheet is only narrower, in the same place and in the same size of its form. */
  const comfortable = (less: Laid, full: Laid) =>
    less.h === full.h &&
    all.every((l) => {
      const [a, b] = [less.at[l.id]!, full.at[l.id]!];
      const size = sizeOf(tree.shown(l), a.w, a.h);
      return a.y === b.y && a.h === b.h && size >= 0 && size === sizeOf(tree.shown(l), b.w, b.h);
    });
  const laid = $derived.by((): Laid => {
    if (narrow.current) return { at: Object.fromEntries(all.map((l, i) => [l.id, { x: i * W, y: 0, w: W, h: H }])), borders: [], w: W, h: H };
    const full = lay(W);
    if (!open.beside || open.wide) return full;
    // Not comfortable: the note lies over the right part of the page, which stays as it is.
    const less = lay(W - besideWidth(W));
    return comfortable(less, full) ? less : full;
  });
  const at = (id: string): Rect & { z?: number } =>
    landing?.id === id ? { ...landing.at, z: 1 } : filled?.id === id && !narrow.current ? { x: 0, y: box?.scrollTop ?? 0, w: W, h: H, z: 2 } : laid.at[id]!;

  $effect.pre(() => {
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

  const sides = { left: "to the left of", right: "to the right of", top: "above", bottom: "below" };
  const edges = { left: "along the whole left side", right: "along the whole right side", top: "across the top", bottom: "across the bottom" };

  /** Which side of what. The heading of a sheet means together, the middle means change places. null: it stays. */
  function spot(x: number, y: number, held: Held): Spot | null {
    if (!page.root) return { at: "all" };
    const whole = held.from && !held.sheet;
    const near = (list: [tree.Side, number][]) => list.sort((a, b) => a[1] - b[1])[0]!;
    const [edge, far] = near([["left", x], ["right", laid.w - x], ["top", y], ["bottom", H - y]]);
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
  /** Where the preview lies on the page. */
  function preview({ id, at: where }: Spot): Rect {
    const r = id ? at(id) : { x: 0, y: box!.scrollTop, w: laid.w, h: H };
    const part = id ? 0.5 : 0.34;
    if (where === "with") return { ...r, h: head() + 2 };
    if (where === "left") return { ...r, w: r.w * part };
    if (where === "right") return { ...r, x: r.x + r.w * (1 - part), w: r.w * part };
    if (where === "top") return { ...r, h: r.h * part };
    if (where === "bottom") return { ...r, y: r.y + r.h * (1 - part), h: r.h * part };
    return r;
  }
  function says({ id, at: where }: Spot, held: Held) {
    const to = id && nameOf(tree.shown(tree.find(page.root, id)!));
    const place =
      where === "all" ? "fills the page" : where === "swap" ? `changes places with ${to}` : where === "with" ? `shares a place with ${to}` : id ? `${sides[where]} ${to}` : edges[where];
    if (held.what.startsWith("page:")) {
      const n = tree.leaves(held.root).length;
      return `${n > 1 ? `copies of ${n} sheets` : "a copy of its sheet"}, ${where === "all" ? "on the whole page" : place}`;
    }
    return held.from && /^(part|note|find|form):/.test(held.what) && where !== "with" ? `moves ${place}` : place;
  }

  let last: { key: string; held: Held; drop: Drop | null } | undefined;
  function over(x: number, y: number, held: Held): Drop | null {
    if (narrow.current) return null;
    const zero = box!.getBoundingClientRect();
    [x, y] = [x - zero.left, y - zero.top];
    // What lies over the page is not the page.
    if (open.beside && (open.wide || x > W - besideWidth(W))) return null;
    if (!held.root) return (last?.held === held ? last : (last = { key: "", held, drop: { says: held.what.startsWith("page:") ? "All of it is here already" : "" } })).drop;
    // A long page rolls along near its ends.
    if (laid.h > H + 4) box!.scrollTop += y < 40 ? -9 : y > H - 40 ? 9 : 0;
    const to = spot(x, y, held);
    const key = JSON.stringify([to, box!.scrollTop]);
    if (last?.key === key && last.held === held) return last.drop;
    last = { key, held, drop: to && dropAt(to, held) };
    return last.drop;
  }
  function dropAt(to: Spot, held: Held): Drop {
    const load = { root: held.root!, from: held.from, sheet: held.sheet };
    const r = preview(to);
    const zero = box!.getBoundingClientRect();
    const top = Math.max(0, r.y - box!.scrollTop);
    return {
      says: says(to, held),
      at: { x: zero.left + r.x, y: zero.top + top, w: r.w, h: Math.min(H, r.y - box!.scrollTop + r.h) - top },
      root: to.at === "with" || to.at === "swap" ? undefined : tree.land(page.root, load, to),
      fresh: tree.leaves(held.root).map((l) => l.id),
      light: !!to.id && !!frame(to.id)?.querySelector("[data-panel]"),
      drop() {
        const id = to.at === "with" ? to.id! : tree.leaves(held.root)[0]!.id;
        if (held.from === id && to.at !== "with") {
          still = true;
          landing = { id, at: r };
          flushSync();
          frame(id)?.getBoundingClientRect();
          still = false;
          landing = null;
        }
        if (open.fill || open.beside?.id === id) remember("open", null);
        changePage(`${held.from ? "Moving" : "Adding"} ${held.name}`, (p) => void (p.root = tree.land(p.root, load, to)));
        if (held.what.startsWith("page:")) say(`Copied from ${held.name}. That page is as it was.`, undoing);
        void focus(id);
      },
    };
  }

  // ---------------------------------------------------------------- borders

  let sizes = $state.raw<{ x: number; y: number; rows: { names: string[]; now: string | undefined }[] } | null>(null);
  let holds = $state(false);
  let active = $state<string | null>(null);
  const keyOf = (b: Border) => `${b.path.join()}/${b.a}`;

  function pullBorder(e: PointerEvent, b: Border) {
    if (e.button) return;
    e.preventDefault();
    const from = page.root!;
    const [start, both] = [b.axis === "x" ? e.clientX : e.clientY, b.px[0] + b.px[1]];
    // Halves and thirds, and lines elsewhere on the page, hold on a little.
    const others = laid.borders.filter((o) => o.axis === b.axis && (o.x !== b.x || o.y !== b.y)).map((o) => o[b.axis] - b.from);
    const stops = [both / 2, both / 3, (both * 2) / 3, ...others];
    active = keyOf(b);
    still = true;
    document.body.style.cursor = b.axis === "x" ? "col-resize" : "row-resize";
    pull(
      e,
      (now) => {
        const first = b.px[0] + (b.axis === "x" ? now.clientX : now.clientY) - start;
        const stop = stops.find((s) => Math.abs(s - first) < 7);
        holds = stop !== undefined;
        pulled = tree.setBorder(from, b, stop ?? first);
        sizes = { x: Math.min(now.clientX + 16, innerWidth - 330), y: Math.min(now.clientY + 16, innerHeight - 90), rows: around(b) };
        flushSync();
      },
      (ok) => {
        const to = pulled;
        document.body.style.cursor = "";
        [pulled, sizes, active, holds] = [null, null, null, false];
        if (ok && to) changePage("Pulling a border", (p) => void (p.root = to));
        void tick().then(() => (still = false));
      },
    );
  }
  /** What the sizes are called, for the two sheets on either side of the border. */
  const around = (b: Border) => {
    const kids = b.path.reduce<Node>((n, i) => (n as Exclude<Node, { t: "leaf" }>).kids[i]!, root!) as Exclude<Node, { t: "leaf" }>;
    return [b.a, b.b].flatMap((i) => {
      const l = tree.leaves(kids.kids[i]!)[0]!;
      const r = laid.at[l.id]!;
      const names = formOf(tree.shown(l))?.sizes?.map(([name]) => name) ?? [];
      return names.length ? [{ names: [...new Set(names)], now: names[sizeOf(tree.shown(l), r.w, r.h)] }] : [];
    });
  };
  const put = (b: Border, first: number) => changePage("Pulling a border", (p) => void (p.root = tree.setBorder(page.root!, b, first)));
  function keyBorder(e: KeyboardEvent, b: Border) {
    const by = (b.axis === "x" ? { ArrowLeft: -32, ArrowRight: 32 } : { ArrowUp: -32, ArrowDown: 32 })[e.key as "ArrowLeft"];
    if (!by || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    put(b, b.px[0] + by);
  }

  // ---------------------------------------------------------------- one at a time, on a phone

  let slide = $state(0);
  const now = $derived(all[Math.min(slide, all.length - 1)]);
  const goTo = (i: number, smooth = true) => box?.scrollTo({ left: i * W, behavior: smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
  $effect(() => {
    const i = all.findIndex((l) => l.id === stage.flash);
    if (narrow.current && i >= 0) untrack(() => goTo(i, false));
  });
</script>

<Around {page}>
  <div class="tidy">
    {#if narrow.current && all.length > 1}
      <div class="strip" role="tablist" aria-label="Sheets on this page">
        {#each all as l, i (l.id)}
          <button role="tab" aria-selected={l === now} onclick={() => goTo(i)} {@attach (el) => { if (l === now) el.scrollIntoView({ block: "nearest", inline: "nearest" }); }}>{nameOf(tree.shown(l))}</button>
        {/each}
      </div>
    {/if}
    <div
      class={["stage", { still }]}
      role="group"
      aria-label="The page"
      bind:this={box}
      bind:clientWidth={W}
      bind:clientHeight={H}
      onscroll={() => (slide = Math.round(box!.scrollLeft / Math.max(1, W)))}
      onscrollcapture={(e) => e.target !== box && scrolled.set(e.target as Element, (e.target as Element).scrollTop)}
      {@attach target(over)}
    >
      {#if W && !page.root && !drag.held}<Empty {page} />{/if}
      {#if W}
        <Thread rects={laid.at} />
        {#each all as l (l.id)}<Sheet leaf={l} at={at(l.id)} />{/each}
        {#if !filled}
          {#each laid.borders as b (keyOf(b))}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
            <div
              class={["border", b.axis, { on: active === keyOf(b), holds: holds && active === keyOf(b) }]}
              role="separator"
              tabindex="0"
              aria-orientation={b.axis === "x" ? "vertical" : "horizontal"}
              aria-valuenow={Math.round((100 * b.px[0]) / (b.px[0] + b.px[1]))}
              aria-label="Border. Drag, or use the arrow keys"
              style:transform={b.axis === "x" ? `translate(${b.x - 5}px, ${b.y}px)` : `translate(${b.x}px, ${b.y - 5}px)`}
              style:height={b.axis === "x" ? `${b.length}px` : null}
              style:width={b.axis === "y" ? `${b.length}px` : null}
              onpointerdown={(e) => pullBorder(e, b)}
              onkeydown={(e) => keyBorder(e, b)}
              ondblclick={() => put(b, (b.px[0] + b.px[1]) / 2)}
            ></div>
          {/each}
        {/if}
      {/if}
    </div>
  </div>
</Around>

{#if sizes?.rows.length}
  <div class="sizes" style:transform="translate({sizes.x}px, {sizes.y}px)">
    {#each sizes.rows as { names, now }, i (i)}
      <p>{#each names as name (name)}<span class={{ now: name === now }}>{name}</span>{/each}</p>
    {/each}
  </div>
{/if}

<style>
  .tidy { display: grid; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); min-height: 0; }
  .stage { grid-row: 2; position: relative; overflow: hidden auto; background: var(--col); scrollbar-width: thin; }
  .border { position: absolute; left: 0; top: 0; z-index: 3; touch-action: none; }
  .x { width: 11px; cursor: col-resize; }
  .y { height: 11px; cursor: row-resize; }
  .border::after { content: ""; position: absolute; inset: 4px 0; background: var(--blue); opacity: 0; transition: opacity .12s; }
  .x::after { inset: 0 4px; }
  .border:is(:hover, :focus-visible, .on)::after { opacity: 1; }
  .border:focus-visible { outline: 0; }
  .holds::after { box-shadow: 0 0 0 2px var(--pen); }

  .sizes { position: fixed; left: 0; top: 0; z-index: 60; pointer-events: none; padding: 9px 16px 10px; border-radius: 6px; background: var(--ink); color: var(--bg); box-shadow: 0 14px 30px -6px #0a142860; font-size: 14px; font-weight: 500; white-space: nowrap; }
  .sizes p { display: flex; gap: 12px; line-height: 24px; }
  .now { font-weight: 800; text-decoration: underline 2px; text-underline-offset: 4px; }

  @media (prefers-reduced-motion: no-preference) {
    .stage:not(.still) > :global([data-leaf]) { transition: transform .32s var(--ease), width .32s var(--ease), height .32s var(--ease), opacity .2s; }
  }
  @media (max-width: 760px) {
    .stage { overflow: auto hidden; scroll-snap-type: x mandatory; scrollbar-width: none; background: var(--bg); }
    .stage > :global([data-leaf]) { transition: none; }
    .strip { display: flex; overflow: auto; scrollbar-width: none; padding: 0 calc(var(--p) - 10px); background: var(--col); border-bottom: 1px solid var(--line); }
    .strip button { flex: none; height: 44px; padding: 0 10px; border-radius: 0; font-size: 16px; font-weight: 550; color: var(--sub); white-space: nowrap; }
    .strip button:focus-visible { outline-offset: -2px; }
    .strip [aria-selected="true"] { font-weight: 680; color: var(--ink); box-shadow: inset 0 -3px var(--blue); }
  }
</style>
