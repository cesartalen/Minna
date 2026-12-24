<script lang="ts">
  import Icon from "../Icon.svelte";
  import Menu from "../Menu.svelte";
  import { target, type Drop, type Held, type Over } from "../page/drag.svelte.ts";
  import Map from "../page/Map.svelte";
  import { pageName } from "../page/sheets.ts";
  import { app, openPage } from "../state.svelte.ts";
  import type { Page, Part } from "../types.ts";
  import { duplicate, move, pages, put, remove, rename, send, visit } from "./shell.svelte.ts";

  /** A page or a part in the column. `id` is the id of its page. */
  let { id, name, at, of, page, part }: { id: string; name: string; at: number; of: number; page?: Page; part?: Part } = $props();
  const here = $derived(app.page === id);
  const token = $derived(page ? `page:${id}` : id);
  let naming = $state(false);
  let li: HTMLLIElement;

  function done(e: Event & { currentTarget: HTMLInputElement }) {
    if (!naming) return;
    naming = false;
    if (e.currentTarget.value.trim() !== name) rename(id, e.currentTarget.value);
  }
  function onkeydown(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    if (e.key === "Escape") e.currentTarget.value = name;
    done(e);
    requestAnimationFrame(() => li.querySelector("button")?.focus());
  }
  /** Its own kind is put in order. Anything else goes to the page; a page in the middle of another copies its sheets there. */
  let last: { held: Held; way: string; drop: Drop | null } | undefined;
  const over: Over = (_, y, held) => {
    const r = li.getBoundingClientRect();
    const where = (y - r.top) / r.height;
    const kin = held.what.startsWith(page ? "page:" : "part:");
    const way = page && held.root && (!kin || (where > 0.28 && where < 0.72)) ? "into" : where < 0.5 ? "above" : "below";
    if (last?.held !== held || last.way !== way) last = { held, way, drop: dropAt(way, held, kin, r) };
    return last.drop;
  };
  function dropAt(way: string, held: Held, kin: boolean, r: DOMRect): Drop | null {
    if (held.what === token) return null;
    if (way === "into") {
      const moved = !!held.from && !held.what.startsWith("part:");
      if (here && !kin) return null;
      return {
        says: kin ? `copies its sheets to ${name}, and stays` : moved ? `moves to ${name}` : `goes to ${name}`,
        at: { x: r.x, y: r.y, w: r.width, h: r.height },
        drop: () => send(id, held.root!, moved),
      };
    }
    if (!kin) return null;
    const after = way === "below";
    return { says: `${way} ${name}`, at: { x: r.x + 4, y: (after ? r.bottom : r.top) - 2, w: r.width - 8, h: 4 }, drop: () => void move(held.what.replace("page:", ""), at + (after ? 1 : 0)) };
  }
</script>

<li class={{ here }} bind:this={li} {@attach target(over)}>
  {#if naming}
    <input value={name} aria-label="Name" autocomplete="off" spellcheck="false" onblur={done} {onkeydown} {@attach (el) => el.select()} />
  {:else}
    <button data-drag={token} aria-current={here ? "page" : undefined} onclick={() => visit(id)} ondblclick={() => (naming = true)}>
      {#if page}<Map root={page.root} />{/if}<b>{name}</b>
    </button>
    <Menu title="More for {name}" kind="sq">
      {#snippet button()}<Icon of="dots" />{/snippet}
      {#snippet children(close)}
        {#if part && !here}<button class="mi" onclick={() => { close(); put(id); }}><Icon of="plus" /><span>Put on {pageName(openPage())}</span></button>{/if}
        <button class="mi" onclick={() => { close(); naming = true; }}><Icon of="pen" /><span>Rename</span></button>
        {#if at}<button class="mi" onclick={() => { close(); move(id, at - 1); }}><Icon of="up" /><span>Move up</span></button>{/if}
        {#if at < of - 1}<button class="mi" onclick={() => { close(); move(id, at + 2); }}><Icon of="down" /><span>Move down</span></button>{/if}
        {#if page}<button class="mi" onclick={() => { close(); duplicate(page); }}><Icon of="copy" /><span>Make a copy</span></button>{/if}
        {#if page && pages().length > 1}
          <hr /><button class="mi del" onclick={() => { close(); remove(page); }}><Icon of="close" /><span>Remove this page</span></button>
        {:else if part?.about}
          <hr /><button class="mi del" onclick={() => { close(); remove(part); }}><Icon of="close" /><span>Remove this part</span></button>
        {/if}
      {/snippet}
    </Menu>
  {/if}
</li>

<style>
  li { position: relative; display: flex; align-items: center; border-radius: 5px; }
  li > button { flex: 1; min-width: 0; display: flex; align-items: center; gap: 11px; height: 36px; padding: 0 8px; font-size: 16px; font-weight: 550; letter-spacing: -.01em; touch-action: pan-y; }
  b { font-weight: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  input { flex: 1; min-width: 0; height: 36px; padding: 0 8px; font-size: 16px; font-weight: 550; letter-spacing: -.01em; background: var(--bg); outline: 2px solid var(--blue); outline-offset: -2px; }
  li:hover { background: var(--hover); }
  .here, .here:hover { background: var(--soft); color: var(--blue); }
  .here > button { font-weight: 680; --map-dim: .85; }
  li > :global(.tool) { opacity: 0; color: var(--sub); }
  li:hover > :global(.tool), li > :global(.tool:is(:focus-visible, [aria-expanded="true"])) { opacity: 1; }
  @media (hover: none) { li > :global(.tool) { opacity: 1; } }
  @media (min-width: 761px) and (hover: hover) { li:not(:hover, :focus-within) > :global(.tool) { width: 0; } }
  @media (max-width: 760px) {
    li > button, input { height: 46px; font-size: 18px; }
    li > :global(.tool) { opacity: 1; width: 44px; height: 44px; }
  }
</style>
