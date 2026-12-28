<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { trouble } from "../state.svelte.ts";
  import { shell } from "./shell.svelte.ts";

  /** What a person gives to an agent of their own, ready to paste. */
  const PLACE = "Paste this into an agent that can work with files on this computer, such as Claude Code.";
  const UNDO = "Everything it changes can be undone.";
  const FIRST = "Read AGENTS.md there first, then follow it.";
  const wish = $derived(shell.wish.trim());
  const some = $derived({
    tidy: { title: "Tidy my notes", after: UNDO, text: `. ${FIRST} Start by looking through my notes and telling me what you would tidy. Don't change anything until I say yes.` },
    questions: { title: "Make questions from my notes", after: UNDO, text: `. ${FIRST} Suggest up to ten questions worth remembering from my notes, and show me which note each belongs in. Add them only when I say yes, and don't change my own words.` },
    page: { title: "Suggest a page", after: "The page is yours only if you keep it.", text: `. ${FIRST} Look at what I have been writing about lately, and suggest one page that gathers it, as it says under “Suggest a page”. Don't change my notes.` },
    plugin: {
      title: "Change how Minna looks or works",
      after: "The plugin does nothing until you turn it on in Settings, and you can turn it off again there.",
      text: `, shown by an app called Minna. Read .minna/PLUGINS.md there first, then follow it. Make a plugin that does this: ${wish ? wish.replace(/\.*$/, ".") : "…"} Don't change my notes. If something is unclear, ask me before you begin. When it is ready, tell me how to turn it on in Minna. If it doesn't work, read .minna/errors.txt and fix it.`,
    },
  });
  const prompt = $derived(`My notes are in ${notes.folder}${some[shell.agent].text}`);
  let copied = $state("");
  const copy = () => navigator.clipboard.writeText(prompt).then(() => (copied = prompt), trouble);
</script>

<article>
  <h1>Let an agent help</h1>
  <p>{PLACE} {some[shell.agent].after}</p>
  <div role="radiogroup" aria-label="What it should do">
    {#each Object.entries(some) as [id, { title }] (id)}<label><input type="radio" name="agent" value={id} bind:group={shell.agent} />{title}</label>{/each}
  </div>
  {#if shell.agent === "plugin"}
    <!-- Whoever came here to make one begins to write. Who is choosing goes on choosing. -->
    <label class="wish">What would you like to change?<input bind:value={shell.wish} placeholder="Show my recipes as cards with big pictures" autocomplete="off" {@attach (el) => { if (!document.activeElement?.matches("[name=agent]")) el.focus(); }} /></label>
  {/if}
  <blockquote>{prompt}</blockquote>
  <button class="btn" disabled={shell.agent === "plugin" && !wish} onclick={copy}>Copy</button>
  <span role="status">{copied === prompt ? "Copied" : ""}</span>
</article>

<style>
  h1 { margin-bottom: 12px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  p { font-size: 16px; line-height: 25px; }
  div { display: grid; gap: 4px; margin-top: 12px; }
  label { display: flex; align-items: center; gap: 10px; min-height: 32px; font-size: 16px; font-weight: 550; cursor: pointer; }
  [type="radio"] { width: 17px; height: 17px; flex: none; margin: 0; accent-color: var(--blue); }
  .wish { display: grid; gap: 6px; margin-top: 12px; }
  .wish input { width: 100%; height: 40px; padding: 0 12px; box-shadow: inset 0 0 0 1px var(--line); font-weight: 400; }
  .wish input:focus { outline: 2px solid var(--blue); outline-offset: -1px; }
  .wish input::placeholder { color: var(--sub); opacity: 1; }
  blockquote { margin: 16px 0; padding: 14px 16px; border-radius: 6px; background: var(--soft); font-size: 16px; line-height: 25px; overflow-wrap: anywhere; user-select: text; }
  .btn:disabled { opacity: .5; }
  span { margin-left: 12px; font-weight: 600; }
</style>
