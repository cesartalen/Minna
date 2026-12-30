<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { formOf, pageAt } from "../page/sheets.ts";
  import { leaves } from "../page/tree.ts";
  import { get } from "../registry.svelte.ts";
  import { openPage } from "../state.svelte.ts";
  import type { Part, Sheet } from "../types.ts";
  import { icons } from "../ui.ts";
  import { finder } from "./finder.svelte.ts";
  import { asides, put, putWord, shell } from "./shell.svelte.ts";
  import { cap, count, fold, named, size } from "./wishes.ts";

  /** What can be put on the page: a part, a note, one of the other things, or everything about a word. */
  let words = $state("");
  const word = $derived(words.trim());
  const search = finder(() => words);
  /** An address that was pasted. What only resembles it is not what was meant. */
  const site = $derived(pageAt(word));
  const here = $derived(leaves(openPage().root).flatMap((l) => l.tabs));
  const where = $derived(shell.adding?.beside && { left: "to the left", right: "to the right", top: "above", bottom: "below" }[shell.adding.side ?? "right"]);
  const parts = $derived((word ? notes.parts : notes.here).filter((p) => fold(p.title).includes(fold(word))));
  const about = $derived(word && !named(word, notes.parts) ? notes.gather(fold(word)) : undefined);
  const found = $derived(word && search.answer && !(site && search.answer.loose) ? [...new Set(search.answer.hits.map((h) => h.note))].slice(0, 6).flatMap((id) => notes.get(id) ?? []) : []);
  const other = $derived([...asides(), ...(get("form", "write") ? [{ id: "write", title: "A place to write", more: "" }] : [])].filter(({ id, title, more }) =>
    !word || (word.length > 1 && fold(word).split(/\s+/).every((w) => ` ${fold(`${id} ${title} ${more ?? ""}`)}`.includes(` ${w}`)))));
  /** What is shown is for the words before. It stays until the new comes, but Enter must not take it. */
  const old = $derived(search.answer?.words !== word);
  type Glyph = keyof typeof icons;
  const glyph = (id = "") => (id in icons ? (id as Glyph) : id === "write" ? "pen" : "list");
  const glyphOf = (part: Part) => glyph(formOf({ id: "", part: part.id })?.id);
</script>

{#snippet line(what: string, icon: Glyph, title: string, same: (s: Sheet) => boolean, wait = false, more = "")}
  <button class="mi" disabled={wait} style:opacity={wait ? 1 : undefined} onclick={() => put(what)}><Icon of={icon} /><span>{title}{#if more}<br><small>{more}</small>{/if}</span>{#if here.some(same)}<small>Here already</small>{/if}</button>
{/snippet}

<input bind:value={words} placeholder={where ? `What goes ${where}?` : "A part, a note or any word"} aria-label="What to add" autocomplete="off" />
{#if site}{@render line(site.what, "right", `Open ${site.site}`, () => false, false, "As a page beside what is here")}{/if}
{#if !word}<h2>Parts</h2>{/if}
{#each parts as p (p.id)}{@render line(`part:${p.id}`, glyphOf(p), p.title, (s) => s.part === p.id)}{/each}
{#if other.length && !word}<h2>Other things</h2>{/if}
{#each other as { id, title, more } (id)}{@render line(`form:${id}`, glyph(id), title, (s) => s.form === id && !s.part && !s.data, false, more)}{/each}
{#if word}
  {#if about && size(about) > 1}<button class="mi" onclick={() => putWord(word)}><Icon of="plus" /><span>Everything about “{word}”</span><small>{count(size(about), "thing")}</small></button>{/if}
  {#each found as n (n.id)}{@render line(`note:${n.id}`, "note", n.title, (s) => s.note === n.id, old)}{/each}
  {#if !site && !parts.length && !found.length && search.answer?.words === word}{#if !other.length}<p>Nothing about “{word}” yet.</p>{/if}<button class="mi" onclick={() => putWord(word)}><Icon of="plus" /><span>Start a part for “{cap(word)}”</span></button>{/if}
{/if}
