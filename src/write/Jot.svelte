<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { leaves } from "../page/tree.ts";
  import { run } from "../registry.svelte.ts";
  import { app, openPage, remember } from "../state.svelte.ts";
  import { jot } from "./writing.svelte.ts";

  /** A field for one thought. Enter keeps it as a note, in the page's part if there is just one and it has a folder. */
  let text = $state(String(app.remembered.jot ?? ""));
  let field: HTMLInputElement;
  const part = $derived.by(() => {
    const [one, more] = leaves(openPage().root).flatMap((l) => l.tabs);
    const part = more ? undefined : notes.part(one?.part ?? "");
    return part?.folders[0] && !part.folders.includes("*") ? part : undefined;
  });
  /** Nothing was typed since a note was kept, so undo and redo are about that one. */
  let fresh = false;
  function keep() {
    if (!text.trim()) return;
    void jot(text.trim(), part);
    set("");
    fresh = true;
    field.focus(); // for the next one
  }
  function set(now: string) {
    text = now;
    fresh = false;
    remember("jot", now || null);
  }
  function onkeydown(e: KeyboardEvent) {
    const back = fresh && (e.ctrlKey || e.metaKey) && { z: "undo", y: "redo", Z: "redo" }[e.key];
    if (back) {
      e.preventDefault();
      run(back);
    }
    if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
    e.preventDefault();
    e.key === "Enter" ? keep() : field.blur();
  }
</script>

<div>
  <input bind:this={field} bind:value={() => text, set} {onkeydown} placeholder={part ? `Write in ${part.title}` : "Write anything"} aria-label="Write a quick note, then press Enter" autocomplete="off" />
  {#if text.trim()}<button class="keep" onclick={keep}>Keep</button>
  {:else}<button class="tool sq" title="A whole page to write on (N)" aria-label="A whole page to write on" onclick={() => run("write")}><Icon of="pen" /></button>{/if}
</div>

<style>
  div { position: relative; align-self: center; }
  input { width: 100%; height: 36px; padding: 0 62px 0 14px; background: var(--col); text-overflow: ellipsis; }
  input::placeholder { color: var(--sub); opacity: 1; }
  input:focus { outline: 2px solid var(--blue); outline-offset: -1px; background: var(--bg); }
  button { position: absolute; right: 2px; top: 2px; }
  .keep { height: 32px; padding: 0 12px; color: var(--blue); font-weight: 650; }
  .keep:hover { background: var(--hover); }
</style>
