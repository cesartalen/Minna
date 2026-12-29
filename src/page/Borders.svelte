<script lang="ts">
  import { flushSync } from "svelte";
  import { changePage } from "../state.svelte.ts";
  import type { Node, Page } from "../types.ts";
  import { pull } from "./drag.svelte.ts";
  import { formOf, nameOf, sizeOf } from "./sheets.ts";
  import { leaves, setBorder, shown, type Border, type Laid } from "./tree.ts";

  /** The borders of a tidy page. `pulled` is the page while one is pulled. It is committed once, on release. From `cover` on a note lies over them. */
  let { page, laid, cover, pulled = $bindable() }: { page: Page; laid: Laid; cover: number; pulled: Node | null } = $props();
  let sizes = $state.raw<{ x: number; y: number; rows: { names: string[]; now: string | undefined }[] } | null>(null);
  let holds = $state(false);
  let active = $state<string | null>(null);
  const keyOf = (b: Border) => `${b.path.join()}/${b.a}`;

  // What is pulled belongs to the page as it was, so it is let go of when that changes under the hand.
  let letGo: (() => void) | undefined;
  $effect(() => {
    void page.root;
    return () => letGo?.();
  });

  function pullBorder(e: PointerEvent, b: Border) {
    if (e.button) return;
    e.preventDefault();
    const from = page.root!;
    const [start, both] = [b.axis === "x" ? e.clientX : e.clientY, b.px[0] + b.px[1]];
    // Halves and thirds, and lines elsewhere on the page, hold on a little.
    const others = laid.borders.filter((o) => o.axis === b.axis && (o.x !== b.x || o.y !== b.y)).map((o) => o[b.axis] - b.from);
    const stops = [both / 2, both / 3, (both * 2) / 3, ...others];
    active = keyOf(b);
    document.body.style.cursor = b.axis === "x" ? "col-resize" : "row-resize";
    letGo = pull(
      e,
      (now) => {
        const first = b.px[0] + (b.axis === "x" ? now.clientX : now.clientY) - start;
        const stop = stops.find((s) => Math.abs(s - first) < 7);
        holds = stop !== undefined;
        pulled = setBorder(from, b, stop ?? first);
        flushSync();
        sizes = { x: Math.min(now.clientX + 16, innerWidth - 330), y: Math.min(now.clientY + 16, innerHeight - 90), rows: around(b) };
        flushSync();
      },
      (ok) => {
        const to = pulled;
        document.body.style.cursor = "";
        [pulled, sizes, active, holds] = [null, null, null, false];
        if (ok && to) changePage("Pulling a border", (p) => void (p.root = to));
      },
    );
  }
  /** What the sizes are called, for the two sheets on either side of the border. */
  const around = (b: Border) => {
    const kids = b.path.reduce<Node>((n, i) => (n as Exclude<Node, { t: "leaf" }>).kids[i]!, page.root!) as Exclude<Node, { t: "leaf" }>;
    return [b.a, b.b].flatMap((i) => {
      const l = leaves(kids.kids[i]!)[0]!;
      const r = laid.at[l.id]!;
      const names = formOf(shown(l))?.sizes?.map(([name]) => name) ?? [];
      return names.length ? [{ names: [...new Set(names)], now: names[sizeOf(shown(l), r.w, r.h)] }] : [];
    });
  };
  const put = (b: Border, first: number) => changePage("Pulling a border", (p) => void (p.root = setBorder(page.root!, b, first)));
  function onkeydown(e: KeyboardEvent, b: Border) {
    const by = (b.axis === "x" ? { ArrowLeft: -32, ArrowRight: 32 } : { ArrowUp: -32, ArrowDown: 32 })[e.key as "ArrowLeft"];
    if (!by || e.altKey || e.ctrlKey) return;
    e.preventDefault();
    put(b, b.px[0] + by);
  }
</script>

{#each laid.borders as b (keyOf(b))}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class={["border", b.axis, { on: active === keyOf(b), holds: holds && active === keyOf(b) }]}
    role="separator"
    inert={b.x >= cover}
    tabindex="0"
    aria-orientation={b.axis === "x" ? "vertical" : "horizontal"}
    aria-valuenow={Math.round((100 * b.px[0]) / (b.px[0] + b.px[1]))}
    aria-label="Border. Drag, or use the arrow keys"
    style:transform={b.axis === "x" ? `translate(${b.x - 5}px, ${b.y}px)` : `translate(${b.x}px, ${b.y - 5}px)`}
    style:height={b.axis === "x" ? `${b.length}px` : null}
    style:width={b.axis === "y" ? `${b.length}px` : null}
    onpointerdown={(e) => pullBorder(e, b)}
    onkeydown={(e) => onkeydown(e, b)}
    ondblclick={() => put(b, (b.px[0] + b.px[1]) / 2)}
  ></div>
{/each}

{#if sizes?.rows.length}
  <div class="sizes" data-over style:transform="translate({sizes.x}px, {sizes.y}px)">
    {#each sizes.rows as { names, now }, i (i)}
      <p>{#each names as name (name)}<span class={{ now: name === now }}>{name}</span>{/each}</p>
    {/each}
  </div>
{/if}

<style>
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
</style>
