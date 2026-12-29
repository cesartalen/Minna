<script lang="ts">
  import Icon from "../Icon.svelte";
  import Menu from "../Menu.svelte";
  import { opened, stage } from "../page/open.svelte.ts";
  import { pageName } from "../page/sheets.ts";
  import { list, placed, run } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import { notes } from "../notes.svelte.ts";
  import { app, openPage } from "../state.svelte.ts";
  import { date, today } from "../ui.ts";
  import Add from "./Add.svelte";
  import Picked from "./Picked.svelte";
  import { duplicate, pages, remove, rename, shell } from "./shell.svelte.ts";
  import Spaces from "./Spaces.svelte";
  import { removable } from "./wishes.ts";

  const page = $derived(openPage());
  const name = $derived(pageName(page));
  const own = $derived(!page.id.includes(":"));
  const named = $derived(own || page.id.startsWith("part:"));
  const part = $derived(notes.part(page.id.replace("part:", "")));
  const free = $derived(page.layout === "free");
  const layouts = $derived(list("layout"));
  const extras = $derived(list("extra").filter((x) => x.at === "bar"));
  /** How many of them there is room for. The rest are among the dots. */
  let room = $state(0);
  /** What has no room is out of sight below, and must not be reached with Tab either. */
  function fits(el: HTMLElement) {
    void [extras, placed("bar")];
    const look = () => {
      const { bottom } = el.getBoundingClientRect();
      const seen = [...el.children].filter((x) => !((x as HTMLElement).inert = x.getBoundingClientRect().top > bottom - 1)).length;
      room = Math.min(seen, extras.length);
    };
    $effect(look); // when the plugins have put theirs in. The observer waits for the next frame
    const observer = new ResizeObserver(look);
    for (const x of [el, ...el.children]) observer.observe(x);
    return () => observer.disconnect();
  }
  /** Something lies over or beside the page, so there is a way back. */
  const back = $derived(!!(opened().fill || opened().beside));
  shell.adding = null; // asked for while another bar was here
  let title = $state<HTMLInputElement>();

  function done() {
    const now = title!.value.trim();
    title!.value = name;
    if (now && now !== name) rename(page.id, now);
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
    e.preventDefault();
    if (e.key === "Escape") title!.value = name;
    title!.blur();
  }
</script>

