<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { choose } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { date } from "../ui.ts";
  let { sheet, h }: { sheet: Sheet; w: number; h: number } = $props();
  const some = $derived(sheet.part ? notes.of(sheet.part) : notes.all);
</script>

<ul>
  {#each some as n (n.id)}
    <li>
      <button class="row" data-note={n.id} ondblclick={() => run("open", n.id)} onclick={() => choose({ label: n.title, notes: [n.id, ...notes.links(n.id).map((x) => x.id)], from: sheet.id })}>
        <b>{n.title}</b><time>{date(n.date)}</time>
        {#if h > 200}<span>{n.gist || n.start}</span>{/if}
      </button>
    </li>
  {/each}
</ul>

<style>
  ul { overflow: auto; padding: 0 calc(var(--p) - 12px) var(--p); zoom: var(--tz); }
</style>
