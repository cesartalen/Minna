<script lang="ts">
  import { arrows } from "../arrows.ts";
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import { app, remember, zoom } from "../state.svelte.ts";
  import type { Note, Sheet } from "../types.ts";
  import { date, today } from "../ui.ts";
  import { folderOf, ids, lift, notesOf, picked, placed } from "./about.ts";
  import Brief from "./Brief.svelte";
  import Empty from "./Empty.svelte";
  import { level } from "./fit.ts";
  import Later from "./Later.svelte";
  import Newspaper from "./Newspaper.svelte";
  import Poster from "./Poster.svelte";
  import Scroll from "./Scroll.svelte";
  import { group, more, pieces, said, soft } from "./words.ts";

  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  const size = $derived(level("list", w, h));
  const all = $derived(notesOf(sheet));
  const part = $derived(notes.part(sheet.part ?? ""));

  /** Several folders, or many kinds of things, are shown under a heading each. What is not placed yet comes first. */
  const KINDS = { note: "Your notes", day: "In your diary", news: "In the news" };
  const topic = (n: Note) => (part?.about && placed(n) ? KINDS[n.kind] : folderOf(n));
  const groups = $derived.by(() => {
    const some = group(all, topic);
    const order = part?.about ? Object.values(KINDS) : (part?.folders.map((f) => f.split("/").pop()!) ?? []);
    const at = (name: string) => (name === "Not placed yet" ? -1 : (order.indexOf(name) + 1 || 999));
    return some.length > 1 ? some.sort(([a], [b]) => at(a) - at(b)) : some.map(([, list]) => ["", list] as [string, Note[]]);
  });

  /** Drawn even when far away, so that the sheet can go there. The others are drawn when one comes to them. */
  const first = $derived(app.pick && groups.flatMap(([, list]) => list).find(picked));

  /** Words longer than a line are broken. */
  const letters = $derived(Math.min(15, Math.floor((w / zoom() - (w / zoom() < 225 ? 40 : 110)) / 10)));

  // Wide enough, it is a list with something to read beside it. The reading half lies outside the form, since it has its own size of text.
  const half = $derived(Math.round(316 * zoom()));
  const reads = $derived(w >= half + 384 * zoom());
  const key = $derived(`read:${sheet.id}`);
  let stays: string | undefined;
  /** What was chosen, or the first. That one stays when a newer note comes: somebody may be reading it, or writing. */
  const read = $derived.by(() => {
    const now = notes.get(String(app.remembered[key] ?? "")) ?? all.find((n) => n === notes.get(stays ?? "")) ?? groups[0]?.[1][0];
    stays = now?.id;
    return now;
  });
  const beside = $derived({ id: `${sheet.id}:read`, form: "note", note: read?.id });
  const show = (n: Note) => (reads ? remember(key, n.id) : run("open", n.id));
  const day = (n: Note) => (placed(n) ? date(n.date, n.date.slice(0, 4) === today().slice(0, 4) ? { day: "numeric", month: "short" } : { month: "short", year: "numeric" }) : "New");
</script>

{#snippet inside(n: Note)}
  <b dir="auto">{soft(n.title, letters)}</b> <time datetime={n.date}>{day(n)}</time>
  {#if said(n)}<span dir="auto">{said(n)}</span>{/if}
  {#if !reads && more(n)}<span class="more" dir="auto" data-more hidden>{more(n)}</span>{/if}
{/snippet}

{#if !all.length}
  <Empty {sheet} {w} {h} />
{:else if size === "full" && all.length === 1 && !app.pick?.only}
  <!-- One note is no list. It has the page, as a paper with one story. -->
  <Newspaper {sheet} {w} {h} />
{:else if size === "poster"}
  <Poster {sheet} {w} {h} text={lift(all)[0]!.title} />
{:else if size === "brief"}
  {const some = $derived(lift(all.toSorted((a, b) => Number(placed(a)) - Number(placed(b)))).slice(0, 12))}
  <Brief {sheet} {w} {h} of={[some]} poster={some[0]!.title} scales={[0.92, 1.06, 1.14]} air={12} wide count={all.length}>
    <div class="rows">{#each some as n (n.id)}<button class="row" data-opt data-row data-note={n.id} onclick={() => run("open", n.id)}>{@render inside(n)}</button>{/each}</div>
  </Brief>
{:else}
  <div class={["both", { reads }]} style:--half="{half}px">
    <Scroll {sheet} name="list" w={reads ? half : w} {h} of={[groups, reads]} scales={reads ? [] : [1.15, 1.07]}>
      <div class="list" {@attach arrows}>
        {#each groups as [name, list], g (name)}
          {#if name}<h2>{name}</h2>{/if}
          <div role="list" aria-label={name || part?.title}>
          {#each pieces(list, 50) as some, i}
            <Later of={ids(some)} height={some.length * 62} now={(!g && !i) || some.includes(first!)}>
              {#each some as n, j (n.id)}
                <div role="listitem" data-place={n.id} aria-setsize={list.length} aria-posinset={i * 50 + j + 1}><button class="row" data-note={n.id} aria-current={(reads && n === read) || undefined} onclick={() => show(n)}>{@render inside(n)}</button></div>
              {/each}
            </Later>
          {/each}
          </div>
        {/each}
      </div>
    </Scroll>
    {#if reads && read}
      <div class="read"><Slot kind="form" id="note" props={{ sheet: beside, w: w - half - 1, h, onmoved: (to: string) => remember(key, to) }} /></div>
    {/if}
  </div>
{/if}

<style>
  .rows .row { padding-block: calc(6px + var(--air, 0px)) calc(7px + var(--air, 0px)); }
  .rows b { -webkit-line-clamp: 2; line-clamp: 2; font-size: 17px; overflow-wrap: normal; }
  @container (max-width: 224px) { .rows .row { grid-template-columns: minmax(0, 1fr); } }
  .both { height: 100%; }
  .reads { display: grid; grid-template-columns: var(--half) minmax(0, 1fr); }
  .read { min-width: 0; min-height: 0; border-left: 1px solid var(--line); }
  .list { margin: 0 -12px; padding-bottom: 24px; }
  h2 { font-size: 14px; font-weight: 600; color: var(--sub); padding: 14px 12px 4px; }
  b, span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow: hidden; overflow-wrap: anywhere; }
  /* What it is about, and then how it begins. */
  span:has(+ .more:global(:not([hidden]))) { color: var(--ink); }
  .more { margin-top: 4px; -webkit-line-clamp: none; line-clamp: none; }
  /* Only where there is room, which is measured. */
  .more:global([hidden]) { display: none; }
</style>
