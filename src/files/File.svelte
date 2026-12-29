<script lang="ts">
  import { get } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import type { Sheet } from "../types.ts";
  import { ending } from "../ui.ts";
  import { files } from "./files.svelte.ts";

  /** A file that a plugin shows, or why it is not shown. */
  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  const id = $derived(sheet.note ?? "");
  const end = $derived(ending(id));
  const there = $derived(files.all.find((f) => f.id === id));
</script>

{#if !get("file", end)}
  <p>No plugin that is on shows {end} files. Turn one on in Settings, with Ctrl and comma. The file is as it was.</p>
{:else if there}
  {#key id}<Slot kind="file" id={end} props={{ file: id, w, h, at: sheet.data }} />{/key}
{:else if files.ready}
  <p>This file is not in your folder now.</p>
{/if}

<style>
  p { zoom: var(--tz); padding: 0 var(--p); color: var(--sub); }
</style>
