<script lang="ts">
  import { untrack } from "svelte";
  import type { Json, Minna, Question, Sheet } from "../../types.ts";
  import type { Memory } from "./memory.svelte.ts";
  import { deck, next, wait } from "./session.ts";

  interface Props { sheet: Sheet; w: number; h: number }
  /** Kept in `remembered`, so a reload changes nothing. `last` is when the newest answer was given. */
  interface Session { ids: string[]; done: Record<string, { ok: boolean; days: number }>; guess: string; shown: boolean; last: number }

  const { minna, memory, first, page }: { minna: Minna; memory: Memory; first: Props; page: string } = $props();
  let { sheet, w, h } = $state.raw(untrack(() => first));
  export const update = (props: Props) => void ({ sheet, w, h } = props);

  let part = $state.raw("");
  let ready = $state.raw(false);
  let all = $state.raw<Question[]>([]);
  let own = $state.raw<Question[]>([]);
  let kept = $state.raw<Session | null>(null);
  let now = $state.raw(Date.now());
  let busy = false;

  // What the app knows is followed with `watch`, as in any plugin. Each on its own: a letter in the guess must not go through all questions.
  $effect(() => {
    const { id, part: mine } = sheet;
    return minna.watch(
      () => (id === page ? minna.state.remembered["flashcards/part"] : mine),
      (is) => (part = String(is ?? "")),
    );
  });
  $effect(() => {
    const of = part;
    return minna.watch(
      () => {
        const { ready, all } = minna.questions;
        const notes = of && new Set(minna.notes.of(of).map((n) => n.id));
        return { ready, all, own: notes ? all.filter((q) => notes.has(q.note)) : all };
      },
      (is) => ({ ready, all, own } = is),
    );
  });
  const key = $derived(`flashcards/session ${part}`);
  $effect(() => {
    const at = key;
    return minna.watch(
      () => minna.state.remembered[at],
      (is) => (kept = (is ?? null) as unknown as Session | null),
    );
  });

  const byId = $derived(new Map(all.map((q) => [q.id, q])));
  const waiting = $derived(memory.cards ? deck(own, memory.cards, now) : []);
  const session = $derived.by((): Session => {
    const left = kept?.ids.filter((id) => byId.has(id)) ?? [];
    // What is finished stays until the day is over.
    const over = left.every((id) => kept!.done[id]) && new Date(kept?.last ?? 0).toDateString() !== new Date(now).toDateString();
    return kept && left.length && !over ? { ...kept, ids: left } : { ids: waiting.map((q) => q.id), done: {}, guess: "", shown: false, last: 0 };
  });
  const asked = $derived(session.ids.map((id) => byId.get(id)!));
  const at = $derived(asked.findIndex((q) => !session.done[q.id]));
  const q = $derived(asked[at]);
  const note = $derived(q && minna.notes.get(q.note));
  const from = $derived(note && minna.notes.partOf(note));
  const right = $derived(asked.filter((q) => session.done[q.id]?.ok).length);
  const soon = $derived(memory.cards && next(own, memory.cards, now));

  /** Question and answer side by side. */
  const beside = $derived(w >= 720);
  const letters = $derived(Math.max(20, Math.min(30, (beside ? w * 0.45 : w) * 0.064)));
  const small = $derived(w < 280 || h < 280);
  const NUMBERS = ["None", "One", "Two", "Three", "Four", "Five"];
  const spoken = $derived(at < 0 && right === asked.length ? "All of them." : right ? `${NUMBERS[right]} of ${NUMBERS[asked.length]!.toLowerCase()}.` : "All to meet again.");

  const save = (some: Partial<Session>) => minna.remember(key, { ...session, ...some } as unknown as Json);
  const again = () => {
    now = Date.now();
    minna.remember(key, null);
  };
  function done() {
    again();
    minna.go(String(minna.state.remembered["flashcards/from"] ?? "today"));
  }
  async function rate(ok: boolean) {
    if (!q || busy) return;
    busy = true;
    try {
      const { days } = await memory.answer(q.id, ok);
      save({ done: { ...session.done, [q.id]: { ok, days } }, guess: "", shown: false, last: Date.now() });
    } catch (e) {
      console.error(e);
      minna.say("That answer could not be saved. Try again.");
    } finally {
      busy = false;
    }
  }
  function onkeydown(e: KeyboardEvent) {
    if (!session.shown || !q || e.ctrlKey || e.metaKey || e.altKey || e.repeat || !["1", "2"].includes(e.key)) return;
    e.preventDefault();
    void rate(e.key === "2");
  }

  const sentence = (text: string) => (/[.?!)]$/.test(text) ? text : `${text}.`);

  /** Whatever is next has the focus, unless somebody writes elsewhere. */
  const focus = (el: HTMLElement) => {
    if (!document.activeElement?.closest("input, textarea, [contenteditable]")) el.focus({ preventScroll: true });
  };
  /** The largest letters that fit in the box around it. */
  const fit = (..._again: number[]) => (el: HTMLElement) => {
    const box = el.parentElement!;
    const measure = () => {
      let [low, high] = [13, 168];
      while (high - low > 1) {
        const size = (low + high) / 2;
        el.style.fontSize = `${size}px`;
        if (el.offsetHeight <= box.clientHeight && el.scrollWidth <= box.clientWidth) low = size;
        else high = size;
      }
      el.style.fontSize = `${Math.floor(low)}px`;
      box.style.overflow = low < 14 ? "auto" : ""; // only a text too long for any size scrolls
    };
    measure();
    if (document.fonts.status !== "loaded") void document.fonts.ready.then(measure);
  };
