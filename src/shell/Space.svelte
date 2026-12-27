<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { app, spaceOf } from "../state.svelte.ts";
  import type { Part } from "../types.ts";
  import { hold, makeSpace, moveSpace, nameSpace, removeSpace, shell, toPage } from "./shell.svelte.ts";
  import { cap, named } from "./wishes.ts";

  /** The dialog for a new space, or for the one that is open. */
  const fresh = app.dialog === "new-space";
  const now = $derived(spaceOf(app.arrangement));
  const all = $derived(app.arrangement.spaces ?? []);
  const at = $derived(all.indexOf(now!));
  /** Undo may take the space away, or go to another one. */
  const id = app.arrangement.space;
  $effect(() => {
    if (fresh || now?.id === id) return;
    done();
    void toPage();
  });
  let name = $state(fresh ? shell.space : "");
  /** What a person has said about a part. Otherwise the one with the space's name is in it. */
  let said = $state.raw<Record<string, boolean>>({});
  const has = (p: Part) => (fresh ? (said[p.id] ?? named(name, [p]) === p) : (now?.parts?.includes(p.id) ?? true));
  /** One that no part is about gets a part of its own, so that there is something in it from the start. */
  const own = $derived(fresh && name.trim() && !named(name, notes.parts) ? cap(name) : "");
  const done = () => (app.dialog = null);

  function make(e: Event) {
    e.preventDefault();
    if (!name.trim()) return;
    const parts = notes.parts.filter(has);
    done();
    void makeSpace(name.trim(), parts, !!own && (said[""] ?? true));
  }
</script>

<article>
  <h1>{fresh ? "New space" : "This space"}</h1>
  {#if fresh}<p>One for work, one for a language: each space has its own pages and its own look. Your notes stay together in one folder.</p>{/if}
  <form onsubmit={make}>
    {#if fresh}<input bind:value={name} placeholder="Work, Italian" aria-label="Name of the space" autocomplete="off" {@attach (el) => el.focus()} />
    {:else}<input value={now?.name} aria-label="Name of the space" autocomplete="off" onchange={(e) => { if (now?.id !== id) return; nameSpace(e.currentTarget.value); e.currentTarget.value = now!.name; }} />{/if}
    {#if fresh || now?.parts}
      <h2 id="space-parts">Parts in it</h2>
      <div class="parts" role="group" aria-labelledby="space-parts">
        {#each notes.parts as p (p.id)}
          <label><input type="checkbox" checked={has(p)} onchange={() => (fresh ? (said = { ...said, [p.id]: !has(p) }) : hold(p))} />{p.title}</label>
        {/each}
      </div>
      {#if own}<label class="own"><input type="checkbox" checked={said[""] ?? true} onchange={(e) => (said = { ...said, "": e.currentTarget.checked })} /><span>A new part, <b>{own}</b>, that gathers what is about it</span></label>{/if}
    {/if}
    {#if fresh}
      {#if !now}<p class="quiet">What you have now becomes a space too, called My notes.</p>{/if}
      <button class="btn" disabled={!name.trim()}>Make the space</button>
    {/if}
  </form>
  {#if !fresh}
    <div class="acts">
      <button class="btn alt" onclick={() => { done(); shell.yours = true; }}>Change its look</button>
      {#if all.length > 1}
        <button class="btn alt" aria-disabled={!at} onclick={() => at && moveSpace(-1)}>Move up</button>
        <button class="btn alt" aria-disabled={at === all.length - 1} onclick={() => at < all.length - 1 && moveSpace(1)}>Move down</button>
      {/if}
    </div>
    {#if all.length > 1}
      <p class="quiet">If you remove it, its pages and its look go. Your notes and parts stay, and you can undo it.</p>
      <button class="btn alt del" onclick={() => { done(); void removeSpace(); }}>Remove this space</button>
    {/if}
  {/if}
</article>

<style>
  h1 { margin-bottom: 8px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  h2 { margin: 22px 0 8px; font-size: 16px; font-weight: 680; }
  p { font-size: 16px; line-height: 24px; }
  form > input { width: 100%; height: 48px; margin-top: 14px; padding: 0 14px; font-size: 20px; font-weight: 600; box-shadow: inset 0 0 0 1px var(--line); }
  form > input:focus { outline: 2px solid var(--blue); outline-offset: -1px; }
  .parts { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
  label { display: flex; align-items: center; gap: 9px; min-height: 40px; padding: 0 14px 0 11px; border-radius: 5px; font-weight: 550; box-shadow: inset 0 0 0 1px var(--line); }
  label:hover { background: var(--hover); }
  label:has(:checked) { background: var(--soft); box-shadow: inset 0 0 0 1px var(--blue); }
  .own { width: fit-content; margin-bottom: 10px; padding-block: 8px; }
  label input { width: 16px; height: 16px; accent-color: var(--blue); }
  form .btn { margin-top: 18px; }
  .btn:is(:disabled, [aria-disabled="true"]) { opacity: .45; }
  .acts { display: flex; flex-wrap: wrap; gap: 6px; margin: 18px 0; }
  .btn.del { margin-top: 10px; color: var(--del); }
</style>
