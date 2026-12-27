<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import type { Page } from "../types.ts";
  import Mini from "./Mini.svelte";
  import { put } from "./open.svelte.ts";
  import { formOf } from "./sheets.ts";

  let { page }: { page: Page } = $props();
</script>

<div class="empty">
  <h2>What goes on {page.name && page.name !== "New page" ? `“${page.name}”` : "this page"}?</h2>
  <p>Drag anything here from the column, or choose something to begin with. {page.layout === "free" ? "It lies where you put it. Double click anywhere to write a note." : "You can divide the page as often as you like."}</p>
  <div class="thumbs">
    {#each notes.here.length ? notes.here : notes.parts as part (part.id)}
      {const sheet = $derived({ id: part.id, part: part.id })}
      <button aria-label="Put {part.title} here" data-drag="part:{part.id}" onclick={() => put(`part:${part.id}`)}>
        <Mini form={formOf(sheet)?.id ?? "list"} {sheet} width={196} />
        <b>{part.title}</b>
      </button>
    {/each}
  </div>
</div>

<style>
  .empty { max-width: 1120px; margin: 0 auto; padding: clamp(28px, 9vh, 96px) var(--p) 40px; }
  h2 { margin-bottom: 14px; font-size: clamp(32px, 4.4vw, 54px); line-height: 1.04; font-weight: 700; letter-spacing: -.045em; text-wrap: balance; }
  p { max-width: 52ch; font-size: 17px; line-height: 26px; color: var(--sub); }
  .thumbs { display: flex; flex-wrap: wrap; gap: 24px; margin-top: 30px; }
  b { display: block; margin-top: 9px; font-weight: 600; }
  button { outline-offset: 5px; }
  button:hover :global(.mini) { box-shadow: 0 0 0 2px var(--sub); }
</style>
