<script lang="ts">
  import { arrows } from "../arrows.ts";
  import Icon from "../Icon.svelte";
  import Menu from "../Menu.svelte";
  import { changes, notes } from "../notes.svelte.ts";
  import Map from "../page/Map.svelte";
  import { offers } from "../page/offers.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { app, remember, spaceOf } from "../state.svelte.ts";
  import Find from "./Find.svelte";
  import Item from "./Item.svelte";
  import Name from "./Name.svelte";
  import { asides, asks, pages, shell, visit } from "./shell.svelte.ts";
  import Spaces from "./Spaces.svelte";
  import Topic from "./Topic.svelte";

  const shows = $derived(shell.phone ? shell.over || shell.finding : app.arrangement.column || shell.finding);
  const own = $derived(spaceOf(app.arrangement)?.parts);
  /** How many of the parts belong here. The others are in no space. */
  const held = $derived(own ? notes.here.filter((p) => own.includes(p.id)).length : notes.here.length);
  /** The part that has what lies in the inbox. Always there, or a note that is kept there from another space would be nowhere to be seen. */
  const inbox = $derived(notes.partOf({ folder: "inbox" }));
  /** What was done outside Minna since one last looked. */
  const newest = $derived(changes.all[0]?.id);
  const unseen = $derived(newest && newest !== app.remembered.night);
  $effect(() => {
    if (unseen && app.page === "form:night") remember("night", newest!);
  });
  $effect(() => {
    shell.column = true;
    return () => void (shell.column = false);
  });
  // So that the list is right from the first moment of the next start.
  $effect(() => {
    const now = asks();
    if (now !== undefined && now !== !!app.remembered.asks) remember("asks", now || null);
  });
</script>

<aside class={{ finding: shell.finding }} data-over hidden={!shows}>
  <header>
    {#if app.arrangement.spaces}<Spaces />{:else}<Name />{/if}
    <button class="tool sq" title="Hide this column" aria-label="Hide this column" onclick={() => (shell.phone ? (shell.over = false) : run("column"))}><Icon of="column" /></button>
  </header>
  <Find />
  {#if !shell.finding}
    <nav aria-label="Pages and parts">
      <div class="head">
        <h2 id="pages">Pages</h2>
        <Menu title="New page" kind="sq">{#snippet button()}<Icon of="plus" />{/snippet}{#snippet children(close)}<Topic page {close} />{/snippet}</Menu>
      </div>
      <ul aria-labelledby="pages" {@attach arrows}>
        {#each pages() as page, i (page.id)}<Item id={page.id} name={page.name} {page} at={i} of={pages().length} />{/each}
        {#each offers.list as { page }, i (page.id)}
          {#if !i}<li class="none">Suggested by an agent</li>{/if}
          <li><button class="offer" aria-current={app.page === page.id ? "page" : undefined} onclick={() => visit(page.id)}><Map root={page.root} /><b>{page.name}</b></button></li>
        {/each}
      </ul>
      <div class="head">
        <h2 id="parts">Parts</h2>
        <Menu title="New part" kind="sq">{#snippet button()}<Icon of="plus" />{/snippet}{#snippet children(close)}<Topic {close} />{/snippet}</Menu>
      </div>
      <ul aria-labelledby="parts" {@attach arrows}>
        {#each notes.here as part, i (part.id)}
          {#if i === held}<li class="none">In no space yet</li>{/if}
          <Item id="part:{part.id}" name={part.title} {part} at={i} from={i < held ? 0 : held} of={i < held ? held : notes.here.length} />
        {/each}
        {#if inbox && !notes.here.includes(inbox)}
          <li class="none">Your inbox is in</li>
          <Item id="part:{inbox.id}" name={inbox.title} part={inbox} at={notes.here.length} from={notes.here.length} of={notes.here.length + 1} />
        {/if}
      </ul>
      <div class="foot" role="group" aria-label="Other things" {@attach arrows}>
        {#each asides() as { id, title, waits } (id)}
          {const sign = $derived(id === "night" ? unseen && "new" : waits?.())}
          <button data-drag="form:{id}" aria-current={app.page === `form:${id}` ? "page" : undefined} onclick={() => visit(`form:${id}`)} title={sign ? `${title}: ${sign}` : undefined}>{title}{#if sign}<small aria-hidden="true">{sign}</small>{/if}</button>
        {/each}
        <button aria-expanded={shell.yours} onclick={() => run("yours")}>Make it yours</button>
        {#if !app.arrangement.spaces}<button onclick={() => run("new-space")}>New space</button>{/if}
        <button onclick={() => run("settings")}>Settings</button>
        {#if !shell.phone}<button onclick={() => run("agent")}>Let an agent help</button>{/if}
        <button onclick={() => run("help")}>How this works</button>
      </div>
    </nav>
  {/if}
</aside>

<style>
  aside { --ui: 1; zoom: var(--tz); width: 228px; display: flex; flex-direction: column; min-height: 0; overflow: hidden; background: var(--col); border-right: 1px solid var(--line); }
  aside.finding { width: min(344px, 45vw / var(--tz)); }
  header { flex: none; display: flex; align-items: center; justify-content: space-between; height: 60px; padding: 0 12px 0 20px; }
  header > .tool { color: var(--sub); }
  .none { padding: 12px 8px 4px; font-size: 13px; color: var(--sub); }
  .offer { width: 100%; display: flex; align-items: center; gap: 11px; height: 36px; padding: 0 8px; border-radius: 5px; font-size: 16px; color: var(--sub); }
  .offer b { font-weight: 550; letter-spacing: -.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .offer:hover { background: var(--hover); }
  .offer[aria-current] { background: var(--soft); color: var(--blue); }
  nav { flex: 1; display: flex; flex-direction: column; min-height: 0; padding: 0 12px 12px; overflow: auto; scrollbar-width: none; }
  .head { flex: none; display: flex; align-items: center; justify-content: space-between; height: 32px; margin-top: 12px; padding-left: 8px; color: var(--sub); }
  .head:first-child { margin-top: 0; }
  .head :global(.tool) { width: 28px; height: 28px; }
  h2 { font-size: 13px; font-weight: 550; }
  .foot { display: grid; margin-top: auto; padding-top: 18px; }
  .foot button { height: 31px; padding: 0 8px; font-size: 14px; color: var(--sub); touch-action: pan-y; }
  small { float: right; font-size: 13px; color: var(--blue); font-weight: 600; }
  .foot button:hover { color: var(--ink); background: var(--hover); }
  .foot :is([aria-current], [aria-expanded="true"]) { color: var(--blue); font-weight: 600; }
  @media (max-width: 1180px) { aside:not(.finding) { width: 206px; } }
  @media (max-width: 760px) {
    aside, aside.finding, aside:not(.finding) { position: fixed; z-index: 20; inset: 0 0 calc(59px + env(safe-area-inset-bottom)); width: auto; border: 0; }
    aside.finding { bottom: 0; z-index: 21; }
    header > .tool { width: 44px; height: 44px; }
    .head :global(.tool) { width: 44px; height: 40px; }
    .offer { height: 46px; font-size: 18px; }
    .foot button { height: 44px; font-size: 16px; }
  }
</style>