</script>

<svelte:window onfocus={() => (now = Date.now())} />

{#snippet lines()}
  <div class="dots" aria-hidden="true">
    {#each asked as one, i (one.id)}<i class={{ on: session.done[one.id]?.ok, now: i === at }}></i>{/each}
  </div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
<div class={["quiz", { beside, small, short: h < 430 && !beside }]} data-panel tabindex="-1" {onkeydown}>
  {#if memory.lost}
    <div class="ask"><p class="when">Your earlier answers could not be read, so nothing is asked now. Start Minna again to try once more.</p></div>
  {:else if ready && memory.cards && !asked.length}
    <div class="ask">
      <div class="box"><h1 class="big" {@attach fit(w, h)}>{own.length ? "Nothing to ask today." : "No questions yet."}</h1></div>
    </div>
    {#if !small}
      <div class="reply">
        {#if soon}
          <p>{soon.count === 1 ? "One question rests" : `${soon.count} questions rest`}. The next one comes back {wait(soon.days).toLowerCase()}, just before you would forget it.</p>
        {:else}
          <p>Write one in any note, on a line of its own:</p>
          <p class="example">the tide :: la marea</p>
          <p>It is asked here, and comes back just before you would forget it.</p>
        {/if}
        {#if sheet.id === page}<div class="acts"><button class="btn" {@attach focus} onclick={done}>Done</button></div>{/if}
      </div>
    {/if}
  {:else if ready && memory.cards && small}
    <div class="ask">
      <div class="box"><p class="big" {@attach fit(w, h)}>{q ? q.front : spoken}</p></div>
      {#if q && h > 130}<div class="acts"><button class="btn light" onclick={() => minna.run("quiz", part)}>{at ? "Go on" : "Answer"}</button></div>
      {:else if !q && waiting.length && h > 130}<div class="acts"><button class="btn light" onclick={again}>{NUMBERS[waiting.length]} more</button></div>{/if}
    </div>
  {:else if ready && memory.cards && q}
    {#key q.id}
      <div class="ask">
        <p class="when">Question {at + 1} of {asked.length}{from ? `, from ${from.title}` : ""}</p>
        <div class="box"><h1 class="big" lang={(q.kind === "pair" && from?.lang) || undefined} {@attach fit(w, h)}>{q.front}</h1></div>
        {@render lines()}
      </div>
      <div class="reply">
        {#if session.shown}
          {#if session.guess.trim()}<p class="when">You wrote “{session.guess.trim()}”</p>{/if}
          <div class="box answer" role="status"><p class="big" {@attach fit(w, h)}>{q.back}</p></div>
          {#if note}
            <div class="source">
              {#if q.from && q.from !== q.back}<p>{q.from}</p>{/if}
              <button class="link" onclick={() => minna.run("open", note.id)}>{note.title}</button>
            </div>
          {/if}
          <div class="acts">
            <button class="btn alt" title="1" aria-keyshortcuts="1" onclick={() => rate(false)}>Didn't</button>
            <button class="btn" title="2" aria-keyshortcuts="2" {@attach focus} onclick={() => rate(true)}>Knew it</button>
          </div>
        {:else}
          <form onsubmit={(e) => { e.preventDefault(); save({ shown: true }); }}>
            <input
              value={session.guess} placeholder="Write a guess, or just think" aria-label="Your guess" autocomplete="off" spellcheck="false" style:font-size="{letters}px"
              oninput={(e) => save({ guess: e.currentTarget.value })} {@attach focus}
            />
            <div class="acts"><button class="btn">Show the answer</button></div>
          </form>
        {/if}
      </div>
    {/key}
  {:else if ready && memory.cards}
    <div class="ask">
      <p class="when">That is it for now</p>
      <div class="box"><h1 class="big" {@attach fit(w, h)}>{spoken}</h1></div>
      {@render lines()}
    </div>
    <div class="reply">
      <p>{right === asked.length ? "They come back later, further apart." : "The ones you missed come back tomorrow. That is how they stick."}</p>
      <ul>
        {#each asked as one (one.id)}
          {const { ok, days } = $derived(session.done[one.id]!)}
          <li>
            <button class={{ ok }} onclick={() => minna.run("open", one.note)}>{one.front}</button>
            <span>{sentence(one.back)} {wait(days)}.</span>
          </li>
        {/each}
      </ul>
      <div class="acts">
        {#if sheet.id === page}<button class="btn" {@attach focus} onclick={done}>Done</button>{/if}
        {#if waiting.length}<button class="btn alt" onclick={again}>{NUMBERS[waiting.length]} more</button>{/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .quiz { display: grid; grid-template-rows: repeat(2, minmax(0, 1fr)); min-height: 0; font-stretch: 100%; outline: 0; }
  .quiz.beside { grid-template: minmax(0, 1fr) / minmax(0, 1.2fr) minmax(0, 1fr); }
  .quiz.small { grid-template-rows: minmax(0, 1fr); }
  .ask, .reply { display: flex; flex-direction: column; gap: 12px; min-width: 0; min-height: 0; padding: 20px var(--p) calc(var(--p) * .9); }
  .ask { padding-top: 8px; background: var(--panel); color: #fff; }
  .ask :focus-visible { outline-color: #fff; }
  .reply { background: var(--bg); color: var(--ink); }
  .beside .reply { padding-top: 8px; }
  .when { flex: none; font-size: 16px; color: var(--psub); }
  .reply .when { color: var(--sub); }
  .box { flex: 1; min-height: 0; }
  .big { font-weight: 720; line-height: 1.02; letter-spacing: -.045em; text-wrap: balance; }
  .answer { color: var(--blue); animation: born .16s ease-out; }
  @keyframes born { from { opacity: 0; } }
  .dots { flex: none; display: flex; align-items: center; gap: 7px; height: 12px; }
  .dots i { flex: 0 1 64px; height: 3px; border-radius: 2px; background: #ffffff85; }
  .dots .on { height: 12px; background: #fff; }
  .dots .now { height: 6px; background: #fff; }
  form { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  input { width: 100%; margin: auto 0; padding: 8px 0 10px; border-bottom: 3px solid var(--blue); border-radius: 0; line-height: 1.2; font-weight: 550; letter-spacing: -.03em; }
  input::placeholder { color: var(--sub); opacity: 1; }
  input:focus { outline: 0; border-bottom-width: 5px; padding-bottom: 8px; }
  .source { flex: none; font: 400 18px/27px var(--read); }
  .source .link { font: 600 16px/26px Mona, sans-serif; }
  .acts { flex: none; display: flex; gap: 10px; margin-top: auto; }
  .acts .btn { flex: 1 1 0; max-width: 240px; height: 52px; padding: 0 10px; font-size: 17px; text-align: center; }
  .btn.light { background: #fff; color: var(--panel); }
  .reply > p:not(.when, .example) { font-size: 18px; line-height: 27px; }
  .reply > .example { font: 400 22px/32px var(--read); color: var(--blue); }
  ul { flex: 1; min-height: 0; overflow: auto; }
  li { padding: 10px 0; border-top: 1px solid var(--line); }
  li button { font-size: 19px; line-height: 25px; font-weight: 380; letter-spacing: -.015em; }
  li button.ok { font-weight: 760; }
  li button:hover { color: var(--blue); }
  li span { display: block; margin-top: 2px; font-size: 15px; line-height: 23px; color: var(--sub); }
  .short :is(.source, .dots, ul) { display: none; }
  .short :is(.ask, .reply) { gap: 6px; padding-block: 10px 12px; }
  .short .ask { padding-top: 0; }
  .short .acts .btn { height: 40px; }
  .small .big { line-height: 1.1; letter-spacing: -.03em; }
</style>
