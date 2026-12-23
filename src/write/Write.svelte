<script lang="ts">
  import { untrack } from "svelte";
  import { core, type NoteId } from "../core.ts";
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import Slot from "../Slot.svelte";
  import { date, today } from "../ui.ts";
  import { app, changePage, go } from "../state.svelte.ts";
  import type { Node, Sheet } from "../types.ts";
  import { drafts, kept } from "./writing.svelte.ts";

  /** A page to write on. It is a note from the first letter, so nothing waits for a button. */
  const PAGE = "form:write";
  let { sheet }: { sheet: Sheet; w: number; h: number } = $props();
  /** Fading away, so the next note is not begun here. */
  const own = $derived(sheet.id === PAGE);
  const over = $derived(own && app.page !== PAGE);
  const w = $derived(over ? null : drafts.now);
  $effect.pre(() => {
    if (!over && (!w || w.gone)) untrack(() => drafts.current());
  });

  let belongs = $state.raw<NoteId[]>([]);
  $effect(() => {
    const { text = "", id } = w ?? {};
    const timer = setTimeout(async () => {
      const found = text.trim().length > 3 ? await core.related(text, 3, id ?? undefined).catch(() => []) : [];
      if (w?.text === text) belongs = found;
    }, 400);
    return () => clearTimeout(timer);
  });
  const may = $derived(belongs.flatMap((id) => (id !== w?.id && notes.get(id)) || []));
  const folder = $derived(w?.folder);

  /** Back to the page before. A sheet for writing that lies among others becomes the note. */
  async function done() {
    if (own) go(String(app.remembered.before ?? "today"));
    const made = await drafts.done();
    if (!made) return;
    if (own || !made.id) return kept(made);
    const become = (n: Node): void =>
      n.t === "leaf" ? n.tabs.forEach((s) => s.id === sheet.id && Object.assign(s, { form: "note", note: made.id })) : n.kids.forEach(become);
    changePage("Writing here", (page) => page.root && become(page.root));
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    void done();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="write" {onkeydown}>
  <div class="page">
    <main>
      <p class="day">{date(today(), { weekday: "long", day: "numeric", month: "long" })}</p>
      {#if w}<Slot kind="piece" id="editor" props={{ draft: w, flow: true, onleave: done }} />{/if}
      <div class="foot">
        <button class="btn" title="Done (Escape)" onclick={() => done()}>Done</button>
        <span class="quiet">Kept while you write, {folder === "inbox" ? "in your inbox" : `in ${folder}`}.</span>
      </div>
    </main>
    <aside aria-live="polite">
      {#if may.length}
        <h2>This may belong with</h2>
        {#each may as n (n.id)}<button class="link" data-note={n.id} data-drag="note:{n.id}" onclick={() => run("open", n.id)}>{n.title}</button>{/each}
      {/if}
    </aside>
  </div>
</div>

<style>
  .write { height: 100%; overflow-y: auto; container-type: size; }
  .page { display: grid; justify-content: center; grid-template-columns: minmax(0, 660px); align-content: start; padding: clamp(20px, 7cqh, 64px) var(--p) 40px; }
  .day { color: var(--sub); font-size: 16px; padding-bottom: 12px; }
  .foot { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; margin-top: 24px; border-top: 1px solid var(--line); padding-top: 16px; }
  aside { padding-top: 22px; }
  h2 { font-size: 15px; font-weight: 600; margin-bottom: 4px; }
  aside .link { display: block; padding: 5px 0; font-weight: 600; font-size: 16px; }
  @container (min-width: 960px) {
    .page { grid-template-columns: minmax(0, 620px) 210px; column-gap: 56px; }
    aside { padding-top: 38px; }
  }
</style>
