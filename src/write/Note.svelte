<script lang="ts">
  import { tick } from "svelte";
  import { notes, questions } from "../notes.svelte.ts";
  import { get, run } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import { app, change, remember, say, trouble } from "../state.svelte.ts";
  import type { Json, Note, NoteId, Sheet } from "../types.ts";
  import { date } from "../ui.ts";
  import { said } from "./said.ts";
  import { writing } from "./writing.svelte.ts";

  /** A note, to read, and in the same place to write in. What does not fit in a small sheet is one click away. */
  let { sheet, w, h }: { sheet: Sheet; w: number; h: number } = $props();
  let editing = $state(false);
  let last: Note | undefined;
  /** While somebody writes in a note it stays here, even if it is taken away: the next letters are words and no commands. */
  const note = $derived((last = notes.get(sheet.note ?? "") ?? (editing ? last : undefined)));
  const news = $derived(note?.kind === "news");

  let button = $state<HTMLElement>();
  let scroll = $state<HTMLElement>();
  async function done() {
    editing = false;
    await tick();
    button?.focus({ preventScroll: true });
  }
  const level = $derived(editing ? "full" : h < 130 || w < 190 ? "title" : h < 280 ? "brief" : "full");

  const long = { day: "numeric", month: "long", year: "numeric" } as const;
  const meta = $derived.by(() => {
    if (!note) return "";
    const written = date(note.date, long);
    if (news) return [`${note.source}, ${written}.`, note.because && `Picked for you: ${note.because}`].join(" ");
    if (note.folder === "inbox") return `In your inbox, ${written}`;
    return `${notes.partOf(note)?.title ?? "Your notes"}, ${written}`;
  });

  // Each neighbour once, in the group that tells what it is.
  const near = $derived.by(() => {
    if (!note) return [];
    const all = notes.links(note.id);
    const own = { news: "What you have written about this", day: "What this day led to", note: "Goes with" }[note.kind];
    return [
      { title: own, list: all.filter((n) => n.kind === "note") },
      { title: "In your diary", list: all.filter((n) => n.kind === "day") },
      { title: "In the news", list: all.filter((n) => n.kind === "news") },
    ].filter((g) => g.list.length);
  });
  const beside = (n: Note) => (n.kind !== "note" ? date(n.date) : notes.partOf(n) !== notes.partOf(note!) ? notes.partOf(n)?.title : "");
  const asked = $derived(get("command", "quiz") && note ? questions.all.filter((q) => q.note === note.id).length : 0);

  let followed: NoteId | undefined;
  /** What was written here is kept as a new note, and this sheet goes on with that one. */
  function follow(to: NoteId) {
    followed = to;
    const mine = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (_, v) => (v?.id === sheet.id && v.form === "note" ? { ...v, note: to } : v)));
    if (app.remembered.open) remember("open", mine(app.remembered.open as Json));
    change("", (all) => void Object.assign(all, mine(all)));
  }

  async function remove() {
    const { id, title } = note!;
    editing = false;
    try {
      // What was just typed is part of what an undo brings back.
      await writing(id).save();
      await notes.remove(id);
      say(`“${title}” is removed.`, { title: "Undo", run: () => run("undo") });
    } catch (e) {
      trouble(e);
    }
  }

  // A brief note says as many whole lines as there is room for.
  let room = $state(0);
  const lines = $derived(Math.max(1, Math.floor(room / 26)));

  $effect(() => {
    if (sheet.note === followed) return;
    editing = false;
    scroll?.scrollTo(0, 0);
  });
</script>

