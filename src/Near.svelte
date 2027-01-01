<script module lang="ts">
  import { placed } from "./registry.svelte.ts";
  import type { Place } from "./types.ts";

  interface Near { at: Place; title: string; arg: unknown; from: { x: number; y: number; el: HTMLElement } }
  let now = $state.raw<Near | null>(null);

  /** What plugins offer for what was pressed with the right button, or the menu key. Without any there is no menu. */
  export function near(e: MouseEvent, at: Place, title: string, arg: unknown) {
    if (!placed(at).length) return;
    e.preventDefault();
    now = { at, title, arg, from: { x: e.clientX, y: e.clientY, el: document.activeElement as HTMLElement } };
  }
</script>

<script lang="ts">
  import Menu from "./Menu.svelte";
  import { notes } from "./notes.svelte.ts";

  /** A note that stands anywhere outside a text. A plugin that has a menu of its own there has prevented this one. */
  function oncontextmenu(e: MouseEvent) {
    if (e.defaultPrevented || (e as PointerEvent).pointerType === "touch") return; // a finger that rests there pulls it
    const note = notes.get((e.target as Element).closest<HTMLElement>("[data-note]")?.dataset.note ?? "");
    if (note) near(e, "list", note.title, note.id);
  }
</script>

<svelte:document {oncontextmenu} />

<!-- Each is its own: the one before tells that it is closed when the next is open already. -->
{#each now ? [now] : [] as own (own)}
  <Menu title="More for {own.title}" from={own.from} bind:open={() => true, () => now === own && (now = null)}>
    {#snippet children(_, line)}
      <h2>{own.title}</h2>
      {#each placed(own.at) as c (c.id)}{@render line("none", c.title, () => c.run(own.arg))}{/each}
    {/snippet}
  </Menu>
{/each}
