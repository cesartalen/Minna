<script lang="ts">
  import { get, keys as shown, list, ownerOf, run } from "../registry.svelte.ts";
  import { shell, works } from "./shell.svelte.ts";
  const keys = $derived(list("command").filter((c) => c.key && works(c)));
  /** The window is as Minna draws it. */
  const own = $derived(ownerOf(get("piece", "shell")) === "minna");
</script>

<article>
  <h1>How this works</h1>
  <p>You write and read. A part is one subject, such as Italian. You put notes in it yourself, or it gathers what is about a word.</p>
  <p>{#if !shell.phone}Drag a name, a heading or a search result to an edge of what is on a page, and it is divided. In the middle, the two change places. Pull any border.{/if} Nothing you do here touches your notes.</p>
  <p>A space, such as one for work, has pages, parts and a look of its own. Your notes are the same in all of them.</p>
  <p>In the search field you can also say what you want: “diary beside Italian”, “larger text”. You see what would happen before it does.</p>
  {#if !shell.phone}
    <p>An agent can tidy your notes. What it did is under What changed. <button class="link" onclick={() => run("agent")}>Let an agent help</button></p>
    <details>
      <summary>Keys</summary>
      <dl>{#if own}<dt>Tab, then arrows</dt><dd>From list to list, then inside one</dd><dt>On a free wall</dt><dd>Double click writes a note, Ctrl and the wheel come closer</dd>{/if}{#each keys as c (c.id)}<dt>{shown(c.key!)}</dt><dd>{c.title}</dd>{/each}</dl>
    </details>
  {/if}
</article>

<style>
  h1 { margin-bottom: 12px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  p { margin-bottom: 12px; font-size: 16px; line-height: 25px; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 5px 18px; padding-top: 10px; font-size: 14px; }
  dt { font-weight: 600; }
  dd { color: var(--sub); }
  details { padding-bottom: 12px; }
  summary { padding-top: 12px; border-top: 1px solid var(--line); font-weight: 600; cursor: pointer; }
</style>
