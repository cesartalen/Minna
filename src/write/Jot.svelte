<script lang="ts">
  import Icon from "../Icon.svelte";
  import { openPart, pageAt } from "../page/sheets.ts";
  import { run } from "../registry.svelte.ts";
  import { app, remember } from "../state.svelte.ts";
  import { jot } from "./writing.svelte.ts";

  /** A field for one thought. Enter keeps it as a note. */
  let text = $state(String(app.remembered.jot ?? ""));
  let field: HTMLInputElement;
  const part = $derived(openPart());
  /** An address is rather to be opened, when there is a plugin for it. */
  const site = $derived(pageAt(text));
  function open() {
    run("put", site!.what);
    set("");
  }
  function keep() {
    if (!text.trim()) return;
    void jot(text.trim(), part);
    set("");
    field.focus(); // for the next one
  }
  function set(now: string) {
    text = now;
    remember("jot", now || null);
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
    e.preventDefault();
    e.key === "Escape" ? field.blur() : site ? open() : keep();
  }
</script>

<div>
  <input bind:this={field} bind:value={() => text, set} {onkeydown} placeholder={part ? `Write in ${part.title}` : "Write anything"} aria-label="Write a quick note, then press Enter" autocomplete="off" />
  {#if text.trim()}<span>{#if site}<button title="Open {site.site} as a page beside what is here (Enter)" onclick={open}>Open it</button>{/if}<button class="keep" title="Keep it as a note" onclick={keep}>Keep</button></span>
  {:else}<button class="tool sq" title="A whole page to write on (N)" aria-label="A whole page to write on" onclick={() => run("write")}><Icon of="pen" /></button>{/if}
</div>

<style>
  div { position: relative; align-self: center; }
  input { width: 100%; height: 36px; padding: 0 62px 0 14px; background: var(--col); text-overflow: ellipsis; }
  input::placeholder { color: var(--sub); opacity: 1; }
  input:focus { outline: 2px solid var(--blue); outline-offset: -1px; background: var(--bg); }
  div:has(span > button + button) input { padding-right: 128px; }
  .tool, span { position: absolute; right: 2px; top: 2px; }
  span { display: flex; }
  span button { height: 32px; padding: 0 12px; color: var(--blue); font-weight: 650; }
  span button:hover { background: var(--hover); }
</style>
