<script lang="ts">
  import { untrack } from "svelte";
  import type { Json, Minna, Question, Sheet } from "../../types.ts";
  import type { Memory } from "./memory.svelte.ts";
  import { deck, FIVE, next, wait } from "./session.ts";

  interface Props { sheet: Sheet; w: number; h: number; opened?: boolean }
  /**
   * Kept in `remembered` by part, so a reload changes nothing. What has been answered is not in it: that is every answer in
   * the log after `since`, also one given in another sheet. `on` is what has been done with one question, and holds for no other.
   * `redo` is the question that is answered once more, because the last answer was wrong.
   */
  interface Round { ids: string[]; since: number; on?: { q: string; guess: string; shown?: boolean }; redo?: string }
  type Rounds = Record<string, unknown>;
  const ROUNDS = "flashcards/rounds";

  const { minna, memory, first, page }: { minna: Minna; memory: Memory; first: Props; page: string } = $props();
  let { sheet, w, h } = $state.raw(untrack(() => first));
  /** Somebody has asked for this quiz, and whatever comes first takes the focus. */
  let asks = untrack(() => !!first.opened);
  /** Somebody is answering here, so whatever is next takes the focus after what they pressed, but never from anything else. */
  let mine = false;
  export function update(props: Props) {
    ({ sheet, w, h } = props);
    if (props.opened) {
      asks = true;
      if (next_) take(next_);
    }
  }

  const part = $derived(sheet.part ?? String((sheet.data as { part?: string } | undefined)?.part ?? ""));
  /** Each space has a round of its own. That of the first one is where it was before there were several. */
  const key = $derived(part || (minna.state.arrangement.space ?? ""));
  let ready = $state.raw(false);
  let all = $state.raw<Question[]>([]);
  let own = $state.raw<Question[]>([]);
  let kept = $state.raw<unknown>();
  let busy = false;

  // What the app knows is followed with `watch`, as in any plugin. Each on its own: a letter in the guess must not go through all questions.
  $effect(() => {
    const of = part;
    return minna.watch(
      () => {
        const { ready, all } = minna.questions;
        return { ready, all, own: memory.of(of) };
      },
      (is) => ({ ready, all, own } = is),
    );
  });
  const rounds = () => ({ ...(minna.state.remembered[ROUNDS] as Rounds | null) });
  $effect(() => {
    const of = key;
    return minna.watch(
      () => rounds()[of],
      (is) => (kept = is),
    );
  });

  const byId = $derived(new Map(all.map((q) => [q.id, q])));
  const cards = $derived(memory.cards ?? {});
  const waiting = $derived(memory.cards ? deck(own, memory.cards, memory.now) : []);
  /**
   * What is remembered, as far as it still holds: questions that are gone are left out, with all that was done with them.
   * What is damaged, from an older Minna or from another log begins a new round.
   */
  const round = $derived.by((): Round => {
    const { ids: all, since, on, redo } = ((typeof kept === "object" && kept) || {}) as Partial<Record<keyof Round, unknown>>;
    const ids = Array.isArray(all) ? [...new Set<string>(all)].filter((id) => byId.has(id)).slice(0, FIVE) : [];
    const fresh = { ids: waiting.map((q) => q.id), since: memory.newest };
    if (!ids.length || typeof since !== "number" || !(since <= memory.newest)) return fresh;
    const answered = (id: unknown) => typeof id === "string" && ids.includes(id) && cards[id]?.entry! > since;
    // What is finished stays until the day is over.
    if (ids.every((id) => answered(id) && new Date(cards[id]!.at).toDateString() !== new Date(memory.now).toDateString())) return fresh;
    const { q, guess, shown } = (on ?? {}) as NonNullable<Round["on"]>;
    return {
      ids,
      since,
      ...(ids.includes(q) && { on: { q, guess: typeof guess === "string" ? guess : "", shown: !!shown } }),
      ...(answered(redo) && { redo: redo as string }),
    };
  });
  const asked = $derived(round.ids.map((id) => byId.get(id)!));
  /** The answers of this round. */
  const done = $derived(Object.fromEntries(round.ids.flatMap((id) => (cards[id] && cards[id]!.entry > round.since && id !== round.redo ? [[id, cards[id]!]] : []))));
  const last = $derived(Object.keys(done).reduce<string | undefined>((a, b) => (a && done[a]!.entry > done[b]!.entry ? a : b), undefined));
  const at = $derived(asked.findIndex((q) => (round.redo ? q.id === round.redo : !done[q.id])));
  const q = $derived(asked[at]);
  const on = $derived(q && round.on?.q === q.id ? round.on : undefined);
  const shown = $derived(!!on?.shown);
  const note = $derived(q && minna.notes.get(q.note));
  const from = $derived(note && minna.notes.partOf(note));
  const right = $derived(asked.filter((q) => done[q.id]?.ok).length);
  const soon = $derived(memory.cards && next(own, memory.cards, memory.now));

  /** Question and answer side by side. */
  const beside = $derived(w >= 720);
  const letters = $derived(Math.max(20, Math.min(30, (beside ? w * 0.45 : w) * 0.064)));
  const small = $derived(w < 280 || h < 280);
  const NUMBERS = ["None", "One", "Two", "Three", "Four", "Five"];
  const spoken = $derived(at < 0 && right === asked.length ? "All of them." : right ? `${NUMBERS[right]} of ${NUMBERS[asked.length]!.toLowerCase()}.` : "All to meet again.");

  /** What parts and spaces that are gone have left behind goes too, but not the latest: undo may bring them back. */
  function save(now: Round | null) {
    const { [key]: _, ...others } = rounds();
    const there = new Set(["", ...[...minna.notes.parts, ...(minna.state.arrangement.spaces ?? [])].map((x) => x.id)]);
    const gone = Object.keys(others).filter((id) => !there.has(id)).slice(0, -9);
    const all = Object.entries(others).filter(([id]) => !gone.includes(id));
    minna.remember(ROUNDS, Object.fromEntries(now ? [...all, [key, now]] : all) as unknown as Json);
  }
  const again = () => save(null);
  function leave() {
    again();
    minna.go(null);
  }
  const show = (q: string) => {
    turned = performance.now();
    save({ ...round, on: { q, guess: on?.guess ?? "", shown: true } });
  };
  /** Back to the last question, for whoever pressed the wrong button. */
  const redo = (q: string) => save({ ...round, redo: q, on: { q, guess: "", shown: true } });

  /** When the question was last turned over, or a new one came. The second press of two is not meant for what came with the first. */
  let turned = 0;
  const twice = (e: MouseEvent) => e.detail > 1 || (!e.detail && performance.now() - turned < 250);

  /** `q` is what was on the screen when somebody pressed, and not what may have come there since. */
  async function rate(q: string, ok: boolean) {
    if (busy) return;
    busy = true;
    try {
      await memory.answer(q, ok, round.redo === q ? cards[q]!.entry : undefined);
      turned = performance.now();
      const { redo: was, on: _, ...now } = round;
      if (was === q) save(now);
    } catch (e) {
      console.error(e);
      minna.say("That answer could not be saved. Try again.");
    } finally {
      busy = false;
    }
  }
  const digit = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey || e.altKey ? 0 : +e.key === 1 || +e.key === 2 ? +e.key : 0);
  function onkeydown(e: KeyboardEvent) {
    if (!shown || !q || e.repeat || !digit(e)) return;
    e.preventDefault();
    void rate(q.id, digit(e) === 2);
  }

  const sentence = (text: string) => (/[.?!)]$/.test(text) ? text : `${text}.`);

  let quiz: HTMLElement;
  let next_: HTMLElement | undefined;
  /** What is next. Never when somebody writes elsewhere, nor from what has the focus elsewhere, unless this was asked for. */
  const take = (el: HTMLElement) => {
    next_ = el;
    const { activeElement } = document;
    const free = !activeElement || activeElement === document.body || quiz.contains(activeElement);
    if (free ? mine || asks : asks && !activeElement.closest("input, textarea, [contenteditable]")) el.focus({ preventScroll: true });
    asks = false;
  };
  /** How large the letters of the question are. Those of the answer are never larger. */
  let largest = 168;
  /** An answer that is read rather than seen. */
  const long = (text: string) => text.length > 90;
  /** The largest letters that fit in the box around it. */
  const fit = (answer: boolean, ..._again: number[]) => (el: HTMLElement) => {
    const box = el.parentElement!;
    const measure = () => {
      const least = answer ? 16 : 13;
      let [low, high] = [least, answer ? Math.max(least, long(el.textContent!) ? Math.min(largest, 34) : largest) + 1 : beside && el.textContent!.length > 20 ? box.clientWidth / 8 : 168];
      while (high - low > 1) {
        const size = (low + high) / 2;
        el.style.fontSize = `${size}px`;
        if (el.offsetHeight <= box.clientHeight && el.scrollWidth <= el.clientWidth) low = size;
        else high = size;
      }
      el.style.fontSize = `${Math.floor(low)}px`;
      if (!answer) {
        largest = Math.floor(low);
        quiz.style.setProperty("--end", `${Math.min(el.offsetHeight, box.clientHeight)}px`);
      }
      box.style.overflow = low < least + 1 && el.offsetHeight > box.clientHeight ? "auto" : ""; // only a text too long for any size scrolls
    };
    measure();
    if (document.fonts.status !== "loaded") void document.fonts.ready.then(() => el.isConnected && measure());
  };
