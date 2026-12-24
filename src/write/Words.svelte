<script lang="ts">
  import type { Range } from "../core.ts";
  import { marked } from "../ui.ts";
  /** A text with the words that only it has: new ones, or old ones that are gone. */
  let { text, only = [], old = false }: { text: string; only?: Range[]; old?: boolean } = $props();
</script>

<p>{#each marked(text, only) as run}{#if run.on}<svelte:element this={old ? "del" : "ins"}>{run.text}</svelte:element>{:else}{run.text}{/if}{/each}</p>

<style>
  p { white-space: pre-line; overflow-wrap: anywhere; text-wrap: pretty; }
  ins { text-decoration: none; background: var(--soft); font-weight: 550; box-decoration-break: clone; }
  del { color: var(--del); }
</style>
