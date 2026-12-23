<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { say, trouble } from "../state.svelte.ts";
  let { note }: { note: string } = $props();

  async function onchange(e: Event) {
    try {
      const saved = await notes.save(note, (e.target as HTMLTextAreaElement).value);
      if (!saved.ok) say("Somebody else changed this note just now, so yours was not saved.");
    } catch (e) {
      trouble(e);
    }
  }
</script>

<textarea aria-label="Text" value={notes.text(note) ?? ""} {onchange}></textarea>

<style>
  textarea { resize: none; padding: 0 var(--p) var(--p); font: 400 19px/31px var(--read); }
  textarea:focus-visible { outline: 0; }
</style>