{#snippet under(headed: boolean)}
  {#if note}
    {#if !headed && !note.untitled}<h1>{note.title}</h1>{/if}
    {#if news && note.gist}<p class="lead">{note.gist}</p>{/if}
    <p class="meta">{meta}</p>
    {#if note.gist && !news}<p class="gist">{note.gist}</p>{/if}
  {/if}
{/snippet}

{#if !note}
  <div class="gone">
    <h2>This note is gone</h2>
    <p>It was removed or moved out of your folder.{app.steps.at(-1)?.say.startsWith("Removing") ? " You can still bring it back." : ""}</p>
    {#if app.steps.at(-1)?.say.startsWith("Removing")}<button class="btn" onclick={() => run("undo")}>Bring it back</button>{/if}
  </div>
{:else if level !== "full"}
  <button class={["small", level]} onclick={() => run("open", note.id)} data-note={note.id}>
    <b>{note.title}</b>
    {#if level === "brief"}
      <span class="meta">{meta}</span>
      <span class="room" bind:clientHeight={room}><span class="start" style:-webkit-line-clamp={lines}>{note.gist || said(note.start)}</span></span>
      {#if note.gist || note.start}<span class="link">Read it all</span>{/if}
    {/if}
  </button>
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroll" bind:this={scroll} tabindex={editing ? undefined : 0} role="region" aria-label={note.title}>
    <div class={["paper", { news, two: near.length }]}>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <article ondblclick={() => !news && !note.problem && (editing = true)}>
        {#if !news && !note.problem}
          <div class={["way", { editing }]}><button class="tool" bind:this={button} onclick={() => (editing ? done() : (editing = true))}>{editing ? "Done" : "Edit"}</button></div>
        {/if}
        {#if note.problem}
          {@render under(false)}
          <p class="quiet">{{ big: "This file is too large to show here.", refused: "This file could not be read.", cloud: "This file is still in the cloud. It shows here once it has been fetched.", binary: "This file is not text." }[note.problem]}</p>
        {:else}
          <Slot kind="piece" id="editor" props={{ note: note.id, editing, flow: true, under, onleave: done, onmoved: follow }} />
        {/if}
      </article>
      <div class="nears">
        {#each near as { title, list } (title)}
          <nav aria-label={title}>
            <h2>{title}</h2>
            {#each list as n (n.id)}
              <button data-note={n.id} data-drag="note:{n.id}" onclick={() => run("open", n.id)}><b>{n.title}</b> <i>{beside(n)}</i><span>{n.gist || said(n.start)}</span></button>
            {/each}
          </nav>
        {/each}
      </div>
      {#if !news}
        <footer>
          {#if asked}<button class="link" onclick={() => run("quiz", notes.partOf(note)?.id)}>Five questions</button>{/if}
          <button class="link away" onclick={remove}>Remove this note</button>
        </footer>
      {/if}
    </div>
  </div>
{/if}

<style>
  .scroll { height: 100%; overflow-y: auto; overscroll-behavior: contain; container-type: inline-size; }
  .scroll:focus-visible { outline-offset: -2px; }
  .paper { max-width: calc(660px + 2 * var(--p)); min-height: 100%; margin: 0 auto; padding: 6px var(--p) 0; display: grid; grid-template: auto auto 1fr / minmax(0, 1fr); }
  article { position: relative; }
  .way { position: absolute; right: -9px; top: 0; height: 100%; z-index: 1; pointer-events: none; }
  .way .tool { pointer-events: auto; background: var(--bg); }
  .way .tool:hover { background: linear-gradient(var(--hover), var(--hover)) var(--bg); }
  .way.editing .tool { position: sticky; top: 6px; color: var(--blue); font-weight: 650; }
  article :global(:is(.ed > h1:first-child, .first > h1)) { padding-right: 56px; }

  h1 { font-size: 36px; line-height: 42px; font-weight: 680; letter-spacing: -.03em; font-stretch: var(--wide); text-wrap: balance; overflow-wrap: anywhere; }
  .meta { color: var(--sub); padding-top: 8px; }
  p.meta { padding-bottom: 22px; text-wrap: pretty; }
  .gist { position: relative; margin-bottom: 22px; padding: 1px 0; font-size: 18px; line-height: 28px; font-weight: 550; text-wrap: pretty; }
  .gist::before { content: ""; position: absolute; left: -19px; top: 0; bottom: 0; border-left: 5px solid var(--soft); }

  .nears nav { border-top: 1px solid var(--line); margin-top: 34px; padding-top: 18px; }
  .nears h2 { font-size: 16px; font-weight: 650; margin-bottom: 4px; }
  .nears button { display: block; width: calc(100% + 20px); margin-left: -10px; padding: 7px 10px; }
  .nears button:hover { background: var(--hover); }
  .nears b { color: var(--blue); font-weight: 600; font-size: 16px; }
  .nears i { font-style: normal; color: var(--sub); margin-left: 3px; }
  .nears span { display: block; color: var(--sub); text-wrap: pretty; }
  footer { align-self: end; display: flex; flex-wrap: wrap; gap: 6px 22px; padding: 26px 0 20px; font-size: 14px; }
  .away { color: var(--sub); }

  .news { max-width: calc(760px + 2 * var(--p)); }
  .news :global(:is(.ed > h1:first-child, .first > h1)) { font: 900 clamp(46px, 11cqi, 96px)/.92 Head, sans-serif; letter-spacing: -.01em; padding: 6px 0 0; }
  .news .lead { font: 550 22px/1.35 var(--face); padding-top: 14px; text-wrap: pretty; }
  .news :global(.ed) { font-size: 20px; line-height: 1.58; }
  .news :global(.ed .picture), .news :global(.ed .picture img) { width: 100%; }
  .news :global(.ed .picture img:not(.drawing)) { height: clamp(110px, 24cqi, 260px); object-fit: cover; object-position: 50% 100%; }

  @container (min-width: 1000px) {
    .two { max-width: calc(1040px + 2 * var(--p)); grid-template: auto 1fr / minmax(0, 660px) minmax(0, 1fr); column-gap: 72px; }
    .two .nears { grid-column: 2; grid-row: 1 / 3; padding-top: 118px; }
    .two .nears nav:first-child { border: 0; margin: 0; }
    .two .way { right: auto; left: calc(100% + 72px + min(100cqi - 2 * var(--p), 1040px) - 732px); transform: translateX(calc(-100% + 9px)); }
    .two article { grid-column: 1; }
  }

  .small { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; padding: 2px var(--p) 14px; border-radius: 0; }
  .small:focus-visible { outline-offset: -2px; }
  .small b { flex: none; font-size: 24px; line-height: 29px; font-weight: 680; letter-spacing: -.025em; text-wrap: balance; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .title b { font-size: 20px; line-height: 25px; }
  .small .meta { flex: none; padding: 4px 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .room { flex: 1; min-height: 0; }
  .start { font: 400 17px/26px var(--read); display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
  .small .link { flex: none; padding-top: 8px; }

  .gone { height: 100%; overflow: hidden; padding: 4px var(--p); }
  .gone h2 { font-size: 24px; line-height: 30px; font-weight: 680; letter-spacing: -.025em; }
  .gone p { color: var(--sub); margin: 6px 0 16px; max-width: 44ch; }
</style>
