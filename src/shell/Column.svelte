<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { go, openPage, app } from "../state.svelte.ts";
  const made = $derived(app.arrangement.pages.filter((p) => !p.id.includes(":")));
</script>

{#snippet item(id: string, name: string)}
  <button aria-current={openPage().id === id ? "page" : undefined} onclick={() => go(id)}>{name}</button>
{/snippet}

<nav aria-label="Pages and parts">
  <h1>Minna</h1>
  {#each made as p (p.id)}{@render item(p.id, p.name)}{/each}
  <h2>Parts</h2>
  {#each notes.parts as p (p.id)}{@render item(`part:${p.id}`, p.title)}{/each}
  <button class="foot" onclick={() => run("settings")}>Settings</button>
</nav>

<style>
  nav { width: 228px; padding: 14px 12px; display: flex; flex-direction: column; overflow: auto; background: var(--col); border-right: 1px solid var(--line); }
  h1 { padding: 0 8px 20px; font-size: 27px; line-height: 32px; font-weight: 800; letter-spacing: -.055em; }
  h2 { padding: 16px 8px 4px; font-size: 13px; font-weight: 550; color: var(--sub); }
  button { flex: none; height: 36px; padding: 0 8px; font-size: 16px; font-weight: 550; letter-spacing: -.01em; }
  button:hover { background: var(--hover); }
  [aria-current] { background: var(--soft); color: var(--blue); }
  .foot { margin-top: auto; font-size: 14px; color: var(--sub); }
  @media (max-width: 760px) { nav { width: 120px; } }
</style>
