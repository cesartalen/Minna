<script lang="ts">
  import { untrack } from "svelte";
  import { arrows } from "../arrows.ts";
  import { notes } from "../notes.svelte.ts";
  import { zoom } from "../state.svelte.ts";
  import type { Note, Sheet } from "../types.ts";
  import { date, today } from "../ui.ts";
  import { ids, lift, notesOf, open, picked, placed } from "./about.ts";
  import Brief from "./Brief.svelte";
  import Empty from "./Empty.svelte";
  import { letters, level } from "./fit.ts";
  import Later from "./Later.svelte";
  import Picture from "./Picture.svelte";
  import Poster from "./Poster.svelte";
  import Scroll from "./Scroll.svelte";
  import { daysBetween, lead, more, opening, pieces, prose, reach, said, soft, tight } from "./words.ts";

  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  const size = $derived(level("newspaper", w, h));
  const part = $derived(notes.part(sheet.part ?? ""));
  const all = $derived(size === "full" ? notesOf(sheet) : lift(notesOf(sheet)));
  /** A real paper has editions: the stories of the newest day are its front page. */
  const paper = $derived(all.length > 0 && all.every((n) => n.kind === "news"));
  const day = $derived(paper ? notesOf(sheet)[0]!.date : today());
  const edition = $derived(paper ? all.filter((n) => n.date === day) : all);
  const top = $derived(size !== "full" && edition[0] && picked(edition[0]) ? edition[0] : lead(edition));
  const rest = $derived([...edition, ...(paper ? all.filter((n) => n.date !== day) : [])].filter((n) => n !== top));

  const text = $derived(top && notes.text(top.id));
  const body = $derived.by(() => {
    const whole = prose(text ?? "");
    return whole.length ? whole : top?.start ? [top.start] : [];
  });
  const start = $derived(opening(body, 260));

  // Beside a long lead there is room for more stories, and under a short one too. One is placed at a time, until both end at about the same height.
  const wide = $derived(w / zoom() >= 760 && rest.length > 0);
  interface Laid { for: unknown; places: ("beside" | "under")[]; /** With no more to place, those beside say more. If that is still too little, all of them go below. */ gap: "" | "say more" | "below" }
  let arrived = $state(false);
  letters.finally(() => (arrived = true));
  // While a border is pulled they stay where they are.
  let rested = $state(untrack(() => w));
  $effect(() => {
    const now = w;
    const timer = setTimeout(() => (rested = now), 140);
    return () => clearTimeout(timer);
  });
  const room = $derived({ rested, wide, rest, body, arrived });
  let last = $state.raw<Laid>();
  const laid = $derived<Laid>(last?.for === room ? last : { for: room, places: ["beside"], gap: "" });
  const { places, gap } = $derived(laid);
  const sides = $derived(wide && gap !== "below");
  let front: HTMLElement | undefined = $state();
  $effect(() => {
    if (!sides || !front) return;
    const [left, right] = [...front.children].map((column) => column.lastElementChild!.getBoundingClientRect().bottom) as [number, number];
    const next = places.length < 12 ? rest[places.length] : undefined;
    if (left - right > 110) {
      if (next) last = { ...laid, places: [...places, "beside"] };
      else if (!gap) last = { ...laid, gap: "say more" };
      else if (left - right > 260) last = { ...laid, gap: "below" };
    } else if (right - left > 170 && next && (!paper || next.date === day)) last = { ...laid, places: [...places, "under"] };
  });
  const at = (n: Note) => places[rest.indexOf(n)];
  const beside = $derived(rest.filter((n) => at(n) === "beside"));
  const under = $derived(rest.filter((n) => at(n) === "under"));
  const left = $derived(sides ? rest.slice(places.length) : rest);
  const earlier = $derived(paper ? left.filter((n) => n.date !== day) : left);
  const old = (n: Note) => paper && n.date !== day && rest[rest.indexOf(n) - 1]?.date === day;

  /** Words longer than a line are broken. */
  const long = $derived(size === "full" ? 15 : Math.max(7, Math.min(15, Math.floor((w / zoom() - 48) / 17))));
  const COUNT = ["No stories", "One story", "Two stories", "Three stories", "Four stories"];
  const count = $derived((COUNT[edition.length] ?? `${edition.length} stories`) + (day === today() ? " today" : ""));
  const back = $derived(paper ? (daysBetween(day, earlier[0]?.date ?? day) < 7 ? "Earlier this week" : "Earlier") : part?.about ? "More about this" : "Further back");
</script>

