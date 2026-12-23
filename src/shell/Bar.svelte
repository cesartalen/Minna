<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { list, run } from "../registry.svelte.ts";
  import { choose, openPage, app } from "../state.svelte.ts";
  const page = $derived(openPage());
</script>

<div class="bar">
  <h2>{page.name || notes.part(page.id.slice(5))?.title}</h2>
  {#if app.pick}<button class="tool" onclick={() => choose(null)}>{app.pick.label} <Icon of="close" /></button>{/if}
  <i></i>
  <div class="seg">
    {#each list("look") as look (look.id)}
      <button aria-pressed={app.arrangement.look.id === look.id} onclick={() => run("look", look.id)}>{look.title}</button>
    {/each}
  </div>
  <button class="tool sq" aria-label="Undo" title={app.steps.at(-1)?.say} disabled={!app.steps.length} onclick={() => run("undo")}><Icon of="undo" /></button>
  <button class="tool sq" aria-label="Redo" title={app.undone.at(-1)?.say} disabled={!app.undone.length} onclick={() => run("redo")}><Icon of="redo" /></button>
</div>

<style>
  .bar { height: 60px; display: flex; align-items: center; gap: 4px; padding: 0 14px 0 var(--p); border-bottom: 1px solid var(--line); }
  h2 { margin-right: 12px; font: 900 33px/38px Head, "Arial Narrow", sans-serif; white-space: nowrap; }
  i { flex: 1; }
</style>