<div class={["bar", { picked: app.pick }]}>
  {#if back && shell.phone}<button class="tool sq" aria-label="Back" onclick={() => run("back")}><Icon of="left" /></button>{/if}
  {#if !app.arrangement.column && !shell.finding && !shell.phone}<button class="tool sq" title="Show the column" aria-label="Show the column" onclick={() => run("column")}><Icon of="column" /></button>{/if}
  {#if !shell.phone && !(shell.tells && (app.arrangement.column || shell.finding))}<Spaces small />{/if}
  {#if named}
    <div class="title"><input id="page-name" bind:this={title} value={name} aria-label="Name of this page" title="Click to rename" spellcheck="false" autocomplete="off" onblur={done} {onkeydown} /></div>
  {:else}<h1>{name}</h1>{/if}
  {#if page.id.startsWith("today")}<span class="date">{date(today(), { weekday: "long", day: "numeric", month: "long" })}</span>{/if}
  <span class="sheet" {@attach (el) => { stage.bar = el; return () => (stage.bar = null); }}></span>
  {#if app.pick}<Picked pick={app.pick} />{:else}<div class="jot"><Slot kind="piece" id="jot" /></div>{/if}
  {#if shell.phone}
    <button class="tool sq" aria-label="Find" onclick={() => run("find")}><Icon of="find" /></button>
    <button class="tool sq" aria-label="Write" onclick={() => run("write")}><Icon of="pen" /></button>
  {:else}
    {#if placed("bar").length || extras.length}
      <!-- What has no room is not shown at all. The commands are among the dots too. A press takes no focus, so that one can write on. -->
      <div class="more" {@attach fits}>
        {#each extras as x (x.id)}<Slot kind="extra" id={x.id} />{/each}
        {#each placed("bar") as c (c.id)}<button class="tool" onmousedown={(e) => e.preventDefault()} onclick={() => c.run()}>{c.title}</button>{/each}
      </div>
    {/if}
    <button class="tool sq" aria-label="Undo" title={app.steps.length ? `Undo: ${app.steps.at(-1)!.say} (Ctrl Z)` : "Nothing to undo"} disabled={!app.steps.length} onclick={() => run("undo")}><Icon of="undo" /></button>
    <button class="tool sq" aria-label="Redo" title={app.undone.length ? `Redo: ${app.undone.at(-1)!.say} (Ctrl Y)` : "Nothing to redo"} disabled={!app.undone.length} onclick={() => run("redo")}><Icon of="redo" /></button>
    {#if layouts.length > 1}
      <div class="seg" role="group" aria-label="How this page is laid out">
        {#each layouts as l (l.id)}<button aria-pressed={page.layout === l.id} onclick={() => run("layout", l.id)}>{l.title}</button>{/each}
      </div>
    {/if}
  {/if}
  <Menu title="Add to this page" kind="add" bind:open={() => !!shell.adding, (open) => (shell.adding = open ? (shell.adding ?? {}) : null)}>
    {#snippet button()}<Icon of="plus" /><span>Add</span>{/snippet}
    {#snippet children()}<Add />{/snippet}
  </Menu>
  <Menu title="More for this page" kind="sq">
    {#snippet button()}<Icon of="dots" />{/snippet}
    {#snippet children(close, line)}
      {#if shell.phone ? extras.length : room < extras.length}{#each shell.phone ? extras : extras.slice(room) as x (x.id)}<div class="extra"><Slot kind="extra" id={x.id} /></div>{/each}<hr />{/if}
      {#if shell.phone}
        {#if stage.choices}{@render stage.choices(close)}<hr /><h2>The whole page, {name}</h2>{/if}
        {@render line("undo", "Undo", () => run("undo"), app.steps.at(-1)?.say, !app.steps.length)}
        {@render line("redo", "Redo", () => run("redo"), app.undone.at(-1)?.say, !app.undone.length)}
        <hr />
      {:else}
        <Slot kind="piece" id="layouts" />
        {#if layouts.some((l) => l.id === "free")}
          {@render line(free ? "tidy" : "free", free ? "Tidy: everything fits" : "Free: put things anywhere", () => run("layout", free ? "tidy" : "free"))}
          <hr />
        {/if}
      {/if}
      {@render line(own ? "copy" : "plus", own ? "Make a copy of this page" : "Keep this as a page", () => duplicate(page))}
      {#if named}{@render line("pen", "Rename", () => requestAnimationFrame(() => title?.select()))}{/if}
      {#each new Set([...placed("page"), ...placed("bar")]) as c, i (c.id)}{#if !i}<hr />{/if}{@render line("none", c.title, () => c.run())}{/each}
      {#if own && pages().length > 1}<hr />{@render line("close", "Remove this page", () => remove(page))}
      {:else if !own && part && removable(part, notes.parts)}<hr />{@render line("close", "Remove this part", () => remove(part))}{/if}
    {/snippet}
  </Menu>
</div>

<style>
  .bar { --ui: 1; zoom: var(--tz); container: bar / inline-size; position: relative; display: flex; align-items: center; gap: 4px; min-width: 0; height: 60px; padding: 0 14px 0 var(--p); border-bottom: 1px solid var(--line); }
  h1, .title { flex: 0 1 auto; min-width: 40px; font: 900 33px/38px Head, "Arial Narrow", sans-serif; white-space: nowrap; }
  h1 { padding-right: 8px; overflow: hidden; text-overflow: ellipsis; }
  .title { padding-right: 10px; }
  .sheet { flex: none; display: flex; }
  /* What is searched for needs the room more. */
  @container bar (max-width: 960px) { .picked .sheet { display: none; } }
  @container bar (max-width: 700px) { .picked .more { display: none; } }
  .title input { height: 40px; min-width: 40px; max-width: min(300px, 100% + 8px); margin-left: -8px; padding: 0 8px; field-sizing: content; letter-spacing: 0; text-overflow: ellipsis; }
  .title input:hover { background: var(--hover); }
  .title input:focus { outline: 2px solid var(--blue); }
  .date { margin-right: 12px; font-size: 16px; color: var(--sub); white-space: nowrap; }
  /* Beside the tools, and as wide whatever the title is, so that it lies still from page to page. A long title takes from it. */
  .jot { container: jot / inline-size; flex: 0 1000 clamp(190px, 100cqi - 500px, 420px); min-width: 36px; margin: 0 14px 0 auto; }
  /* A field that would cut its own words is only its pencil. */
  @container jot (max-width: 177px) { .jot :global(input) { visibility: hidden; } }
  .seg { margin: 0 4px; }
  .more { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 0 4px; max-width: 30cqi; height: 36px; overflow: clip; }
  .more::before { content: ""; height: 100%; }
  .more > :global(*) { max-height: 36px; flex: none; }
  .more > :global(.slot) { height: auto; }
  .extra { padding: 4px 10px; }
  .bar > :global(.add) { margin: 0 2px 0 4px; padding: 0 12px 0 9px; background: var(--ink); color: var(--bg); font-weight: 600; }
  .bar > :global(.add:hover), .bar > :global(.add[aria-expanded="true"]) { background: var(--ink); opacity: .86; }
  .picked :is(.date, .seg) { display: none; }
  /* The name is the last to give way. Tidy and Free are among the dots too. */
  @container bar (max-width: 960px) { .date { display: none; } }
  @container bar (max-width: 800px) { .sheet:not(:empty) ~ .seg { display: none; } }
  @container bar (max-width: 700px) { .jot { flex-basis: 36px; } .seg { display: none; } }
  /* There is no room to grow in. */
  @media (761px <= width <= 1180px) { .bar { --ui: initial; zoom: 1; } .jot { margin-right: 8px; } }
  @media (max-width: 760px) {
    .bar { height: 54px; padding: 0 6px 0 var(--p); gap: 0; border: 0; background: var(--col); }
    .bar > .tool:first-child { margin-left: -14px; }
    h1, .title { margin-right: auto; font-size: 24px; }
    .title input { max-width: 48vw; }
    .jot { display: none; }
    .bar > :global(.tool) { width: 44px; height: 44px; padding: 0; margin: 0; }
    .bar > :global(.tool .i) { width: 20px; height: 20px; }
    .bar > :global(.add), .bar > :global(.add:hover) { margin: 0; padding: 0; background: none; color: var(--ink); }
    .bar > :global(.add span) { display: none; }
  }
</style>
