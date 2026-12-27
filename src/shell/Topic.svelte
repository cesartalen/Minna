<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { leaves } from "../page/tree.ts";
  import { hold, makePage, makePart, pages, shell, visit, world } from "./shell.svelte.ts";
  import { cap, count, fold, named, newPage, size } from "./wishes.ts";

  /** The menu for a new part or page: about any word, also one nobody has written yet. */
  let { page = false, close }: { page?: boolean; close(): void } = $props();
  let words = $state("");
  const word = $derived(words.trim());
  const had = $derived(word && !page ? named(word, notes.parts) : undefined);
  /** What the other spaces have can be here too. */
  const others = $derived(page ? [] : notes.parts.filter((p) => !notes.here.includes(p) && fold(p.title).includes(fold(word))));
  const about = $derived(word ? notes.gather(fold(word)) : undefined);
  const some = $derived(about ? [...about.core, ...about.rest].flatMap((id) => notes.get(id)?.title ?? []) : []);
  const taken = (term: string) => (page ? pages().some((p) => fold(p.name) === fold(term)) : named(term, notes.parts));
  /** The words that most notes come back to. */
  const often = $derived(
    notes.index
      .map(({ term, refs }) => ({ term, notes: new Set(refs.map((r) => r.note)).size }))
      .filter((t) => t.notes > 1 && !taken(t.term))
      .sort((a, b) => b.notes - a.notes)
      .slice(0, 4),
  );
  /** What a page for this would begin with. */
  const plan = $derived(page && about && size(about) ? newPage(word, { ...world(), gather: () => about }) : undefined);
  const starts = $derived(plan ? leaves(plan.page.root).map((l) => l.tabs[0]!).map((s) => notes.get(s.note ?? "")?.title ?? (plan.parts ?? notes.parts).find((p) => p.id === s.part)?.title ?? "") : []);
  /** `other`: a page that is empty, or a part with a folder. */
  function make(what: string, other?: boolean) {
    close();
    shell.over = false;
    void (page ? makePage(what, other) : makePart(what, other));
  }
</script>

<h2>{page ? "What is the page for?" : "What is it about?"}</h2>
<div><input bind:value={words} placeholder={page ? "Lisbon, Sundays, anything" : "Any word: Bread, Giulia"} aria-label={page ? "What is the page for?" : "What is the part about?"} autocomplete="off" /></div>
{#if had}
  <button class="mi" onclick={() => { close(); visit(`part:${had.id}`); }}><span>Open {had.title}, you have it</span></button>
{:else if word}
  {#if !page}<h2>{cap(word)}, a part that</h2>{/if}
  <button class="mi" onclick={() => make(word)}><Icon of={page ? "plus" : "find"} /><span>{page ? `Make the page ${cap(word)}` : "Gathers notes by itself"}</span></button>
  {#if plan}<button class="mi" onclick={() => make(word, true)}><Icon of="note" /><span>Make it empty</span></button>{/if}
  <p>
    {#if !about}&nbsp;
    {:else if plan}It starts with {new Intl.ListFormat("en-GB").format(starts)}{plan.parts ? ", and gets a part of its own in the column" : ""}.
    {:else if size(about)}{count(size(about), "thing")}{some.length ? `: ${some.slice(0, 3).join(", ")}` : ""}{size(about) > 3 && some.length ? " and more" : ""}.
    {:else if page}It starts empty, ready to fill.
    {:else}Nothing about “{word}” yet. What you write about it will gather here.{/if}
  </p>
  {#if !page}<button class="mi" onclick={() => make(word, true)}><Icon of="note" /><span>You put notes in yourself</span></button>{/if}
{:else}
  {#if often.length}<h2>Things you come back to</h2>{/if}
  {#each often as t (t.term)}<button class="mi" onclick={() => make(t.term)}><span>{t.term}</span><small>{count(t.notes, "note")}</small></button>{/each}
  {#if page}{#if often.length}<hr />{/if}<button class="mi" onclick={() => make("")}><Icon of="plus" /><span>An empty page</span></button>{/if}
{/if}
{#if others.length}<h2>In your other spaces</h2>{/if}
{#each others as p (p.id)}<button class="mi" onclick={() => { close(); hold(p); visit(`part:${p.id}`); }}><Icon of="plus" /><span>{p.title}</span></button>{/each}

<style>
  div { padding: 0 6px 6px; }
</style>
