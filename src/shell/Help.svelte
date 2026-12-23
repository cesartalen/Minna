<script lang="ts">
  import { list } from "../registry.svelte.ts";
  import { app } from "../state.svelte.ts";
  import { shell } from "./shell.svelte.ts";
  const NAMES: Record<string, string> = { arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", escape: "Esc" };
  const shown = (key: string) => key.split(" ").map((k) => NAMES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k)).join(" ");
  const keys = $derived(list("command").filter((c) => c.key));
</script>

<article>
  <h1>How this works</h1>
  <p>You write, read, and answer a few questions when you feel like it. An agent can place new notes, tidy them and pick some news for you. What it did is under Last night, with its reasons, and you can undo all of it.</p>
  <p>Any page can hold several things. {#if !shell.phone}Drag a name, a heading or a search result to an edge of what is there, and the space divides. Drop it in the middle and the two change places, or on a heading and they share one. A page dropped on another is copied. Pull any border.{/if} Close something and its space goes back. Nothing you do to a page touches your notes.</p>
  {#if !shell.phone}<p>A page can also be a free wall, where things lie wherever you put them. Double click to write a note there, pull the wall itself to look around, and turn the wheel with Ctrl to come closer or see it all from afar.</p>{/if}
  <p>In the search field you can also say what you want: “diary beside Italian”, “make news bigger”, “a page for Lisbon”, “larger text”. You see what would happen before it does.</p>
  {#if !shell.phone}
    <dl><dt>Tab, then arrows</dt><dd>From list to list, then inside one</dd>{#each keys as c (c.id)}<dt>{shown(c.key!)}</dt><dd>{c.title}</dd>{/each}</dl>
  {/if}
  <button class="btn" onclick={() => (app.dialog = null)}>Close</button>
</article>

<style>
  h1 { margin-bottom: 12px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  p { margin-bottom: 12px; font-size: 16px; line-height: 25px; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 5px 18px; padding-top: 14px; border-top: 1px solid var(--line); font-size: 14px; }
  dt { font-weight: 600; }
  dd { color: var(--sub); }
  .btn { margin-top: 18px; }
</style>
