<script lang="ts">
  import type { Drop } from "./drag.svelte.ts";
  import Map from "./Map.svelte";

  /** What follows the pointer while something is held, and the preview of where it would lie. */
  let { name }: { name: string } = $props();
  let drop = $state.raw<Drop | null>(null);
  let card: HTMLElement;
  let size = [0, 0];
  let last: [number, number] = [0, 0];

  export function show(next: Drop | null) {
    drop = next;
  }
  // Straight to the element: nothing else changes from frame to frame.
  export function move(x: number, y: number) {
    last = [x, y];
    card.style.transform = `translate(${Math.min(x + 14, innerWidth - size[0]! - 8)}px, ${Math.min(y + 14, innerHeight - size[1]! - 8)}px)`;
  }
  $effect(() => {
    void drop;
    size = [card.offsetWidth, card.offsetHeight];
    move(...last);
  });
</script>

<!-- While it lies there, no hand, colour or tooltip below it changes. -->
<div class="cover" data-over></div>
{#if drop?.at}
  {const at = $derived(drop.at)}
  <div class={["slot", { light: drop.light }]} style:transform="translate({at.x}px, {at.y}px)" style:width="{at.w}px" style:height="{at.h}px"></div>
{/if}
<div class="card" bind:this={card} role="status">
  {#if drop?.root}<Map root={drop.root} fresh={drop.fresh} />{/if}
  <p><b>{name}</b>{#if drop?.says}<span>{drop.says}</span>{/if}</p>
</div>

<style>
  .cover { position: fixed; inset: 0; z-index: 58; cursor: grabbing; }
  .card { position: fixed; left: 0; top: 0; z-index: 60; contain: layout style; pointer-events: none; display: flex; align-items: center; gap: 14px; padding: 9px 16px 10px; border-radius: 6px; background: var(--ink); color: var(--bg); box-shadow: 0 14px 30px -6px #0a142860; font-size: 16px; font-weight: 650; white-space: nowrap; --map-w: 44px; --map-h: 32px; --map-fresh: var(--pen); }
  b { display: block; max-width: 240px; overflow: hidden; text-overflow: ellipsis; font-weight: 650; }
  span { display: block; font-size: 14px; line-height: 18px; font-weight: 500; }
  /* Two tones, so that it shows on any sheet. On a strong panel it is light. */
  .slot { position: fixed; left: 0; top: 0; z-index: 59; contain: strict; pointer-events: none; border: 3px solid var(--blue); border-radius: 4px; background: color-mix(in srgb, var(--blue) 14%, transparent); box-shadow: 0 0 0 2px var(--bg), inset 0 0 0 2px var(--bg); transition: transform .13s var(--ease); }
  .light { border-color: #fff; background: #ffffff3d; box-shadow: 0 0 0 2px var(--panel), inset 0 0 0 2px var(--panel); }
</style>
