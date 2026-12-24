<script lang="ts">
  import { untrack } from "svelte";
  import { arrows } from "../arrows.ts";
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { app, openPage, zoom } from "../state.svelte.ts";
  import type { Note, Sheet } from "../types.ts";
  import { date, today } from "../ui.ts";
  import { chooseDays, chooseNote, ids, lift, notesOf, open, picked, placed } from "./about.ts";
  import Brief from "./Brief.svelte";
  import Empty from "./Empty.svelte";
  import { level } from "./fit.ts";
  import Later from "./Later.svelte";
  import Poster from "./Poster.svelte";
  import { jump } from "./scroll.ts";
  import Scroll from "./Scroll.svelte";
  import Strip from "./Strip.svelte";
  import { daysBetween, group, month, more, opening, pieces, prose, said, soft } from "./words.ts";

  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  const size = $derived(level("year", w, h));
  const part = $derived(notes.part(sheet.part ?? ""));
  const everything = $derived(notesOf(sheet).toSorted((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)));
  // Among days that were lived, the news is only mentioned.
  const news = $derived(everything.some((n) => n.kind !== "news") ? everything.filter((n) => n.kind === "news") : []);
  const days = $derived(news.length ? everything.filter((n) => n.kind !== "news") : everything);
  const months = $derived(group(everything, (n) => month(n.date)).map(([m, all]): [string, Note[]] => [m, news.length ? all.filter((n) => n.kind !== "news") : all]));
  const years = $derived([...new Set(months.map(([m]) => m.slice(0, 4)))]);

  /** The month at the top while one scrolls. */
  let at = $state<string>();
  let asked = $state<string>();
  const lifted = $derived(lift(days));
  const year = $derived((size === "full" ? at?.slice(0, 4) : (asked ?? lifted[0]?.date.slice(0, 4))) ?? years[0] ?? today().slice(0, 4));

  let list: HTMLElement | undefined = $state();
  const find = (m: string) => list?.querySelector<HTMLElement>(`[data-month="${m}"]`);
  const HEAD = 96;
  /** So many days are drawn at a time. */
  const PIECE = 5;
  function onmove() {
    const top = (list?.closest(".scroll")?.getBoundingClientRect().top ?? 0) + 200;
    at = untrack(() => months).findLast(([m]) => (find(m)?.getBoundingClientRect().top ?? Infinity) <= top)?.[0] ?? untrack(() => months)[0]?.[0];
  }
  // Not only when one scrolls: "Only these" may leave other months.
  $effect(() => {
    void [months, list];
    untrack(onmove);
  });
  function onmonth(m: string) {
    const section = find(m);
    if (section) jump(section, HEAD);
    const alone = openPage().root?.t === "leaf";
    if (!section || !alone || app.pick) chooseDays(monthName(m), `${m}-01`, `${m}-31`, sheet);
  }
  function onyear(y: string) {
    asked = y;
    const section = find(months.find(([m]) => m.startsWith(y))![0]);
    if (section) jump(section, HEAD);
  }
  const thisYear = (day: string) => day.slice(0, 4) === today().slice(0, 4);
  const monthName = (m: string) => date(`${m}-01`, thisYear(m) ? { month: "long" } : { month: "long", year: "numeric" });

  /** The landmark a day lies in, and whether it is the first such day on the way down. Asked for the days drawn, not for all. */
  const around = (n: Note, last = today()) => notes.landmarks.findLast((l) => l !== n && n.date >= l.span!.from && n.date <= (l.span!.to ?? last));
  function inside(n: Note) {
    const landmark = around(n);
    return landmark && { landmark, first: days.find((d) => d.date <= (landmark.span!.to ?? today()) && around(d) === landmark) === n };
  }
  const elsewhere = $derived(size === "full" ? new Map(group(notes.all.filter((n) => placed(n) && n.kind === "note"), (n) => month(n.date))) : new Map<string, Note[]>());
  function also(m: string, own: Note[]) {
    const led = new Set(own.flatMap((n) => [n, ...notes.links(n.id)]));
    return (elsewhere.get(m) ?? []).filter((n) => !led.has(n) && !days.includes(n)).slice(0, 6);
  }
  const away = (n: Note) => notes.links(n.id).filter((x) => notes.partOf(x) !== notes.partOf(n)).slice(0, 3);
  function body(n: Note) {
    if (n.kind !== "day" && n.gist) return { some: [n.gist], all: true };
    const text = prose(notes.text(n.id) ?? "");
    return opening(text.length ? text : n.start ? [n.start] : [], 140);
  }
  const ready = $derived(size !== "full" || days.slice(0, 5).every((n) => notes.text(n.id) !== undefined));

  const some = $derived(lifted.slice(0, 16));
  const words = $derived(w / zoom() >= 600);
  /** Drawn even when far away, so that the sheet can go there. */
  const first = $derived(app.pick && days.find(picked));
  /** Words longer than a line are broken. */
  const narrow = $derived(Math.max(7, Math.floor(((w / zoom() - 48) / 12 - 3.8) / 5.6)));
  const long = $derived(w / zoom() < 260 ? 8 : 15);
