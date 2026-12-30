<script lang="ts">
  import { arrows } from "../arrows.ts";
  import Icon from "../Icon.svelte";
  import { files } from "../files/files.svelte.ts";
  import { notes, questions } from "../notes.svelte.ts";
  import Map from "../page/Map.svelte";
  import { pageAt } from "../page/sheets.ts";
  import { keys, list, run } from "../registry.svelte.ts";
  import { app, trouble } from "../state.svelte.ts";
  import type { Entries, Hit, Note, Range } from "../types.ts";
  import { day, marked } from "../ui.ts";
  import { finder } from "./finder.svelte.ts";
  import { grant, makePart, put, shell, toPage, visit, works, world } from "./shell.svelte.ts";
  import { acts, cap, fold, named, wish, type Wish } from "./wishes.ts";

  // What was written is there again after a reload, but not the next time Minna starts.
  shell.words = sessionStorage.find ?? "";
  shell.finding = !!shell.words;

  let field: HTMLInputElement;
  const words = $derived(shell.words.trim());
  const search = finder(() => shell.words);
  /** The notes of the open space. */
  const mine = $derived(new Set(notes.here.flatMap((p) => notes.of(p.id)).map((n) => n.id)));
  const near = (h: Hit) => notes.here === notes.parts || mine.has(h.note);
  const answer = $derived(words && search.answer ? { ...search.answer, hits: search.answer.hits.toSorted((a, b) => +near(b) - +near(a)) } : null);
  const wished = $derived.by((): Wish | null | undefined => {
    const page = pageAt(words);
    return page ? { say: `Open ${page.site} as a page beside what is here`, button: "Open it", run: ["put", page.what] } : words ? wish(words, world()) : null;
  });
  /** Commands with these words in their names, those that begin so first. One that waits for an argument is only for code. */
  const commands = $derived.by(() => {
    const some = fold(words);
    return some.length < 2 ? [] : list("command")
      .filter((c) => !c.run.length && works(c) && c.id !== wished?.run?.[0] && some.split(/\s+/).every((w) => ` ${fold(`${c.title} ${c.more ?? ""}`)}`.includes(` ${w}`)))
      .sort((a, b) => +!fold(a.title).startsWith(some) - +!fold(b.title).startsWith(some)).slice(0, 3);
  });
  const asked = $derived(wished && !acts(wished) && commands[0] ? null : wished);
  /** What only resembles an address is not what was meant. */
  const hits = $derived((answer?.loose && pageAt(words) ? [] : answer?.hits.slice(0, asked ? 4 : 40)) ?? []);
  const had = $derived(named(words, notes.parts));
  /** Files that a plugin shows, by name. */
  const others = $derived.by(() => {
    const some = words.toLowerCase().split(/\s+/);
    return words && !asked ? files.all.filter((f) => some.every((x) => f.id.toLowerCase().includes(x))).slice(0, 10) : [];
  });
  /** Enter came before the answer: what it stands for is done when the answer is here. */
  let eager = $state("");
  /** The wish that Enter does. */
  const ready = $derived(asked && !asked.mild && acts(asked) ? asked : null);

  $effect(() => void (sessionStorage.find = shell.words));
  // The page answers while you search, as it does when something is chosen.
  $effect(() => {
    const found = shell.finding && !asked && words.length > 2 && answer?.words === words ? answer.hits.map((h) => h.note) : [];
    if (found.length) app.pick = { label: words, word: words, notes: [...new Set(found)], total: answer!.total, from: "find" };
    else if (app.pick?.from === "find") app.pick = null;
  });
  $effect(() => {
    if (eager && eager === words && asked !== undefined && (ready || answer?.words === words)) take();
  });

  function oninput() {
    eager = "";
    if (shell.words) shell.finding = true;
    else if (!shell.phone) shell.finding = false;
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      shell.leave();
      field.blur();
      void toPage();
    } else if (e.key === "Enter") eager = words;
    else if (e.key === "ArrowDown") (document.querySelector<HTMLElement>("#found :is(.btn, .row)") ?? document.querySelector<HTMLElement>("#found button"))?.focus();
    else return;
    e.preventDefault();
  }
  function take() {
    eager = "";
    if (ready) return perform(ready);
    const first = answer?.hits[0];
    if (commands[0] && (!first || answer!.loose) && !others[0]) return command(commands[0]);
    // An answer is there to be read, and what only resembles it is not what was meant.
    if (!first && others[0]) return open(others[0].id);
    if (first && !(asked && (!acts(asked) || answer!.loose))) open(first.note);
  }
  function perform(wish: Wish) {
    shell.leave();
    field?.blur(); // so that undo is the page's again
    void grant(wish);
  }
  async function command(c: Entries["command"]) {
    shell.over = false;
    shell.leave();
    field?.blur();
    await toPage();
    c.run();
  }
  function open(id: string) {
    shell.over = false;
    if (shell.phone || app.dialog) shell.leave();
    run("open", id);
  }
  let writing = $state(false);
  async function write() {
    writing = true;
    try {
      const saved = await notes.create(shell.words);
      if (!saved.ok) return;
      shell.leave();
      run("open", saved.id);
    } catch (e) {
      trouble(e);
    } finally {
      writing = false;
    }
  }
  /** A hit in a question is shown as that question, with the same words marked. */
  function lines(hit: Hit) {
    const q = hit.question && questions.all.find((q) => q.id === hit.question);
    if (!q) return { title: notes.get(hit.note)?.title ?? "", text: hit.text, marks: hit.marks };
    const marks = hit.marks.flatMap(([from, to]): Range[] => {
      const at = q.back.indexOf(hit.text.slice(from, to));
      return at < 0 ? [] : [[at, at + to - from]];
    });
    return { title: q.front, text: q.back, marks };
  }
  const home = (id: string) => {
    const note = notes.get(id);
    return note && [day(note.date), notes.partOf(note)?.title].filter(Boolean).join(", ");
  };
