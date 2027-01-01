<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import Slot from "../Slot.svelte";
  import { focus } from "../page/open.svelte.ts";
  import { leaves, without } from "../page/tree.ts";
  import { app, changePage, openPage, remember, uid } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { ctrlEnter } from "../ui.ts";
  import { drafts, recovered, type Writing } from "../write/writing.svelte.ts";
  import { dones, ends, here, isNew, take, WRITING } from "./here.ts";

  /** A note begun on the wall. When the person is done the sheet is that note, and an empty one is gone. */
  let { sheet }: { sheet: Sheet } = $props();
  // A sheet has its own form for as long as it is shown.
  const id = untrack(() => sheet.id);
  let draft = $state.raw<Writing | undefined>(here.get(id));
  /** The note all of it was saved in, if Minna was closed after that. */
  const saved = untrack(() => (sheet.data as { note?: string } | undefined)?.note);
  let ending = false;

  function done(back = true) {
    if (ending) return;
    ending = true;
    const all = end(back).finally(() => ends.delete(all));
    ends.add(all);
  }
  async function end(back: boolean) {
    await draft?.done();
    const leaf = leaves(openPage().root).find((l) => l.tabs.some((s) => s.id === id));
    // What could not be saved yet stays here, and is tried again.
    if (!leaf || (draft && !draft.id && draft.dirty)) return void (ending = false);
    here.delete(id);
    const note = draft?.id ?? saved;
    // The place and the note in it are one step.
    const i = app.steps.findLastIndex((s) => s.say === WRITING);
    const text = app.steps[i + 1];
    if (note && i >= 0 && text?.changes && !text.was) app.steps = app.steps.toSpliced(i, 2, { ...app.steps[i]!, changes: text.changes });
    changePage("", (p) => {
      const mine = leaves(p.root).find((l) => l.id === leaf.id)!;
      if (note) mine.tabs = mine.tabs.map((s) => (s.id === id ? { id: uid(), form: "note", note } : s));
      else p.root = without(p.root, leaf.id);
    });
    if (back && note) void focus(leaf.id);
  }
  onMount(() => {
    const mine = () => done(false);
    dones.set(id, mine);
    return () => void (dones.get(id) === mine && dones.delete(id));
  });
  // After a restart one goes on where one was, or finds the note that all of it was saved in.
  onMount(async () => {
    if (draft) return;
    const w = await recovered(id);
    if (!w || w.gone) return done(false);
    if (drafts.now === w) {
      drafts.now = null; // it is written here, and not on the page for writing
      remember("draft", null);
    }
    draft = here.get(id) ?? take(id, w);
  });
  const write = (el: HTMLElement) => {
    if (isNew(id)) void tick().then(() => el.querySelector<HTMLElement>("[contenteditable]")?.focus({ preventScroll: true }));
  };
  const onkeydown = ctrlEnter(() => done());
  function onfocusout(e: FocusEvent) {
    const sheet = (e.currentTarget as Element).closest("[data-leaf]");
    if (document.hasFocus() && !(e.relatedTarget && sheet?.contains(e.relatedTarget as Node))) void done(false);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="here" {onkeydown} {onfocusout}>
  <div class="text" {@attach write}>{#if draft}<Slot kind="piece" id="editor" props={{ draft, flow: true, onleave: () => done() }} />{/if}</div>
  <button class="btn" title="Done (Escape)" onclick={() => done()}>Done</button>
</div>

<style>
  .here { height: 100%; display: flex; flex-direction: column; align-items: start; gap: 10px; padding: 4px var(--p) 16px; }
  .text { flex: 1; align-self: stretch; min-height: 0; overflow-y: auto; container-type: size; }
</style>
