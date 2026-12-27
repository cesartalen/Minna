<script lang="ts">
  import Icon from "../Icon.svelte";
  import Menu from "../Menu.svelte";
  import { run } from "../registry.svelte.ts";
  import { app, FIRST, spaceOf } from "../state.svelte.ts";
  import Name from "./Name.svelte";
  import { shell } from "./shell.svelte.ts";
  import Tile from "./Tile.svelte";

  /** Which space is open, and the way to the others. `small`: outside the column, where there is little room. Nothing while there are none. */
  let { small = false }: { small?: boolean } = $props();
  const now = $derived(spaceOf(app.arrangement));
  $effect(() => {
    if (small) return;
    shell.tells = true;
    return () => (shell.tells = false);
  });
</script>

{#if now}
  <div class={{ small }}>
    <Menu title="{now.name}, change space">
      {#snippet button()}{#if small}<i></i><span>{now.name}</span>{:else}<Name name={now.name} /><Icon of="down" />{/if}{/snippet}
      {#snippet children(close, line)}
        <div class="all" role="group" aria-label="Spaces">
          {#each app.arrangement.spaces as s, i (s.id)}
            <Tile look={s.look ?? app.look} title={s.name} tinted={s.id !== FIRST} more={i < 9 && !shell.phone ? `Ctrl ${i + 1}` : ""} on={s === now} onclick={() => { close(); run("space", s.id); }} />
          {/each}
        </div>
        {@render line("pen", `Change ${now.name}`, () => run("this-space"))}
        {@render line("plus", "New space", () => run("new-space"))}
      {/snippet}
    </Menu>
  </div>
{/if}

<style>
  div { min-width: 0; margin-left: -8px; }
  div > :global(.tool) { max-width: 100%; height: 40px; padding: 0 8px; }
  .small { flex: none; margin: 0 8px 0 0; }
  .small > :global(.tool) { font-weight: 600; }
  i { flex: none; width: 14px; height: 14px; border-radius: 4px; background: var(--panel); }
  span { max-width: 132px; overflow: hidden; text-overflow: ellipsis; }
  .all { margin: 0; display: grid; gap: 6px; padding: 4px 4px 8px; }
  .all > :global(button) { height: 48px; }
  /* Among the pages along the bottom, and like them. */
  @media (max-width: 760px) {
    .small { margin: 0; border-right: 1px solid var(--line); }
    .small > :global(.tool) { display: grid; align-content: start; justify-items: center; gap: 5px; height: 58px; padding: 7px 10px 0; font-size: 13px; line-height: 17px; }
    i { width: 26px; height: 18px; }
    span { max-width: 76px; }
  }
</style>
