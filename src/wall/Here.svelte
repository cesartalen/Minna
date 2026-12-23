<script lang="ts">
  import { tick, untrack } from "svelte";
  import Slot from "../Slot.svelte";
  import { focus } from "../page/open.svelte.ts";
  import { leaves, without } from "../page/tree.ts";
  import { changePage, openPage, uid } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { here } from "./here.ts";

  /** A note begun on the wall. When the person is done the sheet is that note, and an empty one is gone. */
  let { sheet }: { sheet: Sheet } = $props();
  // A sheet has its own form for as long as it is shown.
  const id = untrack(() => sheet.id);
  const draft = here.get(id);
  let ending = false;

  async function done(back = true) {
    if (ending) return;
    ending = true;
    await draft?.save();
    const leaf = leaves(openPage().root).find((l) => l.tabs.some((s) => s.id === id));
    // What could not be saved yet stays here, and is tried again.
    if (!leaf || (draft && !draft.id && draft.dirty)) return void (ending = false);
    here.delete(id);
    const note = draft?.id;
    changePage("", (p) => {
      const mine = leaves(p.root).find((l) => l.id === leaf.id)!;
      if (note) mine.tabs = mine.tabs.map((s) => (s.id === id ? { id: uid(), form: "note", note } : s));
      else p.root = without(p.root, leaf.id);
    });
    if (back && note) void focus(leaf.id);
  }
  // After a restart the text has been taken care of already, and there is nothing to write on.
  if (!draft) void tick().then(() => done(false));
  const write = (el: HTMLElement) => void tick().then(() => el.querySelector<HTMLElement>("[contenteditable]")?.focus({ preventScroll: true }));
  function onkeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    void done();
  }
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
  .text { flex: 1; align-self: stretch; min-height: 0; overflow-y: auto; }
</style>
