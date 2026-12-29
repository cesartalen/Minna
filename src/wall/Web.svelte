<script lang="ts">
  import type { Sheet } from "../types.ts";
  import { web } from "../write/html.ts";

  /** A page on the web as a card: its address, and nothing is fetched. A plugin that shows pages can add a form with the same id. */
  let { sheet }: { sheet: Sheet } = $props();
  const to = $derived(web(String((sheet.data as { address?: string } | undefined)?.address ?? "")));
  const { host = "", pathname = "", search = "" } = $derived(to ? new URL(to) : ({} as Partial<URL>));
</script>

{#if to}
  <!-- The core sees the press itself, and opens the browser. -->
  <a href={to} title="Open {to} in your browser" onclick={(e) => e.preventDefault()}><b>{host.replace(/^www\./, "")}</b><span>{(pathname + search).replace(/^\/$/, "")}</span></a>
{:else}<p>This address cannot be opened.</p>{/if}

<style>
  a, p { zoom: var(--tz); display: block; height: 100%; padding: 2px var(--p) 0; overflow: hidden; color: var(--sub); overflow-wrap: anywhere; }
  b { display: block; font-size: 20px; line-height: 26px; font-weight: 650; letter-spacing: -.02em; color: var(--blue); }
  a:hover b { text-decoration: underline; }
  span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
</style>
