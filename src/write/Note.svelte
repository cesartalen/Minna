<script module lang="ts">
  /** The notes that are shown. One sheet may be made anew, or another go on with its note, while somebody writes. */
  const views = new Set<{ id(): NoteId | undefined; space?: string; editing(): boolean; hold(yes: boolean): void; page(): HTMLElement | undefined }>();
  /** Writes in the note where the keyboard is, and in no other: the letter may be the beginning of a word that belongs elsewhere.
   *  Or in the one that is asked for, which is opened first. */
  export async function edit(note?: unknown) {
    if (typeof note === "string") {
      run("open", note);
      const there = () => [...views].findLast((v) => v.id() === notes.get(note)?.id && v.page()?.checkVisibility());
      for (let i = 0; i < 30 && !there(); i++) await new Promise(requestAnimationFrame); // it is drawn, and may be fetched first
      return there()?.hold(true);
    }
    const sheet = document.activeElement?.closest("[data-leaf]");
    [...views].find((v) => sheet?.contains(v.page() ?? null) && v.page()!.checkVisibility())?.hold(true);
  }
</script>

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { notes, questions } from "../notes.svelte.ts";
  import Icon from "../Icon.svelte";
  import Menu from "../Menu.svelte";
  import { opened, undoing } from "../page/open.svelte.ts";
  import { leaves, shown } from "../page/tree.ts";
  import { get, placed, run } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import { app, change, openPage, remember, say, trouble, zoom } from "../state.svelte.ts";
  import type { Json, Note, NoteId, Part, Sheet } from "../types.ts";
  import { date } from "../ui.ts";
  import { said } from "./said.ts";
  import { between, waits, writing } from "./writing.svelte.ts";

  /** A note, to read, and in the same place to write in. What does not fit in a small sheet is one click away. */
  let { sheet, w, h, onmoved }: { sheet: Sheet; w: number; h: number; onmoved?(to: NoteId): void } = $props();
  const given = $derived(sheet.note);
  /** The one it was given, until it goes on with another. */
  let shows = $derived(given);
  let editing = $state(false);
  let last: Note | undefined;
  /** While somebody writes in a note it stays here, even if it is taken away: the next letters are words and no commands. */
  const note = $derived((last = notes.get(shows ?? "") ?? (editing ? last : undefined)));
  const news = $derived(note?.kind === "news");

  let button = $state<HTMLElement>();
  let scroll = $state<HTMLElement>();
  async function done() {
    if (note) writing(note.id).caret = undefined;
    editing = false;
    await tick();
    button?.focus({ preventScroll: true });
  }
  const level = $derived(editing ? "full" : h < 130 * zoom() || w < 190 * zoom() ? "title" : h < 280 * zoom() ? "brief" : "full");

  /** Here it is too small to be read, so it fills the page. */
  const whole = (e: MouseEvent) => {
    const leaf = (e.currentTarget as Element).closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
    if (leaf && !opened().fill) run("fill", leaf);
    else run("open", note!.id);
  };

  const long = { day: "numeric", month: "long", year: "numeric" } as const;
  const written = $derived(note ? date(note.date, w < 420 * zoom() ? { ...long, month: "short" } : long) : "");
  const place = $derived(note && (note.folder === "inbox" ? "In your inbox" : (notes.partOf(note)?.title ?? "Your notes")));
  const folder = (p: Part) => p.folders.find((f) => f !== "*");
  const others = $derived(notes.parts.filter((p) => folder(p) && (note!.folder === "inbox" || p !== notes.partOf(note!))));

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

  /** What was written here is kept as a new note, and this sheet goes on with that one. */
  function follow(to: NoteId) {
    shows = to;
    onmoved?.(to);
    const mine = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (_, v) => (v?.id === sheet.id && v.form === "note" ? { ...v, note: to } : v)));
    if (app.remembered.open) remember("open", mine(app.remembered.open as Json));
    change("", (all) => void Object.assign(all, mine(all)));
  }

  async function move(part: Part) {
    const { id, title } = note!;
    try {
      await writing(id).save();
      await notes.rename(id, `${folder(part)}/${id.split("/").pop()}`);
      say(`“${title}” is in ${part.title} now.`, undoing);
    } catch (e) {
      trouble(e);
    }
  }

  async function remove() {
    const { id, title } = note!;
    editing = false;
    try {
      // What was just typed is part of what an undo brings back.
      await writing(id).save();
      await notes.remove(id);
      say(`“${title}” is removed.`, undoing);
    } catch (e) {
      trouble(e);
    }
  }

  // A small note says as many whole lines as there is room for. Where there is none for a single one, they are only drawn.
  let room = $state(0);
  const lines = $derived(level === "brief" ? Math.max(1, Math.floor(room / 26)) : Math.floor(room / 21));

  // Another note is read from the top, but not while the hand is in this one: the next letters are words in it.
  $effect.pre(() => {
    const next = sheet.note;
    void editing;
    untrack(() => {
      const at = document.activeElement;
      if (next === shows || (editing && (at === document.body || scroll?.contains(at)))) return;
      const same = notes.get(shows ?? "") && notes.get(shows ?? "") === notes.get(next ?? "");
      shows = next;
      if (same) return;
      editing = false;
      scroll?.scrollTo(0, 0);
    });
  });
  // Whoever writes goes on in the sheet that comes instead of this one, unless it is in another space, where one only reads until one writes. If none does, it lies open beside the page.
  $effect(() =>
    untrack(() => {
      const id = () => last?.id;
      const { page, space } = app;
      const me = { id, space, editing: () => editing, hold: (yes: boolean) => void (editing = yes), page: () => (news || note?.problem ? undefined : scroll) };
      const was = [...views].find((v) => v.editing() && v.space === space && v.id() === id());
      const mine = id();
      if (mine && (was || waits(mine))) {
        between(writing(mine));
        was?.hold(false);
        editing = true;
      }
      views.add(me);
      return () => {
        views.delete(me);
        const { beside } = opened();
        // Closed, or on another page: that was meant.
        const there = [...leaves(openPage().root), ...(beside ? [beside] : [])].some((l) => `${sheet.id}:`.startsWith(`${shown(l).id}:`));
        const now = id();
        if (!editing || !now || app.page !== page || !there) return;
        between(writing(now)); // also if another goes on with it, which may be on its way out too
        [...views].findLast((v) => v.id() === now)?.hold(true);
      };
    }),
  );
