<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { go } from "../state.svelte.ts";
  import { makePage, makePart, pages, shell } from "./shell.svelte.ts";
  import { cap, count, fold, named, size } from "./wishes.ts";

  /** The menu for a new part or page: about any word, also one nobody has written yet. */
  let { page = false, close }: { page?: boolean; close(): void } = $props();
  let words = $state("");
  const word = $derived(words.trim());
  const had = $derived(word && !page ? named(word, notes.parts) : undefined);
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
  function make(what: string) {
    close();
    shell.over = false;
    void (page ? makePage(what) : makePart(what));
  }
</script>

<h2>{page ? "What is the page for?" : "What is it about?"}</h2>
<div><input bind:value={words} placeholder={page ? "Lisbon, Sundays, anything" : "Any word: Bread, Giulia"} aria-label={page ? "What is the page for?" : "What is the part about?"} autocomplete="off" /></div>
{#if had}
  <button class="mi" onclick={() => { close(); shell.over = false; go(`part:${had.id}`); }}><span>Open {had.title}, you have it</span></button>
{:else if word}
  <button class="mi" onclick={() => make(word)}><Icon of="plus" /><span>{page ? `Make the page ${cap(word)}` : `Make ${cap(word)} a part`}</span></button>
  <p>
    {#if !about}&nbsp;
    {:else if size(about)}{count(size(about), "thing")}{some.length ? `: ${some.slice(0, 3).join(", ")}` : ""}{size(about) > 3 && some.length ? " and more" : ""}.
    {:else if page}It starts empty, ready to fill.
    {:else}Nothing about “{word}” yet. What you write about it from now on is gathered here.{/if}
  </p>
{:else}
  {#if often.length}<h2>Things you come back to</h2>{/if}
  {#each often as t (t.term)}<button class="mi" onclick={() => make(t.term)}><span>{t.term}</span><small>{count(t.notes, "note")}</small></button>{/each}
  {#if page}{#if often.length}<hr />{/if}<button class="mi" onclick={() => make("")}><Icon of="plus" /><span>An empty page</span></button>{/if}
{/if}

<style>
  div { padding: 0 6px 6px; }
</style>
