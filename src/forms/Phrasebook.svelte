<script lang="ts">
  import { arrows } from "../arrows.ts";
  import { notes, questions } from "../notes.svelte.ts";
  import { get, run } from "../registry.svelte.ts";
  import { app, choose, remember } from "../state.svelte.ts";
  import type { Question, Sheet } from "../types.ts";
  import { date, today } from "../ui.ts";
  import { folderOf, ids, notesOf, open } from "./about.ts";
  import Empty from "./Empty.svelte";
  import { level, now, shrink } from "./fit.ts";
  import Form from "./Form.svelte";
  import Later from "./Later.svelte";
  import Poster from "./Poster.svelte";
  import Scroll from "./Scroll.svelte";
  import { group, pieces, reach, said, soft, talks, tight } from "./words.ts";

  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  const size = $derived(level("phrasebook", w, h));
  const part = $derived(notes.part(sheet.part ?? ""));
  const own = $derived(notesOf(sheet));
  const mine = $derived.by(() => {
    const mine = new Set(own.map((n) => n.id));
    const also = new Set(part?.about ? notes.gather(part.about)?.questions : []);
    return questions.all.filter((q) => mine.has(q.note) || also.has(q.id));
  });
  const pairs = $derived(mine.filter((q) => q.kind === "pair"));
  /** Phrases to say, or questions about the notes. */
  const speech = $derived(pairs.length > 0);
  const lang = $derived((speech && part?.lang) || undefined);
  const phrases = $derived(pairs.filter((q) => q.when));
  const words = $derived(pairs.filter((q) => !q.when).sort((a, b) => known(a) - known(b)));
  const asked = $derived(speech ? [] : mine);

  // The heavier the letters, the better it is known. What nobody has asked about yet is new.
  const known = (q: Question) => questions.known[q.id] ?? 0.2;
  const weight = (q: Question) => Math.round(280 + known(q) * 600);
  /** The note a phrase leads to: the chosen one, if it is one of several. */
  const leads = (q: Question) => q.near.find((id) => app.pick?.notes.includes(id)) ?? q.near[0] ?? (q.kind === "pair" ? undefined : q.note);

  // One at a time on the strong panel, the least known first. A chosen phrase, or what belongs to what is chosen, comes before that.
  let turn = $state(0);
  let shown = $state(false);
  const cards = $derived.by(() => {
    // Of those known as little the last one, since the first ones are already read right below.
    const some = (phrases.length ? phrases : speech ? words : asked).toReversed().sort((a, b) => known(a) - known(b)).slice(0, 7);
    const pick = app.pick;
    const chosen = pick ? mine.filter((q) => q.front === pick.label || pick.notes.includes(leads(q) ?? "")).slice(0, 7) : [];
    return chosen.length ? chosen : some;
  });
  const card = $derived(cards[turn % cards.length]);
  const from = $derived(card && (speech ? card.when || "A word to know" : (notes.get(card.note)?.title ?? "")));
  $effect.pre(() => {
    void cards;
    shown = false;
  });

  function next() {
    if (shown && cards.length > 1) turn = (turn + 1) % cards.length;
    shown = !shown;
  }

  let shut = $state(false);
  let peeked = $state.raw(new Set<string>());
  function say(q: Question) {
    if (shut && !peeked.has(q.id)) return void (peeked = new Set([...peeked, q.id]));
    if (q.kind !== "pair") return run("open", q.note);
    const days = q.near.flatMap((id) => notes.links(id)).filter((n) => n.kind === "day");
    choose({ label: q.front, notes: [...new Set([...(q.near.length ? q.near : [q.note]), ...days.map((n) => n.id)])], from: sheet.id });
  }

  const conversations = $derived(size === "full" ? Object.assign({}, ...[...new Set(phrases.map((q) => q.note))].map((id) => talks(notes.text(id) ?? ""))) : {}) as ReturnType<typeof talks>;
  const ready = $derived(mine.length > 0 && (size !== "full" || phrases.slice(0, 1).every((q) => notes.text(q.note) !== undefined)));
  const folders = $derived((part?.folders.length ?? 2) > 1);
  function topic(q: Question) {
    const n = notes.get(q.note);
    if (!n) return "";
    if (folders) return folderOf(n);
    return date(n.date, n.date.slice(0, 4) === today().slice(0, 4) ? { month: "long" } : { month: "long", year: "numeric" });
  }
  /** They keep their order, so that nothing moves away from the reader when the first phrase of one is taken out. */
  const order: string[] = [];
  const sections = $derived.by(() => {
    const some = group(speech ? phrases : asked, (q) => (speech ? q.when : topic(q)));
    order.push(...some.map(([name]) => name).filter((name) => !order.includes(name)));
    return some.sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
  });
  const piles = $derived(
    (
      [
        ["Still new", 0, 0.45],
        ["Getting there", 0.45, 0.8],
        ["You know these", 0.8, 2],
      ] as const
    ).flatMap(([title, low, high]) => {
      const list = words.filter((q) => known(q) >= low && known(q) < high);
      return list.length ? [{ title, low, list }] : [];
    }),
  );
  /** Kept, since one may come back to a word far down. */
  const more = $derived(`words:${sheet.id}`);
  const many = $derived(Number(app.remembered[more] ?? 40));
  const readings = $derived(speech ? own.filter((n) => said(n) && !pairs.some((q) => q.note === n.id)) : []);