</script>

{#snippet under(headed: boolean)}
  {#if note}
    {#if !headed && !note.untitled}<h1>{note.title}</h1>{/if}
    {#if news}
      {#if note.gist}<p class="lead">{note.gist}</p>{/if}
      <p class="meta">{note.source}, {written}. {note.because && `Picked for you: ${note.because}`}</p>
    {:else if headed || note.gist}<p class={{ gist: note.gist }}>{note.gist}</p>{/if}
  {/if}
{/snippet}

{#if !note}
  <div class="gone">
    <h2>This note is gone</h2>
    <p>It was removed or moved out of your folder.{app.steps.at(-1)?.say.startsWith("Removing") ? " You can still bring it back." : ""}</p>
    {#if app.steps.at(-1)?.say.startsWith("Removing")}<button class="btn" onclick={() => run("undo")}>Bring it back</button>{/if}
  </div>
{:else if level !== "full"}
  <button class={["small", level]} onclick={whole} data-note={note.id}>
    <b class={{ one: h < 84 * zoom() }}>{note.title}</b>
    {#if level === "brief"}<span class="meta">{news ? note.source : place}, {written}</span>{/if}
    {#if level === "brief" || note.gist || note.start}
      <span class={["room", { far: !lines }]} bind:clientHeight={room}>{#if lines}<span class="start" style:-webkit-line-clamp={lines}>{note.gist || said(note.start)}</span>{/if}</span>
    {/if}
    {#if level === "brief" && (note.gist || note.start)}<span class="link">Read it all</span>{/if}
  </button>
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroll" bind:this={scroll} tabindex={editing ? undefined : 0} role="region" aria-label={note.title}>
    <div class={["paper", { news, two: near.length }]}>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <article class={{ long: note.title.length > 60 }} ondblclick={() => !news && !note.problem && (editing = true)}>
        {#if !news}
          <div class={["way", { editing }]}>
            {#if others.length}
              <Menu title="{place}. Move to another part">
                {#snippet button()}<span class="part">{place}</span><Icon of="down" />{/snippet}
                {#snippet children(close)}
                  <h2>Move to</h2>
                  {#each others as p (p.id)}<button class="mi" onclick={() => (close(), move(p))}><span>{p.title}</span></button>{/each}
                {/snippet}
              </Menu>
            {:else}<span>{place}</span>{/if}
            <span>{written}</span>
            {#if !note.problem}<button class="tool" title={editing ? "Done (Escape)" : "Write in this note (E)"} bind:this={button} onclick={() => (editing ? done() : (editing = true))}>{editing ? "Done" : "Edit"}</button>{/if}
          </div>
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
      {#if !news || placed("note").length}
        <footer>
          {#if asked}<button class="link" onclick={() => run("quiz", notes.partOf(note)?.id)}>Five questions</button>{/if}
          {#each placed("note") as c (c.id)}<button class="link" onmousedown={(e) => e.preventDefault()} onclick={() => c.run(note.id)}>{c.title}</button>{/each}
          {#if !news}<button class="link away" onclick={remove}>Remove this note</button>{/if}
        </footer>
      {/if}
    </div>
  </div>
{/if}

<style>
  .scroll, .small, .gone { zoom: var(--tz); }
  .scroll { height: 100%; overflow-y: auto; overscroll-behavior: contain; container-type: inline-size; }
  .scroll:focus-visible { outline-offset: -2px; }
  .paper { max-width: calc(660px + 2 * var(--p)); min-height: 100%; margin: 0 auto; padding: 0 var(--p); display: grid; grid-template: auto auto 1fr / minmax(0, 1fr); }
  .way { display: flex; align-items: center; gap: 6px; height: 40px; margin: 0 -19px 8px; padding: 0 10px; color: var(--sub); }
  .way :global(.menu) { zoom: calc(1 / var(--tz)); }
  .way > span, .part { min-width: 0; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .way > :global(.tool:first-child) { flex: 0 1 auto; min-width: 60px; }
  .way > span:not(:first-child) { flex-shrink: 9; }
  .way > span:first-child { padding-left: 9px; }
  .way > .tool:last-child { flex: none; margin-left: auto; color: var(--ink); }
  /* What is written goes under it, whole lines at a time. */
  .editing { position: sticky; top: 0; z-index: 1; background: var(--bg); }
  .editing > .tool { color: var(--blue); font-weight: 650; }
  .scroll:has(.editing) { scroll-padding-top: 40px; }
  article.long :global(h1) { font-size: 26px; line-height: 32px; letter-spacing: -.02em; }

  h1 { font-size: 36px; line-height: 42px; font-weight: 680; letter-spacing: -.03em; font-stretch: var(--wide); text-wrap: balance; overflow-wrap: anywhere; }
  .meta { color: var(--sub); padding-top: 8px; }
  p.meta { padding-bottom: 22px; text-wrap: pretty; }
  p:empty { height: 14px; }
  .gist { position: relative; margin: 8px 0 22px; padding: 1px 0; font-size: 18px; line-height: 28px; font-weight: 550; text-wrap: pretty; }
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
    .two article { grid-column: 1; }
  }

  .small { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; padding: 2px var(--p) 14px; border-radius: 0; }
  .small:focus-visible { outline-offset: -2px; }
  .small b { flex: none; font-size: 24px; line-height: 29px; font-weight: 680; letter-spacing: -.025em; text-wrap: balance; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .title b { font-size: 20px; line-height: 25px; margin-bottom: 4px; }
  .small b.one { -webkit-line-clamp: 1; line-clamp: 1; }
  .small .meta { flex: none; padding: 4px 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .room { flex: 1; min-height: 0; }
  .start { font: 400 17px/26px var(--read); display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
  .title .start { font-size: 15px; line-height: 21px; }
  .small .link { flex: none; padding-top: 8px; }

  .gone { height: 100%; overflow: hidden; padding: 4px var(--p); }
  .gone h2 { font-size: 24px; line-height: 30px; font-weight: 680; letter-spacing: -.025em; }
  .gone p { color: var(--sub); margin: 6px 0 16px; max-width: 44ch; }
</style>
