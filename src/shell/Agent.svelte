<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { trouble } from "../state.svelte.ts";

  /** What a person gives to an agent of their own, ready to paste. */
  const PROMPTS = {
    "Tidy my notes": "Start by looking through my notes and telling me what you would tidy. Don't change anything until I say yes.",
    "Make questions from my notes": "Suggest up to ten questions worth remembering from my notes, and show me which note each belongs in. Add them only when I say yes, and don't change my own words.",
  };
  let chosen = $state<keyof typeof PROMPTS>("Tidy my notes");
  const prompt = $derived(`My notes are in ${notes.folder}. Read AGENTS.md there first, then follow it. ${PROMPTS[chosen]}`);
  let copied = $state("");
  const copy = () => navigator.clipboard.writeText(prompt).then(() => (copied = prompt), trouble);
</script>

<article>
  <h1>Let an agent help</h1>
  <p>Paste this into an agent that can work with files on this computer, such as Claude Code. Everything it changes can be undone.</p>
  <div role="radiogroup" aria-label="What it should do">
    {#each Object.keys(PROMPTS) as name (name)}<label><input type="radio" name="agent" value={name} bind:group={chosen} />{name}</label>{/each}
  </div>
  <blockquote>{prompt}</blockquote>
  <button class="btn" onclick={copy}>Copy</button>
  <span role="status">{copied === prompt ? "Copied" : ""}</span>
</article>

<style>
  h1 { margin-bottom: 12px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  p { font-size: 16px; line-height: 25px; }
  div { margin-top: 12px; }
  label { display: flex; align-items: center; gap: 10px; min-height: 32px; font-size: 16px; font-weight: 550; cursor: pointer; }
  input { width: 17px; height: 17px; margin: 0; accent-color: var(--blue); }
  blockquote { margin: 16px 0; padding: 14px 16px; border-radius: 6px; background: var(--soft); font-size: 16px; line-height: 25px; overflow-wrap: anywhere; user-select: text; }
  span { margin-left: 12px; font-weight: 600; }
</style>
