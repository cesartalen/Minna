<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { trouble } from "../state.svelte.ts";

  /** What a person gives to an agent of their own, ready to paste. */
  const prompt = $derived(`My notes are in ${notes.folder}. Read AGENTS.md there first, then follow it. Start by looking through my notes and telling me what you would tidy. Don't change anything until I say yes.`);
  let copied = $state(false);
  const copy = () => navigator.clipboard.writeText(prompt).then(() => (copied = true), trouble);
</script>

<article>
  <h1>Let an agent help</h1>
  <p>Paste this into an agent that can work with files on this computer, such as Claude Code. Everything it changes can be undone.</p>
  <blockquote>{prompt}</blockquote>
  <button class="btn" onclick={copy}>Copy</button>
  <span role="status">{copied ? "Copied" : ""}</span>
</article>

<style>
  h1 { margin-bottom: 12px; font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  p { font-size: 16px; line-height: 25px; }
  blockquote { margin: 16px 0; padding: 14px 16px; border-radius: 6px; background: var(--soft); font-size: 16px; line-height: 25px; overflow-wrap: anywhere; user-select: text; }
  span { margin-left: 12px; font-weight: 600; }
</style>
