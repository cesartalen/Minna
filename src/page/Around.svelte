<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Page } from "../types.ts";
  import { besideWidth, narrow, opened } from "./open.svelte.ts";
  import Sheet from "./Sheet.svelte";
  import { find } from "./tree.ts";

  /**
   * What lies over a page, around the stage of any layout: the note beside it and, with `fills`, the sheet that fills it.
   * The note begins at `from`, where no sheet is cut. A layout that says `fills` leaves out the leaf `opened().fill` itself.
   */
  let { page, fills = false, from, children }: { page: Page; fills?: boolean; from?: number; children: Snippet } = $props();
  let w = $state(0);
  let h = $state(0);
  const open = $derived(opened());
  const filled = $derived(fills && open.fill ? find(page.root, open.fill) : undefined);
  const x = $derived(open.wide || narrow.current ? 0 : (from ?? w - besideWidth(w)));
</script>

<div class="around" bind:clientWidth={w} bind:clientHeight={h}>
  <div class="under" inert={!!filled || (!!open.beside && !x)}>{@render children()}</div>
  {#if w}
    {#if filled}{#key filled.id}<Sheet leaf={filled} at={{ x: 0, y: 0, w, h, z: 4 }} />{/key}{/if}
    {#each open.beside ? [open.beside] : [] as leaf (leaf.id)}<Sheet {leaf} at={{ x, y: 0, w: w - x, h, z: 5 }} beside />{/each}
  {/if}
</div>

<style>
  .around { position: relative; min-width: 0; min-height: 0; overflow: clip; }
  .under { height: 100%; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
</style>
