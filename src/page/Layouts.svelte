<script lang="ts">
  import Icon from "../Icon.svelte";
  import { run } from "../registry.svelte.ts";
  import { openPage } from "../state.svelte.ts";
  import Map from "./Map.svelte";
  import { layouts, leaves } from "./tree.ts";

  /** Ready-made layouts for the sheets on the page, as pictures. A piece, so that a menu can show it. */
  const all = $derived(leaves(openPage().root));
</script>

{#if all.length > 1}
  <h2>Lay it out</h2>
  <div class="pad">
    {#each Object.entries(layouts) as [name, make] (name)}
      <button aria-label={name} title={name} onclick={() => run("lay", name)}><Map root={make(all)} /></button>
    {/each}
  </div>
  <button class="mi" onclick={() => run("even")}><Icon of="same" /><span>Make all the same size</span></button>
{/if}