</script>

{#snippet strip()}<Strip {sheet} {w} {days} {year} {years} now={size === "full" ? at : undefined} {onmonth} {onyear} />{/snippet}

<!-- The comma stays with its name. -->
{#snippet named(n: Note, comma: boolean)}<span class="named"><button class="link" dir="auto" data-note={n.id} onclick={open}>{n.title}</button>{comma ? "," : ""}</span>{" "}{/snippet}

{#if !days.length}
  <Empty {sheet} {w} {h} />
{:else if size === "poster"}
  <Poster {sheet} {w} {h} text="{date(lifted[0]!.date, { day: 'numeric', month: 'short' })} {lifted[0]!.title}" />
{:else if size === "brief"}
  <Brief {sheet} {w} {h} of={[some, words, year]} poster="{date(some[0]!.date, { day: 'numeric', month: 'short' })} {some[0]!.title}" above={w / zoom() < 225 ? undefined : strip}>
    {#if words}
      <div class="words" data-opt data-yield>
        {#each { length: 12 }, i}
          <div>{#each (months.find(([m]) => m === `${year}-${String(i + 1).padStart(2, "0")}`)?.[1] ?? []).slice(0, 2).reverse() as n (n.id)}<button dir="auto" data-note={n.id} onclick={open}>{soft(n.title, narrow)}</button>{/each}</div>
        {/each}
      </div>
    {/if}
    <div class="days">
      {#each some as n (n.id)}
        <button class="short" data-opt data-row data-note={n.id} onclick={open}>
          <time datetime={n.date}><b>{Number(n.date.slice(8))}</b> {date(n.date, { month: "short" }).slice(0, 3)}</time>
          <span><strong dir="auto">{soft(n.title, long)}</strong>{#if said(n)}<small dir="auto">{said(n)}</small>{/if}{#if more(n)}<small dir="auto" data-more>{more(n)}</small>{/if}</span>
        </button>
      {/each}
    </div>
  </Brief>
{:else}
  <Scroll {sheet} name="year" {w} {h} of={[months, year]} {ready} {onmove} scales={[1.8, 1.6, 1.4, 1.3, 1.2, 1.1]}>
    <div class="year" bind:this={list} {@attach arrows}>
      <div class="top" data-over>{@render strip()}</div>
      {#each months as [m, own], i (m)}
        <section data-month={m}>
          {#each own.length ? pieces(own, PIECE) : [[]] as some, p}
            <Later of={ids(some)} height={some.length * 130 + (p ? 0 : 130)} now={i + p < 2 || some.includes(first!)}>
              {#if !p}<h2>{date(`${m}-01`, { month: "long" })}{#if !thisYear(m)}{" "}<small>{m.slice(0, 4)}</small>{/if}</h2>
                {const told = $derived(news.filter((n) => month(n.date) === m).slice(0, 3))}
                {#if told.length}<p class="also news">In the news {#each told as n (n.id)}<button class="link" dir="auto" data-note={n.id} onclick={open}>{n.title}</button>{/each}</p>{/if}
              {/if}
              {#each some as n, j (n.id)}
                {const k = $derived(inside(n))}
                {const refs = $derived(away(n))}
                {const text = $derived(body(n))}
                {const next = $derived(own[p * PIECE + j + 1] ?? months[i + 1]?.[1][0])}
                <div class={["day", { in: k }]} data-note={n.id} data-place={n.id} style:--gap="{next ? Math.min(26, daysBetween(n.date, next.date)) : 0}px">
                  <time datetime={n.date}><b>{Number(n.date.slice(8))}</b> {date(n.date, { weekday: "short" }).slice(0, 3)}</time>
                  <div class="told">
                    {#if k?.first}<p class="mark">{k.landmark.title}, {date(k.landmark.span!.from)} to {k.landmark.span!.to ? date(k.landmark.span!.to) : "now"}</p>{/if}
                    <h3 dir="auto"><button onclick={() => (n.kind === "day" && w / zoom() > 440 ? chooseNote(n, sheet) : run("open", n.id))}>{soft(n.title)}</button></h3>
                    {#each text.some as p}<p dir="auto">{p}</p>{/each}
                    {#if !text.all}<button class="link" onclick={() => run("open", n.id)}>Read all of it</button>{/if}
                  </div>
                  {#if refs.length}
                    <div class="refs">
                      {#each refs as x (x.id)}<button data-whole data-note={x.id} onclick={open}><b dir="auto">{x.title}</b>{#if notes.partOf(x) && !notes.partOf(x)!.folders.includes("*")}{" "}<span>{notes.partOf(x)!.title}</span>{/if}</button>{/each}
                    </div>
                  {/if}
                </div>
              {/each}
              {const others = $derived(!own.length || (p + 1) * PIECE < own.length ? [] : also(m, own))}
              {#if others.length}<p class="also">Also written in {date(`${m}-01`, { month: "long" })}: {#each others as n, i (n.id)}{@render named(n, i < others.length - 1)}{/each}</p>{/if}
            </Later>
          {/each}
        </section>
      {/each}
      {#if days.length > 6}<div class="end">{part ? `The first day in ${part.title}` : "The first day"}</div>{/if}
    </div>
  </Scroll>
{/if}

<style>
  /* In short: every month has the names of what happened in it. */
  .words { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); margin-bottom: 16px; }
  .words > div + div { border-left: 1px solid var(--line); }
  .words button { display: block; width: 100%; padding: 3px 3px 3px 5px; font-size: 14px; line-height: 16px; font-weight: 620; font-stretch: 76%; border-radius: 2px; hyphens: manual; }
  .words button:hover { color: var(--blue); }
  .words button:global([data-lit]) { background: var(--pen); text-decoration: none; }
  .days { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr)); gap: 18px 24px; padding-top: 10px; align-content: start; }
  .short { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0 12px; align-items: start; width: 100%; padding-block: var(--air, 0px); }
  .short time { font-size: 13px; line-height: 16px; color: var(--sub); text-align: center; min-width: 40px; }
  .short time b { display: block; font-size: 36px; line-height: 34px; font-weight: 740; letter-spacing: -.06em; color: var(--ink); }
  .short strong { display: block; font-size: 18px; line-height: 22px; font-weight: 650; letter-spacing: -.02em; padding-top: 4px; }
  .short small { display: block; color: var(--sub); font-size: 15px; line-height: 21px; margin-top: 3px; }
  .short:hover strong { color: var(--blue); }
  .short:global([data-lit]) { text-decoration: none; }
  .short:global([data-lit]) strong { text-decoration: underline var(--pen) .5em; text-underline-offset: -.3em; text-decoration-skip-ink: none; }
  @container (max-width: 224px) { .short { grid-template-columns: minmax(0, 1fr); } .short time { justify-self: start; text-align: start; } }
  small:global([hidden]) { display: none; }

  /* Every day. Never wider than one can read across, with its links in reach. */
  .year { --side: 128px; padding-bottom: 24px; overflow-wrap: anywhere; }
  .top { position: sticky; top: 0; z-index: 2; background: var(--bg); margin: 0 calc(-1 * var(--p)); padding: 4px var(--p) 6px; }
  section, .end { position: relative; padding-left: var(--side); max-width: 1060px; margin: 0 auto; }
  section::before { content: ""; position: absolute; left: calc(var(--side) - 31px); top: 0; bottom: 0; width: 3px; background: var(--ink); }
  h2 { font-size: clamp(44px, 8.6cqi, 84px); line-height: 1; font-weight: 750; font-stretch: 112%; letter-spacing: -.05em; padding: 26px 0 14px; position: relative; z-index: 1; /* above the colour of a chosen day */ }
  h2 small { font-size: .36em; font-weight: 600; letter-spacing: -.02em; color: var(--sub); margin-left: .6em; }
  .day { position: relative; padding: 4px 0 calc(24px + var(--gap)); }
  time { position: absolute; left: calc(-1 * var(--side)); width: calc(var(--side) - 46px); text-align: right; font-size: 14px; line-height: 18px; color: var(--sub); }
  time b { display: block; font-size: 38px; line-height: 34px; font-weight: 700; letter-spacing: -.04em; color: var(--ink); }
  .short time { position: static; width: auto; }
  .day::before { content: ""; position: absolute; left: -38px; top: 12px; width: 17px; height: 17px; border-radius: 50%; background: var(--ink); border: 3px solid var(--bg); z-index: 1; }
  .in::after { content: ""; position: absolute; left: -35px; top: 0; bottom: 0; width: 11px; background: var(--blue); }
  h3 { font-size: 22px; line-height: 28px; font-weight: 650; letter-spacing: -.02em; overflow-wrap: anywhere; }
  h3 button:hover { color: var(--blue); }
  .day p { font-size: 17px; line-height: 27px; max-width: 62ch; margin-top: 4px; text-wrap: var(--wrap, pretty); }
  .day .mark { color: var(--blue); font-weight: 600; font-size: 15px; margin: 0 0 4px; }
  .day:global([data-lit]) { text-decoration: none; background: var(--pen); box-shadow: 0 0 0 12px var(--pen); border-radius: 2px; padding-bottom: 6px; margin-bottom: calc(18px + var(--gap)); }
  .day:global([data-lit]) :is(.mark, time, .refs button, .refs span) { color: var(--ink); }
  .day:global([data-lit])::before { background: var(--blue); }
  .refs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .refs button { padding: 4px 11px; box-shadow: inset 0 0 0 1px var(--line); font-size: 14px; font-weight: 550; color: var(--blue); }
  .refs button:hover { background: var(--soft); }
  .refs button:global([data-lit]) { background: var(--pen); text-decoration: none; color: var(--ink); }
  .refs b { font-weight: inherit; }
  .refs span { margin-left: 2px; color: var(--sub); font-weight: 400; }
  .refs button:global([data-lit]) span { color: var(--ink); }
  .also { font-size: 15px; color: var(--sub); padding: 0 0 26px; max-width: 62ch; }
  .named { white-space: nowrap; }
  .named button { white-space: normal; }
  .news button { display: block; }
  .end { padding-bottom: 8px; color: var(--sub); font-size: 15px; }
  .end::before { content: ""; display: block; width: 17px; height: 3px; margin: 0 0 12px -38px; background: var(--ink); }
  @container (min-width: 860px) {
    .day { display: flex; gap: 36px; min-height: 88px; }
    .told { flex: 1; }
    .year:has(.refs) .told { max-width: calc(100% - 300px); }
    .refs { flex: 0 0 264px; margin: 0; flex-direction: column; align-items: flex-start; }
  }
  @container (max-width: 700px) {
    .year { --side: 86px; }
    time b { font-size: 31px; line-height: 30px; }
    .day::before { left: -38px; top: 9px; }
  }
</style>
