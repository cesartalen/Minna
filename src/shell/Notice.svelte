<script lang="ts">
  import { core, type Unsaved } from "../core.ts";
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { app, trouble } from "../state.svelte.ts";
  import { count } from "./wishes.ts";

  const left = $derived(notes.status.total - notes.status.done);
  const reading = $derived(["names", "reading"].includes(notes.status.phase) && left > 100);
  const lost = $derived(notes.unsaved[0]);

  let busy = $state(false);
  /** One at a time: a second click before the first is done would make a second note. */
  async function once(run: (text: Unsaved) => Promise<void>, text: Unsaved) {
    busy = true;
    await run(text).catch(trouble);
    busy = false;
  }
  async function forget(text: Unsaved) {
    await core.forget(text.key);
    notes.unsaved = notes.unsaved.filter((u) => u !== text);
  }
  async function rescue(text: Unsaved) {
    const saved = await notes.create(text.text);
    if (!saved.ok) return;
    await forget(text);
    run("open", saved.id);
  }
</script>

<!-- One calm line at the top of the page, only when there is something to know. -->
<div role="status">
  {#if notes.status.phase === "away"}
    <p><b>Your notes folder is away.</b> <span>Perhaps a drive is not connected. What you see is from last time, and all of it comes back with the folder.</span>
      <button class="tool" onclick={() => (app.dialog = "settings")}>Look for it</button></p>
  {:else if lost}
    <p><b>Something you wrote was not saved{notes.unsaved.length > 1 ? ` (${notes.unsaved.length})` : ""}.</b> <span class="words">“{lost.text.replace(/^---\n[^]*?\n---\n/, "").trim().slice(0, 120)}”</span>
      <button class="tool" disabled={busy} onclick={() => once(rescue, lost)}>Keep it as a note</button>
      <button class="tool" disabled={busy} onclick={() => once(forget, lost)}>I do not need it</button></p>
  {:else if reading}
    <p class="reading"><b>Reading your notes.</b> <span>{count(left, "note")} left, newest first. You can begin already.</span>
      <progress max={notes.status.total} value={notes.status.done} aria-label="Notes read"></progress></p>
  {:else if !notes.all.length}
    <p><span>A part is one subject, such as Italian. Each folder among your notes is one. An agent can make them: start it in your notes folder, where AGENTS.md tells it how.</span></p>
  {/if}
</div>

<style>
  div { grid-row: 2; }
  p { display: flex; align-items: center; gap: 4px 10px; min-height: 44px; padding: 5px 10px 5px var(--p); background: var(--soft); border-bottom: 1px solid var(--line); }
  b { font-weight: 650; white-space: nowrap; }
  span { flex: 1; min-width: 0; }
  .words { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tool { color: var(--blue); font-weight: 650; }
  progress { width: 140px; height: 4px; margin-right: 12px; appearance: none; border: 0; border-radius: 2px; overflow: hidden; background: var(--line); }
  progress::-webkit-progress-bar { background: var(--line); }
  progress::-webkit-progress-value { background: var(--blue); transition: width .3s; }
  @media (max-width: 760px) {
    p { flex-wrap: wrap; padding: 10px var(--p); }
    span, .words { flex: 1 0 100%; }
    .tool { padding: 0; margin-right: 14px; }
    progress { width: 100%; margin: 0; }
  }
</style>
