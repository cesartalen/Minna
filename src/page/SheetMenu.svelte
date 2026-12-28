<script lang="ts">
  import Icon from "../Icon.svelte";
  import { get, placed, run } from "../registry.svelte.ts";
  import { app, change as changeAll, changePage, go, leaf, openPage, say, uid } from "../state.svelte.ts";
  import type { Leaf, Page } from "../types.ts";
  import Forms from "./Forms.svelte";
  import Map from "./Map.svelte";
  import type { icons } from "../ui.ts";
  import { change, close as takeAway, fill, flash, narrow, stage, step, stepped } from "./open.svelte.ts";
  import { hueOf, hues, least, nameOf } from "./sheets.ts";
  import * as tree from "./tree.ts";
  import type { Side } from "./tree.ts";

  let { leaf: l, close, forms }: { leaf: Leaf; close: () => void; forms?: () => void } = $props();
  let choosing = $state<"page" | "with" | "form" | null>(null);
  const sheet = $derived(tree.shown(l));
  const page = $derived(openPage());
  const all = $derived(tree.leaves(page.root));
  const at = $derived(all.findIndex((x) => x.id === l.id));

  const ways: [side: Side, move: string, put: string][] = [
    ["left", "Move left", "Put something to the left"],
    ["right", "Move right", "Put something to the right"],
    ["top", "Move up", "Put something above"],
    ["bottom", "Move down", "Put something below"],
  ];
  const arrows = { left: "left", right: "right", top: "up", bottom: "down" } as const;
  const small = (side: Side) => tree.insert({ t: "leaf", id: "here", on: 0, tabs: [sheet] }, null, side, { t: "leaf", id: "new", on: 0, tabs: [sheet] });

  const then = (work: () => void) => () => {
    close();
    work();
  };
  const share = (to: string) => then(() => {
    changePage(`Moving ${nameOf(sheet)}`, (p) => void (p.root = tree.join(p.root!, l.id, sheet.id, to)));
    flash(to);
  });
  const apart = then(() => {
    const own = leaf(sheet);
    changePage(`Moving ${nameOf(sheet)}`, (p) => void (p.root = tree.insert(tree.drop(p.root, sheet.id), l.id, "right", own)));
    flash(own.id);
  });
  const copy = then(() => {
    const own = leaf({ ...sheet, id: uid() });
    changePage(`Copying ${nameOf(sheet)}`, (p) => void (p.root = tree.bestSpot(p.root, own, stage.size, l.id, least)));
    flash(own.id);
  });
  const move = (to?: Page) => then(() => {
    const other: Page = to ?? { id: uid(), name: nameOf(sheet), layout: "tidy", root: null };
    changeAll(`Moving ${nameOf(sheet)}`, (draft) => {
      const from = draft.pages.find((p) => p.id === page.id) ?? structuredClone(page);
      from.root = tree.drop(from.root, sheet.id);
      if (!draft.pages.includes(from)) draft.pages.push(from);
      if (!to) draft.pages.push(other);
      const goal = draft.pages.find((p) => p.id === other.id)!;
      goal.root = tree.bestSpot(goal.root, leaf(sheet), stage.size, undefined, least);
    });
    say(`${nameOf(sheet)} is on ${other.name} now.`, { title: "Go there", run: () => go(other.id) });
  });
  const turn = (by: number) => then(() => {
    changePage(`Moving ${nameOf(sheet)}`, (p) => void (p.root = tree.swap(p.root!, l.id, all[at + by]!.id)));
    flash(l.id);
  });
</script>

{#snippet line(icon: keyof typeof icons, text: string, onclick: () => void, more = "")}
  <button class="mi" {onclick}><Icon of={icon} /><span>{text}</span>{#if more}<small>{more}</small>{/if}</button>
{/snippet}

{#if choosing === "page"}
  <h2>Move to which page?</h2>
  {#each app.arrangement.pages.filter((p) => p.id !== page.id && !p.id.includes(":")) as p (p.id)}
    <button class="mi" onclick={move(p)}><Map root={p.root} /><span>{p.name}</span></button>
  {/each}
  {@render line("plus", "A new page", move())}
{:else if choosing === "form"}
  <Forms {sheet} {close} />
{:else if choosing === "with"}
  <h2>Share a place with</h2>
  {#each all.filter((x) => x.id !== l.id) as x (x.id)}<button class="mi" onclick={share(x.id)}><span>{nameOf(tree.shown(x))}</span></button>{/each}
{:else}
  {#if narrow.current}
    <h2>{nameOf(sheet)}</h2>
  {:else if page.layout === "tidy" && all.length > 1}
    <h2>Move</h2>
    <div class="pad">
      {#each ways as [side, title] (side)}
        <button aria-label={title} {title} disabled={!stepped(l.id, side)} onclick={() => step(l.id, side)}><Icon of={arrows[side]} /></button>
      {/each}
    </div>
  {/if}
  <h2>Colour</h2>
  <div class="hues">
    {#each [["White", null], ...Object.entries(hues)] as [string, number | null][] as [name, hue] (name)}
      <button aria-label={name} title={name} aria-pressed={hueOf(sheet) === hue} style:background={hue === null ? "var(--bg)" : `oklch(.86 .1 ${hue})`} onclick={() => change("The colour of", sheet, (s) => void (s.hue = hue))}></button>
    {/each}
  </div>
  {#if !narrow.current && get("command", "add")}
    <h2>Put something else</h2>
    <div class="pad">
      {#each ways as [side, , title] (side)}
        <button aria-label={title} {title} onclick={then(() => run("add", { beside: l.id, side }))}><Map root={small(side)} fresh={["new"]} /></button>
      {/each}
    </div>
  {/if}
  <hr />
  {#if sheet.part}{@render line("tidy", "Show in another form", forms ? then(forms) : () => (choosing = "form"))}{/if}
  {#if narrow.current}
    {#if at > 0}{@render line("left", "Move earlier", turn(-1))}{/if}
    {#if at < all.length - 1}{@render line("right", "Move later", turn(1))}{/if}
  {:else if all.length > 1 || page.layout !== "tidy"}
    {@render line("fill", "Fill the page", then(() => fill(l.id)), "F")}
  {/if}
  {#if all.length > 1}{@render line("share", "Share a place with…", () => (choosing = "with"))}{/if}
  {#if l.tabs.length > 1}{@render line("same", "Give it its own place", apart)}{/if}
  {@render line("beside", "Make a copy beside", copy)}
  {@render line("leave", "Move to a page…", () => (choosing = "page"))}
  {#each placed("sheet") as c (c.id)}{@render line("none", c.title, then(() => c.run(sheet)))}{/each}
  <hr />
  <button class="mi del" onclick={then(() => takeAway(l))}><Icon of="close" /><span>Take away {nameOf(sheet)}</span><small>Del</small></button>
{/if}

<style>
  .hues { display: flex; gap: 6px; padding: 4px 10px 8px; }
  .hues button { width: 24px; height: 24px; border-radius: 50%; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 25%, transparent); }
  .hues [aria-pressed="true"] { outline: 2px solid var(--blue); outline-offset: 2px; }
  @media (max-width: 760px) { .hues button { width: 34px; height: 34px; } }
</style>
