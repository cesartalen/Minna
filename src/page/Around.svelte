<script lang="ts">
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import type { Page } from "../types.ts";
  import { besideWidth, opened } from "./open.svelte.ts";
  import Sheet from "./Sheet.svelte";
  import { find } from "./tree.ts";

  /**
   * What lies over a page, around the stage of any layout: the note beside it and, with `fills`, the sheet that fills it.
   * A layout that says `fills` leaves out the leaf `opened().fill` itself.
   */
  let { page, fills = false, children }: { page: Page; fills?: boolean; children: Snippet } = $props();
  const narrow = new MediaQuery("max-width: 760px");
  let w = $state(0);
  let h = $state(0);
  const open = $derived(opened());
  const filled = $derived(fills && open.fill ? find(page.root, open.fill) : undefined);
  const side = $derived(open.wide || narrow.current ? w : besideWidth(w));
</script>

<div class="around" bind:clientWidth={w} bind:clientHeight={h}>
  <div class="under" inert={!!filled || (!!open.beside && side === w)}>{@render children()}</div>
  {#if w}
    {#if filled}{#key filled.id}<Sheet leaf={filled} at={{ x: 0, y: 0, w, h, z: 4 }} />{/key}{/if}
    {#if open.beside}
      <div class="beside">{#key open.beside.id}<Sheet leaf={open.beside} at={{ x: w - side, y: 0, w: side, h, z: 5 }} beside />{/key}</div>
    {/if}
  {/if}
</div>

<style>
  .around { position: relative; min-width: 0; min-height: 0; overflow: clip; }
  .under { height: 100%; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  .beside { position: absolute; left: 0; top: 0; z-index: 5; }
  @media (prefers-reduced-motion: no-preference) {
    .beside { animation: beside .3s var(--ease); }
    @keyframes beside { from { translate: 70px; opacity: 0; } }
  }
</style>
