<script lang="ts">
  import Icon from "../Icon.svelte";
  import Map from "../page/Map.svelte";
  import { pageName } from "../page/sheets.ts";
  import { app, openPage } from "../state.svelte.ts";
  import { pages, shell, visit } from "./shell.svelte.ts";
  import Spaces from "./Spaces.svelte";
  const all = $derived(pages().some((p) => p.id === openPage().id) ? pages() : [...pages(), openPage()]);
  function here(el: HTMLElement) {
    if (app.page) el.querySelector("[aria-current]")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }
</script>

<nav aria-label="Pages">
  <Spaces small />
  <div {@attach here}>
    {#each all as page (page.id)}
      <button aria-current={openPage().id === page.id ? "page" : undefined} onclick={() => visit(page.id)}><Map root={page.root} /><span>{pageName(page)}</span></button>
    {/each}
  </div>
  <button aria-expanded={shell.over} onclick={() => (shell.over = !shell.over)}><Icon of="lines" />Everything</button>
</nav>

<style>
  nav { zoom: var(--tz); grid-row: 4; display: flex; padding: 0 4px env(safe-area-inset-bottom); background: var(--col); border-top: 1px solid var(--line); }
  div { flex: 1; display: flex; overflow: auto; scrollbar-width: none; }
  button { flex: none; height: 58px; min-width: 66px; padding: 7px 10px 0; display: grid; justify-items: center; align-content: start; gap: 5px; font-size: 13px; line-height: 17px; font-weight: 550; color: var(--sub); white-space: nowrap; --map-w: 26px; --map-h: 18px; }
  span { max-width: 132px; overflow: hidden; text-overflow: ellipsis; }
  button :global(.i) { height: 18px; }
  [aria-current] { color: var(--blue); font-weight: 650; --map-dim: .9; }
</style>