</script>

{#snippet hero(q: Question)}
  <p class="when" dir="auto">{from === q.front ? "" : from}</p>
  <p class={["big", reach(q.front)]} dir="auto" {lang} style:font-weight={speech ? weight(q) : undefined} style:--tight={tight(q.front, 30, 1.3)}><button data-note={leads(q)} onclick={() => say(q)}>{soft(q.front)}</button></p>
  <p class="answer" aria-live="polite">{#if shown}<span dir="auto">{q.back}</span>{/if}</p>
  <div class="acts">
    <!-- One button that changes, so that the keyboard stays on it. -->
    <button class="btn" onclick={next}>{shown && cards.length > 1 ? "Another one" : `${shown ? "Hide" : "Show"} the ${speech ? "meaning" : "answer"}`}</button>
    {#if mine.length > 4 && get("command", "quiz")}<button class="btn alt" onclick={() => run("quiz", part?.id)}>Five questions</button>{/if}
  </div>
{/snippet}
{#snippet line(q: Question)}
  {const hidden = $derived(shut && !peeked.has(q.id))}
  <button class={["line", { hidden }]} data-note={leads(q)} aria-pressed={speech ? app.pick?.label === q.front : undefined} onclick={() => say(q)}>
    <b dir="auto" {lang} style:font-weight={speech ? weight(q) : undefined}>{soft(q.front)}</b>
    <span dir="auto" aria-hidden={hidden}>{soft(q.back)}</span>
    {#if hidden}<i>Show the {speech ? "meaning" : "answer"}</i>{/if}
  </button>
{/snippet}
{#snippet section(name: string, list: Question[], first: boolean)}
  {#each pieces(list, 40) as some, i}
    <Later of={ids(some)} height={some.length * 75} now={first && !i}>
      <section>
        <h3 dir="auto">{i ? "" : soft(name)}</h3>
        <div>
          <div role="list" aria-label={name}>{#each some as q, j (q.id)}<div role="listitem" data-place={q.id} aria-setsize={list.length} aria-posinset={i * 40 + j + 1}>{@render line(q)}</div>{/each}</div>
          {#if speech && conversations[name] && (i + 1) * 40 >= list.length}
            <ul class="talk" aria-label="{name}, a conversation">{#each conversations[name] as t}<li data-whole dir="auto" class={{ me: t.me }} {lang}>{t.text}</li>{/each}</ul>
          {/if}
        </div>
      </section>
    </Later>
  {/each}
{/snippet}

{#if !card}
  <Empty {sheet} {w} {h} waits={own.length > 0 && !questions.ready} title={own.length ? "No questions yet" : undefined} text={own.length ? "Questions and phrases in these notes show up here." : undefined} />
{:else if size === "poster"}
  <Poster {sheet} {w} {h} text={card.front} panel {lang} />
{:else if size !== "full"}
  <Form panel {ready}><div class="hero brief" {@attach shrink(now(w, h, card, shown))}>{@render hero(card)}</div></Form>
{:else}
  <Scroll {sheet} name="phrasebook" {w} {h} of={[mine, own, conversations, shown, questions.known]} {ready} scales={[]}>
    <div class="book">
      <div class="hero panel">{@render hero(card)}</div>
      <div {@attach arrows}>
        {#if phrases.length || asked.length}
          <div class="bar">
            <h2>{speech ? "What to say" : "All the questions"}</h2>
            <button class="link" onclick={() => { shut = !shut; peeked = new Set(); }}>{shut ? "Show" : "Hide"} the {speech ? "meanings" : "answers"}</button>
          </div>
          {#each sections as [name, list], i (name)}{@render section(name, list, !i)}{/each}
        {/if}
        {#if words.length}
          <div class="bar"><h2>Words</h2><span class="quiet">The heavier the letters, the better you know it</span></div>
          <div class={["words", { one: piles.length === 1 }]}>
            {#each piles as { title, low, list } (title)}
              <div class={{ mid: low === 0.45, done: low === 0.8 }}>
                <h3>{title}</h3>
                <ul>{#each list.slice(0, many) as q (q.id)}<li data-place={q.id}><button {lang} data-note={leads(q)} dir="auto" style:font-weight={weight(q)} onclick={() => say(q)}>{soft(q.front)}</button> <span dir="auto">{soft(q.back)}</span></li>{/each}</ul>
              </div>
            {/each}
          </div>
          {#if piles.some((p) => p.list.length > many)}<button class="link all" onclick={() => remember(more, many + 300)}>Show more words</button>{/if}
        {/if}
        {#if readings.length}
          <div class="bar"><h2>Your notes</h2></div>
          <div class="notes">{#each readings.slice(0, 60) as n (n.id)}<button data-place={n.id} data-note={n.id} onclick={open}><b dir="auto">{soft(n.title)}</b> <span dir="auto">{said(n)}</span></button>{/each}</div>
        {/if}
      </div>
    </div>
  </Scroll>
{/if}

<style>
  .hero { display: flex; flex-direction: column; }
  .when { font-size: 16px; color: var(--sub); }
  .big { font-size: calc(var(--big) * var(--tight) * var(--k, 1)); line-height: 1.04; letter-spacing: -.035em; font-weight: 600; margin: 12px 0 14px; overflow-wrap: anywhere; }
  .big button { letter-spacing: inherit; line-height: inherit; text-wrap: balance; }
  .big button:hover { text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: .12em; }
  .answer { font-size: 22px; line-height: 30px; min-height: 30px; text-wrap: balance; }
  .answer span { animation: born .16s ease-out; }
  .acts { display: flex; flex-wrap: wrap; gap: 10px; margin-top: auto; padding-top: 20px; }
  @keyframes born { from { opacity: 0; } }

  /* Alone on its sheet */
  .brief { --big: clamp(27px, min(15cqi, 27cqh), 140px); height: 100%; overflow: hidden; padding: 2px var(--p) calc(var(--p) * .7); }
  .brief .when { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; }
  .brief .big { margin: 6px 0 8px; overflow-wrap: normal; }
  .brief .answer { font-size: calc(clamp(17px, 4.4cqi, 24px) * max(.75, var(--k, 1))); line-height: 1.25; min-height: 28px; }
  .brief .acts { padding-top: 10px; gap: 8px; }
  .brief .btn { height: auto; min-height: 38px; padding: 6px 14px; line-height: 20px; white-space: normal; }
  @container (max-width: 330px) { .brief .btn { padding: 6px 8px; font-size: 13.5px; } }
  @container (max-height: 225px) { .brief .when { display: none; } .brief .big { margin: 0; } .brief .high { padding-top: .14em; } .brief .answer { min-height: 24px; font-size: 17px; } }
  @container (max-width: 290px) and (max-height: 260px) { .brief .alt { display: none; } }

  /* First in the book */
  .book { overflow-wrap: anywhere; min-height: 100cqh; display: flex; flex-direction: column; padding-bottom: 56px; }
  .book .hero { --big: clamp(43px, min(7.6cqi, 14cqh), 128px); flex: 1 0 auto; min-height: clamp(200px, 38cqh, 250px); max-height: 540px; margin: 0 calc(-1 * var(--p)); padding: 26px var(--p) 28px; }
  .bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 16px; padding: 28px 0 0; }
  h2 { font-size: 24px; line-height: 30px; font-weight: 650; letter-spacing: -.02em; }
  section { padding-top: 26px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px 32px; }
  section h3 { font-size: 17px; font-weight: 600; color: var(--blue); padding-top: 5px; }
  .line { display: block; position: relative; width: 100%; padding: 3px 0 13px; border-radius: 3px; }
  .line b { display: block; font-size: 27px; line-height: 34px; font-weight: 550; letter-spacing: -.022em; text-wrap: var(--wrap, pretty); }
  .line span { display: block; font-size: 17px; line-height: 25px; color: var(--sub); }
  .line:hover b { color: var(--blue); }
  .hidden span { visibility: hidden; }
  .hidden i { position: absolute; left: 0; bottom: 13px; width: 9em; height: 25px; overflow: hidden; text-indent: 99em; white-space: nowrap; background: linear-gradient(var(--line), var(--line)) 0 60% / 100% 2px no-repeat; }
  .line:global([data-lit]) { text-decoration: none; background: var(--pen); box-shadow: inset 4px 0 var(--blue); padding-left: 14px; margin-left: -14px; width: calc(100% + 14px); }
  .line:global([data-lit]) span { color: var(--ink); }
  .talk { display: grid; gap: 6px; margin: 6px 0 12px; justify-items: start; }
  .talk li { padding: 9px 15px; border-radius: 4px 16px 16px; background: var(--soft); font-size: 17px; max-width: 88%; }
  .talk .me { justify-self: end; border-radius: 16px 4px 16px 16px; background: var(--panel); color: #fff; }
  .words { display: grid; gap: 24px 32px; padding-top: 16px; }
  .words h3 { font-size: 16px; font-weight: 600; padding-bottom: 6px; border-bottom: 3px solid var(--blue); margin-bottom: 8px; }
  .words .mid h3 { border-color: color-mix(in srgb, var(--blue) 50%, var(--bg)); }
  .words .done h3 { border-color: var(--line); }
  li button { font-size: 19px; line-height: 30px; letter-spacing: -.01em; border-radius: 3px; }
  li button:hover { text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: .12em; }
  li span { color: var(--sub); font-size: 16px; margin-left: 4px; }
  .all { margin-top: 14px; }
  .notes { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 0 32px; padding-top: 10px; }
  .notes button { display: block; padding: 10px 0; border-top: 1px solid var(--line); border-radius: 0; }
  .notes b { display: block; font-size: 17px; font-weight: 600; }
  .notes span { color: var(--sub); }
  .notes button:hover b { color: var(--blue); }
  @container (min-width: 480px) {
    .words:not(.one) { grid-auto-flow: column; grid-auto-columns: 1fr; }
    .words:not(.one) li span { display: block; margin: -6px 0 4px; }
    .one ul { columns: 220px; column-gap: 32px; }
  }
  @container (min-width: 760px) { section { grid-template-columns: 190px minmax(0, 1fr); } section > div { max-width: 660px; } }
</style>