{#snippet title(n: Note, many = 60, most = 1)}<button class={reach(n.title)} dir="auto" data-note={n.id} onclick={open} style:--tight={tight(n.title, many, most)}>{soft(n.title, long)}</button>{/snippet}
{#snippet by(n: Note)}
  {#if n.kind === "news"}
    {const own = $derived(notes.links(n.id).find((x) => x.kind !== "news"))}
    {[n.source, `${Math.max(1, Math.round(n.words / 200))} min`].filter(Boolean).join(", ")}. {n.because} {#if own}<button class="link" dir="auto" data-note={own.id} onclick={open}>{own.title}</button>{/if}
  {:else}
    {const story = $derived(notes.links(n.id).find((x) => x.kind === "news"))}
    {placed(n) ? `Written ${date(n.date)}.` : "Not placed yet."} {#if story}In the news: <button class="link" dir="auto" data-note={story.id} onclick={open}>{story.title}</button>{/if}
  {/if}
{/snippet}
{#snippet small(n: Note, saysMore = false)}
  <article data-place={n.id}>
    <h3 dir="auto">{@render title(n)}</h3>
    {#if said(n)}<p dir="auto" class="gist">{said(n)}</p>{/if}
    {#if saysMore && more(n)}<p dir="auto" class="says">{more(n)}</p>{/if}
    <p class="by">{@render by(n)}</p>
  </article>
{/snippet}

{#snippet rows(list: Note[])}
  {#each pieces(list, 30) as some, i}
    <Later of={ids(some)} height={some.length * 60} now={!i}><div class="more">{#each some as n (n.id)}{@render small(n)}{/each}</div></Later>
  {/each}
{/snippet}

{#if !top}
  <Empty {sheet} {w} {h} />
{:else if size === "poster"}
  <Poster {sheet} {w} {h} text={top.title} press />
{:else if size === "brief"}
  <Brief {sheet} {w} {h} of={[rest, top, body]} ready={text !== undefined} poster={top.title} press below={top.picture ? drawing : undefined}>
    <div class="np brief">
      <div>
        <h2 dir="auto">{@render title(top, 52)}</h2>
        {#if said(top)}<p dir="auto" class="gist" data-opt>{said(top)}</p>{/if}
        <p class="by" data-opt>{@render by(top)}</p>
        {#if !top.picture}{#each body.filter((p) => p !== said(top)) as p}<p dir="auto" class="says" data-opt>{p}</p>{/each}{/if}
      </div>
      <div class="two" data-group>
        {#each rest.slice(0, top.picture ? 2 : 7) as n (n.id)}
          <div data-opt data-row>
            <h3 dir="auto">{@render title(n)}</h3>
            {#if said(n)}<p dir="auto" class="by" data-opt>{said(n)}</p>{/if}
            {#if more(n)}<p dir="auto" class="by" data-more>{more(n)}</p>{/if}
          </div>
        {/each}
      </div>
    </div>
  </Brief>
{:else}
  <Scroll {sheet} name="newspaper" scales={[1.9, 1.7, 1.5, 1.4, 1.3, 1.2, 1.1, 1.05]} {w} {h} of={[all, body, places, gap]} ready={text !== undefined}>
    <div class="np full" {@attach arrows}>
      <header>
        <h3>{date(day, { weekday: "long", day: "numeric", month: "long" })}</h3>
        <span class="quiet">{paper ? count : part?.about ? `${all.length === 1 ? "1 thing" : `${all.length} things`}, gathered for you` : rest.length ? "Newest first" : ""}</span>
      </header>
      <div class={["front", { wide: sides }]} bind:this={front}>
        <div class="lead" data-column>
          <!-- Alone on its page, it has the page. -->
          <h2 dir="auto">{@render title(top, 52, rest.length ? 1 : 2)}</h2>
          {#if top.gist}<p dir="auto" class="gist">{top.gist}</p>{/if}
          <p class="by">{@render by(top)}</p>
          {#if top.picture}<div class="pic"><Picture note={top} words /></div>{/if}
          <div data-place={top.id} class={["body", { columns: w / zoom() >= 760 && start.some.join("").length > 260 }]}>
            {#each start.some as p}<p dir="auto">{p}</p>{/each}
            {#if !start.all}<button class="link" data-note={top.id} onclick={open}>Read all of it</button>{/if}
          </div>
          {#if sides && under.length}<div class="under">{#each under as n (n.id)}{@render small(n)}{/each}</div>{/if}
        </div>
        {#if sides}
          <div class="side" data-column>
            {#each beside as n (n.id)}
              {#if old(n)}<h3 class="earlier" data-whole>{back}</h3>{/if}
              {@render small(n, gap === "say more")}
            {/each}
          </div>
        {/if}
      </div>
      {@render rows(left.filter((n) => !earlier.includes(n)))}
      {#if earlier.length && (!paper || !sides || !beside.some(old))}<h3 class="earlier" data-heads>{back}</h3>{/if}
      {@render rows(earlier)}
      <footer><h2>The end</h2><p>{paper && day === today() ? "That is all for today." : `That is everything in ${part?.title ?? "your notes"}.`}</p></footer>
    </div>
  </Scroll>
{/if}
{#snippet drawing()}<div class="foot"><Picture note={top!} /></div>{/snippet}

<style>
  h2, h3 { font-family: Head, "Arial Narrow", sans-serif; font-weight: 850; line-height: .92; letter-spacing: -.005em; text-wrap: balance; overflow-wrap: anywhere; }
  h2 button, h3 button { font-size: calc(1em * var(--tight, 1)); border-radius: 0; }
  :is(h2, h3) button:hover { text-decoration: underline; text-decoration-thickness: .05em; text-underline-offset: .08em; }
  p { font: 400 17px/1.5 "Text Serif", Georgia, serif; }
  .gist { font: 550 17px/1.35 Mona, sans-serif; margin-top: 10px; text-wrap: var(--wrap, pretty); }
  .by { font: 400 14px/20px Mona, sans-serif; color: var(--sub); margin-top: 10px; text-wrap: var(--wrap, pretty); }
  .tall { line-height: 1.3; }
  .says { margin-top: 10px; }

  /* In short. Letters get smaller before a word is broken, see `trim`. */
  .brief :is(h2, h3) { overflow-wrap: normal; }
  .brief h2 .high { padding-top: .1em; }
  .brief h2 { font-size: clamp(38px, min(10.4cqi, 19cqh), 118px); font-weight: 900; }
  .brief .gist { font-size: 18px; }
  .two { display: flex; flex-wrap: wrap; gap: 14px 24px; border-top: 1px solid var(--ink); margin-top: 14px; padding-top: 11px; }
  .two > div { flex: 1 1 calc(50% - 12px); padding-top: var(--air, 0px); }
  .two h3 { font-size: clamp(23px, 4.4cqi, 34px); font-weight: 800; }
  /* The picture takes whatever room is left, out to the edges. */
  .foot { flex: 1 1 0; min-height: 0; display: flex; container-type: size; margin: 14px calc(-1 * var(--p)) calc(var(--p) * -.7); }
  /* Where an edge would cut through what stands at the side or the top of a drawing (900 by 160), it is whole, or that is left out. */
  @container (min-aspect-ratio: 2.5) and (max-aspect-ratio: 2.9) { .foot :global(.drawing) { mask-size: 195% auto; } }
  @container (min-aspect-ratio: 5) { .foot :global(.drawing) { mask-size: 100% auto; } }
  @container (min-aspect-ratio: 5.9) { .foot :global(.drawing) { mask-size: 100% max(125%, 17.78cqw); } }
  /* A strip of a picture says nothing. */
  @container (max-height: 44px) { .foot > :global(*) { display: none; } }
  @container (min-height: 308px) { .foot { min-height: min(19.5cqi, 34cqh); } }
  @container (max-width: 224px) { .brief h2 { font-size: 30px; } }
  @container (max-width: 400px) { .two > div { flex-basis: 100%; } }
  @container (min-width: 620px) and (max-height: 300px) {
    .brief { display: grid; grid-template-columns: 1.7fr 1fr; gap: 0 28px; align-content: start; }
    .brief h2 { font-size: clamp(38px, 7cqi, 90px); }
    .two { flex-direction: column; flex-wrap: nowrap; gap: 12px; margin: 0; padding: 0 0 0 24px; border: 0; border-left: 1px solid var(--ink); }
    .two > div { flex: none; }
  }

  /* All of it */
  .full { min-height: calc(100cqh / var(--fill, 1)); display: flex; flex-direction: column; padding-bottom: 32px; }
  header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 18px 0 10px; border-bottom: 5px solid var(--ink); }
  header h3 { font-size: 34px; font-weight: 800; white-space: nowrap; }
  .front { border-bottom: 1px solid var(--ink); }
  .lead { padding: 16px 0 24px; min-width: 0; }
  .lead > h2 { font-size: clamp(46px, 8.7cqi, 112px); font-weight: 900; }
  .lead > .gist { font-size: 21px; }
  .pic { margin-top: 18px; }
  .body { margin-top: 16px; }
  .body p + p { margin-top: .55em; }
  .columns { columns: 2; column-gap: 28px; }
  .columns p { break-inside: avoid; }
  .wide { display: grid; grid-template-columns: minmax(0, 2.15fr) minmax(0, 1fr); gap: 0 28px; }
  .side { min-width: 0; border-left: 1px solid var(--ink); padding-left: 28px; }
  .side article { padding: 16px 0 22px; }
  .side article + article { border-top: 1px solid var(--ink); }
  .side article h3 { font-size: 40px; }
  .side .earlier { border-top: 5px solid var(--ink); }
  .under { border-top: 1px solid var(--ink); margin-top: 22px; }
  .under article { padding: 14px 0 0; }
  .under article h3 { font-size: 46px; }
  .earlier { font-size: 26px; padding: 14px 0 0; }
  .more { display: flex; flex-wrap: wrap; gap: 0 32px; }
  .more article { flex: 1 1 260px; min-width: 0; padding: 14px 0 20px; border-bottom: 1px solid var(--line); }
  .more article h3 { font-size: 31px; }
  footer { margin-top: auto; padding-top: 24px; display: flex; flex-wrap: wrap; gap: 6px 20px; align-items: baseline; }
  footer h2 { font-size: 46px; }
  footer p { font: 400 16px/24px Mona, sans-serif; }
  @container (max-width: 480px) { header span { display: none; } }
</style>
