<script lang="ts">
  import { core } from "../core.ts";
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { app, choose, trouble } from "../state.svelte.ts";
  import type { NoteId, Sheet } from "../types.ts";
  import { notesOf, placed } from "./about.ts";
  import Brief from "./Brief.svelte";
  import Empty from "./Empty.svelte";
  import { jump, level, rove } from "./fit.ts";
  import Later from "./Later.svelte";
  import Poster from "./Poster.svelte";
  import Scroll from "./Scroll.svelte";
  import { group, letter, pieces, said } from "./words.ts";

  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  const size = $derived(level("index", w, h));
  const own = $derived(notesOf(sheet));
  interface Entry { term: string; refs: { note: NoteId; label: string }[]; see: string[] }
  const order = new Intl.Collator(undefined, { sensitivity: "base", ignorePunctuation: true });

  /** The words of the index that lead to these notes. A note that no word leads to is found by its title. */
  const entries = $derived.by(() => {
    const ids = new Set(own.map((n) => n.id));
    const known = new Map(notes.index.map((t) => [t.term, t.refs.filter((r) => ids.has(r.note))]));
    const words = notes.index.flatMap(({ term, see }): Entry[] => {
      const refs = known.get(term)!;
      return refs.length || see.some((s) => known.get(s)?.length) ? [{ term, refs, see }] : [];
    });
    const led = new Set(words.flatMap((e) => e.refs.map((r) => r.note)));
    const others = own.filter((n) => !led.has(n.id)).map((n): Entry => ({ term: n.title, refs: [{ note: n.id, label: placed(n) ? said(n) || "The note" : "Not placed yet" }], see: [] }));
    return [...words, ...others].sort((a, b) => order.compare(a.term, b.term));
  });
  const key = (e: Entry) => `${e.term}/${e.refs[0]?.note}`; // two notes may have the same title
  const letters = $derived(group(entries, (e) => letter(e.term)));
  /** Only the first are drawn at once. */
  const early = $derived.by(() => {
    let room = 80;
    return new Set(letters.filter(([, words]) => (room > 0 ? (room -= words.length, true) : false)).map(([c]) => c));
  });
  const has = $derived(new Set(letters.map(([c]) => c)));

  const lit = (e: Entry) => !!app.pick && e.refs.some((r) => app.pick!.notes.includes(r.note));
  const some = $derived([...entries.filter(lit), ...entries.filter((e) => !lit(e))].filter((e) => e.refs.length).slice(0, 60));

  let list: HTMLElement | undefined = $state();
  let hit = $state("");
  function go(c: string) {
    hit = c;
    const section = list?.querySelector<HTMLElement>(`[data-letter="${c}"]`);
    if (section) jump(section, 4);
  }
  async function word({ term, refs }: Entry) {
    try {
      const [about] = await core.gather([term]);
      choose({ label: term, word: term, notes: [...new Set([...refs.map((r) => r.note), ...(about ? [...about.core, ...about.rest] : [])])], from: sheet.id });
    } catch (e) {
      trouble(e);
    }
  }
</script>

{#if !entries.length}
  <Empty {sheet} {w} {h} />
{:else if size === "poster"}
  <Poster {sheet} {w} {h} text="A to Z" />
{:else if size === "brief"}
  <Brief {sheet} {w} {h} of={[some]} poster="A to Z">
    <div class="some">
      {#each some as e (key(e))}<div class="entry" data-opt data-row><button class="term" onclick={() => word(e)}>{e.term}</button><button data-note={e.refs[0]!.note} onclick={() => run("open", e.refs[0]!.note)}>{e.refs[0]!.label}</button></div>{/each}
    </div>
    {#snippet below()}<p class="all" data-count={entries.length}><button class="link" onclick={() => run("fill", sheet.id)}>See {entries.length > 1 ? `all ${entries.length} words` : "it"}</button></p>{/snippet}
  </Brief>
{:else}
  <div class="both">
    <Scroll {sheet} name="index" {w} {h} of={[letters]} scales={[1.2, 1.1]}>
      <div class="index" bind:this={list} {@attach rove}>
        {#each letters as [c, words] (c)}
          <section data-letter={c} class={{ hit: c === hit }}>
            <h2>{c}</h2>
            <div>{#each pieces(words, 60) as some, i}<Later height={some.length * 24} now={(!i && early.has(c)) || (!!app.pick && some.some(lit))}>
              <div class="columns">
                {#each some as e (key(e))}
                  <div class="entry">
                    <button class="term" data-drag="find:{e.term}" onclick={() => word(e)}>{e.term}</button>
                    {#each e.refs as r}<button data-note={r.note} onclick={() => run("open", r.note)}>{r.label}</button>{/each}
                    {#if e.see.length}<div class="quiet">see {#each e.see as s}<button class="see" onclick={() => run("find", s)}>{s}</button>{/each}</div>{/if}
                  </div>
                {/each}
              </div>
            </Later>{/each}</div>
          </section>
        {/each}
      </div>
    </Scroll>
    <nav aria-label="Letters" {@attach rove}>
      {#each new Set([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", ...has]) as c}<button disabled={!has.has(c)} aria-current={c === hit || undefined} onclick={() => go(c)}>{c}</button>{/each}
    </nav>
  </div>
{/if}

<style>
  .both { height: 100%; display: grid; grid-template-columns: minmax(0, 1fr) 34px; }
  .index { padding: 6px 0 24px; }
  section { display: grid; grid-template-columns: 60px minmax(0, 1fr); padding: 14px 0 12px; border-top: 1px solid var(--line); }
  section:first-child { border: 0; }
  h2 { position: sticky; top: 14px; align-self: start; font-size: 46px; line-height: 40px; font-weight: 800; font-stretch: 88%; letter-spacing: -.05em; }
  .hit h2 { color: var(--blue); }
  .columns { column-gap: 28px; }
  .entry { break-inside: avoid; padding-bottom: 12px; line-height: 23px; overflow-wrap: anywhere; }
  .entry button { display: block; padding: 1px 0; color: var(--sub); border-radius: 3px; }
  .entry button:hover { color: var(--blue); text-decoration: underline; text-underline-offset: 3px; }
  .entry button:global([data-lit]) { background: var(--pen); color: var(--ink); text-decoration: none; }
  .entry .term { color: var(--ink); font-size: 17px; font-weight: 680; letter-spacing: -.01em; }
  .entry .see { display: inline; color: var(--blue); margin-right: 8px; }
  nav { display: flex; flex-direction: column; padding: 8px 0; border-left: 1px solid var(--line); }
  nav button { flex: 1; min-height: 0; text-align: center; font-size: 14px; line-height: 1; font-weight: 700; border-radius: 0; }
  nav button:is(:hover:not(:disabled), [aria-current]) { color: var(--bg); background: var(--blue); }
  nav button:disabled { color: var(--sub); font-weight: 400; }
  nav :focus-visible { outline-offset: -2px; }
  .some { columns: 170px; column-gap: 24px; column-fill: auto; height: 100%; }
  .some .entry { padding-bottom: calc(12px + 2 * var(--air, 0px)); }
  .some .term { font-size: 18px; }
  .all { flex: none; padding-top: 8px; font-size: 14px; }
  @container (min-width: 480px) { .columns { columns: 2; } }
  @container (min-width: 760px) { section { grid-template-columns: 104px minmax(0, 1fr); } h2 { font-size: 68px; line-height: 54px; } .columns { columns: 3; } }
</style>