</script>

{#snippet how()}<p class="when">Write a new one in any note, on a line of its own:</p><p class="example">the tide :: la marea</p>{/snippet}

{#snippet lines()}
  <div class="line">
    <div class="dots" aria-hidden="true">
      {#each asked as one, i (one.id)}<i class={{ on: done[one.id]?.ok, now: i === at }}></i>{/each}
    </div>
    {#if last && !round.redo}<button class="link" title="Go back to “{byId.get(last)!.front}”" onclick={() => redo(last)}>Change the last answer</button>{/if}
  </div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
<div
  class={["quiz", { beside, small, short: h < 430 && !beside }]} style:--x="{Math.max(0, w - 1500) / 2}px" style:--y="{Math.max(0, h - 640) / 2}px" data-panel tabindex="-1" bind:this={quiz} {onkeydown}
  onfocusin={() => (mine = true)} onfocusout={(e) => e.relatedTarget && !quiz.contains(e.relatedTarget as Node) && (mine = false)}
>
  {#if memory.lost}
    <div class="ask"><p class="when">Your earlier answers could not be read, so nothing is asked now. Start Minna again to try once more.</p></div>
  {:else if ready && memory.cards && !asked.length}
    <div class="ask">
      <div class="box"><h1 class="big" {@attach fit(false, w, h)}>{own.length ? "Nothing to ask today." : "No questions yet."}</h1></div>
    </div>
    {#if !small}
      <div class="reply">
        {#if soon}
          <p>{soon.count === 1 ? "One question rests" : `${soon.count} questions rest`}. The next one comes back {wait(soon.days).toLowerCase()}, just before you would forget it.</p>
          {@render how()}
        {:else}
          {@render how()}
          <p>It is asked here, and comes back just before you would forget it.</p>
        {/if}
        {#if sheet.id === page}<div class="acts"><button class="btn" {@attach take} onclick={leave}>Done</button></div>{/if}
      </div>
    {/if}
  {:else if ready && memory.cards && small}
    <div class="ask">
      <div class="box"><p class="big" {@attach fit(false, w, h)}>{q ? q.front : spoken}</p></div>
      {#if q && h > 130}<div class="acts"><button class="btn light" onclick={() => minna.run("quiz", part)}>{at ? "Go on" : "Answer"}</button></div>
      {:else if !q && waiting.length && h > 130}<div class="acts"><button class="btn light" onclick={again}>{NUMBERS[waiting.length]} more</button></div>{/if}
    </div>
  {:else if ready && memory.cards && q}
    {#key q.id}
      <div class="ask">
        <p class="when">Question {at + 1} of {asked.length}{from ? `, from ${from.title}` : ""}</p>
        <div class="box"><h1 class="big" lang={(q.kind === "pair" && from?.lang) || undefined} {@attach fit(false, w, h)}>{q.front}</h1></div>
        {@render lines()}
      </div>
      <div class="reply">
        {#if shown}
          {#if on?.guess.trim()}<p class="when">You wrote “{on.guess.trim()}”</p>{/if}
          <div class="box answer" role="status"><p class={["big", { long: long(q.back) }]} {@attach fit(true, w, h)}>{q.back}</p></div>
          {#if note}
            <div class="source">
              {#if q.from && q.from !== q.back}<p>{q.from}</p>{/if}
              <button class="link" onclick={() => minna.run("open", note.id)}>{note.title}</button>
            </div>
          {/if}
          <div class="acts">
            <button class="btn alt" title="1" aria-keyshortcuts="1" onclick={(e) => twice(e) || rate(q.id, false)}>Didn't</button>
            <button class="btn" title="2" aria-keyshortcuts="2" {@attach take} onclick={(e) => twice(e) || rate(q.id, true)}>Knew it</button>
          </div>
        {:else}
          <form onsubmit={(e) => { e.preventDefault(); show(q.id); }}>
            <div class="guess"><input
              value={on?.guess ?? ""} placeholder="Write a guess, or just think" aria-label="Your guess" autocomplete="off" spellcheck="false" style:font-size="{letters}px"
              oninput={(e) => save({ ...round, on: { q: q.id, guess: e.currentTarget.value } })}
              onkeydown={(e) => digit(e) && !e.currentTarget.value && (e.repeat || performance.now() - turned < 400) && e.preventDefault()} {@attach take}
            /></div>
            <div class="acts"><button class="btn" onclick={(e) => twice(e) && e.preventDefault()}>Show the answer</button></div>
          </form>
        {/if}
      </div>
    {/key}
  {:else if ready && memory.cards}
    <div class="ask">
      <p class="when">That is it for now</p>
      <div class="box"><h1 class="big" {@attach fit(false, w, h)}>{spoken}</h1></div>
      {@render lines()}
    </div>
    <div class="reply">
      <p>{right === asked.length ? "They come back later, further apart." : "The ones you missed come back tomorrow. That is how they stick."}</p>
      <ul>
        {#each asked as one (one.id)}
          {const { ok, days } = $derived(done[one.id]!)}
          <li>
            <button class={{ ok }} onclick={() => minna.run("open", one.note)}>{one.front}</button>
            <span>{sentence(one.back)} {wait(days)}.</span>
          </li>
        {/each}
        <li>{@render how()}</li>
      </ul>
      <div class="acts">
        {#if waiting.length}<button class="btn alt" onclick={again}>{NUMBERS[waiting.length]} more</button>{/if}
        {#if sheet.id === page}<button class="btn" {@attach take} onclick={leave}>Done</button>{/if}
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
  /* In a very large window the question and its answer stay together in the middle. */
  .beside .ask { padding: calc(8px + var(--y)) var(--p) calc(24px + var(--y)) calc(var(--p) + var(--x)); }
  .beside .reply { padding: calc(8px + var(--y)) calc(var(--p) + var(--x)) calc(24px + var(--y)) var(--p); }
  .when { flex: none; font-size: 16px; color: var(--psub); }
  .reply .when { color: var(--sub); }
  .box { flex: 1; min-height: 0; }
  .big { margin-right: .05em; font-weight: 720; line-height: 1.02; letter-spacing: -.045em; text-wrap: balance; }
  /* On a line with the question, with its own words under it and not at the foot. */
  .answer { flex: 0 1 auto; color: var(--blue); animation: born .16s ease-out; }
  .answer .big { line-height: 1.1; }
  .answer .long { line-height: 1.35; font-weight: 520; letter-spacing: -.01em; text-wrap: pretty; }
  .beside .answer:first-child { margin-top: 30px; }
  @keyframes born { from { opacity: 0; } }
  .line { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 18px; min-height: 22px; }
  .line .link { flex: none; font-size: 14px; color: #fff; }
  .dots { flex: 1; display: flex; align-items: center; gap: 7px; height: 12px; }
  .dots i { flex: 0 1 64px; height: 3px; border-radius: 2px; background: #ffffff85; }
  .dots .on { height: 12px; background: #fff; }
  .dots .now { height: 6px; background: #fff; }
  form { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .guess { flex: none; padding-top: 12px; }
  /* On the line where the question ends. */
  .beside .guess { display: flex; align-items: end; height: calc(var(--end) + 36px); min-height: 60px; padding: 0; }
  input { width: 100%; padding: 8px 0 10px; border-bottom: 3px solid var(--blue); border-radius: 0; line-height: 1.2; font-weight: 550; letter-spacing: -.03em; }
  input::placeholder { color: var(--sub); opacity: 1; }
  input:focus { outline: 0; border-bottom-width: 5px; padding-bottom: 8px; }
  .source { flex: none; max-height: 50%; overflow: auto; margin: 12px 0; font: 400 18px/27px var(--read); }
  .source p { margin-bottom: 10px; }
  .source .link { font: 600 16px/26px var(--face); }
  .acts { flex: none; display: flex; gap: 10px; margin-top: auto; }
  .acts .btn:only-child { max-width: 240px; }
  .acts .btn { flex: 1 1 0; height: 52px; padding: 0 10px; font-size: 17px; text-align: center; }
  .btn.light { background: #fff; color: var(--panel); }
  .reply > p:not(.when, .example) { font-size: 18px; line-height: 27px; }
  .example { font: 400 20px/30px var(--read); color: var(--blue); }
  ul { flex: 1; min-height: 0; overflow: auto; }
  li { padding: 10px 0; border-top: 1px solid var(--line); }
  li button { font-size: 19px; line-height: 25px; font-weight: 380; letter-spacing: -.015em; }
  li button.ok { font-weight: 760; }
  li button:hover { color: var(--blue); }
  li span { display: block; margin-top: 2px; font-size: 15px; line-height: 23px; color: var(--sub); }
  .short :is(.source, .line, ul) { display: none; }
  .short :is(.ask, .reply) { gap: 6px; padding-block: 10px 12px; }
  .short .ask { padding-top: 0; }
  .short .acts .btn { height: 40px; }
  .small .big { line-height: 1.1; letter-spacing: -.03em; }
</style>
