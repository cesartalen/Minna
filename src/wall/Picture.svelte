<script lang="ts">
  import { nameOf } from "../page/sheets.ts";
  import type { Sheet } from "../types.ts";
  import { picture } from "../write/links.ts";

  /** A picture in the folder, whole, as large as the sheet lets it be. */
  let { sheet }: { sheet: Sheet } = $props();
  const link = $derived(String((sheet.data as { picture?: string } | undefined)?.picture ?? ""));
</script>

{#key link}<img alt={nameOf(sheet)} hidden {@attach (img) => picture("", `![[${link}]]`, img)} />{/key}
<p>This picture is not in your folder now.</p>

<style>
  img { width: 100%; height: 100%; object-fit: contain; }
  img:not([hidden]) + p { display: none; }
  p { zoom: var(--tz); padding: 0 var(--p); color: var(--sub); animation: late 1s step-end; }
  @keyframes late { from { opacity: 0; } }
</style>