</script>

{#snippet row(id: string, title: string, text: string, marks: Range[])}
  <button class="row" data-note={id} data-drag="note:{id}" onclick={() => open(id)}>
    <b>{title}</b>
    <span>{#each marked(text, marks) as run}{#if run.on}<mark>{run.text}</mark>{:else}{run.text}{/if}{/each}</span>
    <time>{home(id)}</time>
  </button>
{/snippet}

<div class="find" role="search">
  <Icon of="find" />
  <input id="find" type="search" bind:this={field} bind:value={shell.words} {oninput} {onkeydown} placeholder="Find, or say it" title="Find anything, or say what you want: diary beside Italian (/)" aria-label="Find anything, or say what you want" autocomplete="off" spellcheck="false" />
  {#if shell.finding}<button class="tool" onclick={() => shell.leave()}>Close</button>{/if}
</div>
{#if shell.finding}
  <div id="found" {@attach arrows}>
    <div aria-live="polite">
      {#if !words}
        <p class="via">Try a name, a place, or “diary beside Italian”.</p>
      {:else if asked}
        <div class="wish">
          <p>{asked.say.replace(/([^.?!”])$/, "$1.")}</p>
          {#if asked.root || asked.page?.root}<Map root={asked.root ?? asked.page!.root} fresh={asked.fresh ?? []} named />{/if}
          {#if acts(asked)}
            <div class="do"><button class="btn" onclick={() => perform(asked)}>{asked.button ?? "Do it"}</button>{#if !asked.mild}<small>or press Enter</small>{/if}</div>
            {#if asked.or}{const or = $derived(asked.or)}<div class="do"><button class="btn alt" onclick={() => perform(or)}>{or.say}</button></div>{/if}
          {/if}
        </div>
      {/if}
      {#if commands[0]}
        <div class="keep" role="group" aria-label="What can be done">
          {#each commands as c (c.id)}<button class="tool" onclick={() => command(c)}>{c.title}{#if c.key && !shell.phone}<small>{keys(c.key)}</small>{/if}</button>{/each}
        </div>
      {/if}
      {#if answer?.via && !asked}<p class="via">“{answer.via.term}” leads to {answer.via.see.join(" and ")}.</p>{/if}
      {#if answer?.loose && hits.length && !asked}<p class="via">Nothing has just that. This is close.</p>{/if}
    </div>
    {#if words && search.failed === words}<p class="via">The search did not work this time. Change the words to try again.</p>{/if}
    {#if hits.length && !asked}
      <div class="keep">
        {#if had}<button class="tool" data-drag="part:{had.id}" onclick={() => visit(`part:${had.id}`)}>Open {had.title}</button>{/if}
        <button class="tool" data-drag="find:{words}" onclick={() => { put(`find:${words}`); shell.leave(); }}>Keep this search here</button>
      </div>
    {/if}
    {#if hits.length && asked}<p class="via">Or did you mean to find</p>{/if}
    {#each hits as hit, i (hit.note + hit.question)}
      {#if !near(hit) && (!i || near(hits[i - 1]!))}<p class="via">In your other spaces</p>{/if}
      {const l = $derived(lines(hit))}
      {@render row(hit.note, l.title, l.text, l.marks)}
    {/each}
    {#each others as { id } (id)}
      <button class="row" data-drag="file:{id}" onclick={() => open(id)}><b>{id.split("/").pop()}</b><time>{id.split("/").slice(0, -1).join(", ")}</time></button>
    {/each}
    {#if answer && !answer.hits.length && !others.length && !asked}{#if !commands[0]}<p class="via">Nothing for “{answer.words}”. Try a name, a place or a single word.</p>{/if}
      <div class="keep">
        <button class="tool" onclick={() => { void makePart(words); shell.leave(); }}>Start a part for “{cap(words)}”</button>
        <button class="tool" disabled={writing} onclick={write}>Keep it as a note</button>
      </div>{/if}
    {#if answer?.may.length && !asked}
      <p class="via">This may belong with</p>
      {#each answer.may as note (note.id)}{@render row(note.id, note.title, note.gist || note.start, [])}{/each}
    {/if}
  </div>
{/if}

<style>
  .find { position: relative; flex: none; display: flex; margin: 0 12px 14px; }
  .find > :global(svg) { position: absolute; left: 11px; top: 10px; color: var(--sub); pointer-events: none; }
  input { width: 100%; min-width: 0; height: 36px; padding: 0 8px 0 34px; appearance: none; background: var(--bg); box-shadow: inset 0 0 0 1px var(--line); }
  input::placeholder { color: var(--sub); opacity: 1; }
  input:focus { outline: 2px solid var(--blue); outline-offset: -1px; }
  .find .tool { height: 36px; }
  #found { flex: 1; overflow: auto; padding: 0 8px 24px; }
  .row { touch-action: pan-y; }
  .row :is(b, time) { grid-column: 1 / -1; }
  .row time { overflow: hidden; text-overflow: ellipsis; }
  .via { padding: 2px 12px 10px; color: var(--sub); }
  .row + .via { padding-top: 16px; }
  .wish { margin: 0 4px 12px; padding: 14px; background: var(--soft); border-radius: 6px; }
  .wish p { font-size: 17px; line-height: 23px; font-weight: 650; letter-spacing: -.015em; text-wrap: balance; }
  .do { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
  .do .btn { height: 36px; }
  small { font-size: 13px; color: var(--sub); }
  .keep { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 4px 10px; }
  .keep .tool { max-width: 100%; justify-content: start; overflow: hidden; background: var(--bg); color: var(--blue); font-weight: 600; box-shadow: inset 0 0 0 1px var(--line); }
  .keep small { margin-left: 8px; font-weight: 400; }
  .keep .tool:hover { background: var(--soft); }
  @media (max-width: 760px) {
    .find :is(input, .tool) { height: 46px; font-size: 17px; }
    .find > :global(svg) { top: 15px; }
  }
</style>
