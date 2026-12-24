<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { list } from "../registry.svelte.ts";
  import { shell } from "./shell.svelte.ts";
  const NAMES: Record<string, string> = { arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", escape: "Esc" };
  const shown = (key: string) => key.split(" ").map((k) => NAMES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k)).join(" ");
  const keys = $derived(list("command").filter((c) => c.key));
</script>

<article>
  <h1>How this works</h1>
  <p>You write, read, and answer a few questions when you feel like it. A line such as “<b>il conto :: the bill</b>” in a note is a question.</p>
  <p>A part is one subject, such as Italian. You put notes in it yourself, or it gathers what is about a word.</p>
  <p>{#if !shell.phone}Drag a name, a heading or a search result to an edge of what is on a page, and the space divides. In the middle, the two change places. Pull any border.{/if} Nothing you do here touches your notes.</p>
  <p>In the search field you can also say what you want: “diary beside Italian”, “larger text”. You see what would happen before it does.</p>
  {#if !shell.phone}
    <details>
      <summary>Let an agent help</summary>
      <ol>
        <li>Start your agent, such as Claude Code.</li>
        <li>Let it work in the folder {notes.folder}.</li>
        <li>Say: “Read AGENTS.md, then tidy my notes.”</li>
      </ol>
      <p>What it did is under What changed, and you can undo all of it.</p>
    </details>
    <details>
      <summary>Keys</summary>
      <dl><dt>Tab, then arrows</dt><dd>From list to list, then inside one</dd><dt>On a free wall</dt><dd>Double click writes a note, Ctrl and the wheel come closer</dd>{#each keys as c (c.id)}<dt>{shown(c.key!)}</dt><dd>{c.title}</dd>{/each}</dl>
    </details>
  {/if}
</article>

<style>
  h1 { margin-bottom: 12px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  p { margin-bottom: 12px; font-size: 16px; line-height: 25px; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 5px 18px; padding-top: 10px; font-size: 14px; }
  dt { font-weight: 600; }
  dd { color: var(--sub); }
  ol { margin: 8px 0 8px 20px; list-style: decimal; line-height: 25px; }
  details { padding-bottom: 12px; }
  summary { padding-top: 12px; border-top: 1px solid var(--line); font-weight: 600; cursor: pointer; }
</style>
