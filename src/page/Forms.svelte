<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { list } from "../registry.svelte.ts";
  import type { Sheet } from "../types.ts";
  import Mini from "./Mini.svelte";
  import { change } from "./open.svelte.ts";
  import { fits, formOf, partOf } from "./sheets.ts";

  /** The same part in every form that suits it. */
  let { sheet, close }: { sheet: Sheet; close: () => void } = $props();
  const narrow = new MediaQuery("max-width: 760px");
  const width = $derived(narrow.current ? Math.floor((innerWidth - 56) / 2) : 156);
  const now = $derived(formOf(sheet)?.id);
  const suggested = $derived(partOf(sheet)?.form);
  // A list can show anything. Of the others, those for parts say what they need.
  const some = $derived(list("form").filter((f) => f.id === now || f.id === "list" || (f.fits && fits(f, sheet.part!))));
</script>

<div class="thumbs">
  {#each some as form (form.id)}
    <button class={{ on: form.id === now }} style:width="{width}px" aria-pressed={form.id === now} aria-label="Show as {form.title}" onclick={() => { close(); change("Another form for", sheet, (s) => void (s.form = form.id)); }}>
      <Mini form={form.id} {sheet} {width} />
      <b>{form.title}</b>
      <small>{[form.id === now && "Shown now", form.id === suggested && "Suggested"].filter(Boolean).join(", ")}</small>
    </button>
  {/each}
</div>

<style>
  .thumbs { display: flex; flex-wrap: wrap; gap: 16px; }
  b { display: block; margin-top: 9px; font-weight: 600; }
  small { display: block; min-height: 17px; font-size: 13px; line-height: 17px; color: var(--sub); }
  button { outline-offset: 5px; }
  button:hover :global(.mini) { box-shadow: 0 0 0 2px var(--sub); }
  .on :global(.mini) { box-shadow: 0 0 0 3px var(--blue); }
  .on b { color: var(--blue); }
  @media (max-width: 760px) { .thumbs { justify-content: space-between; padding: 6px 8px; } }
</style>
