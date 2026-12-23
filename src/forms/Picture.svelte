<script lang="ts">
  import type { Note } from "../types.ts";
  import { drawn, picture } from "./pictures.ts";
  /** A note's own picture. Its place is kept from the start, so nothing moves when it arrives. */
  let { note, words = false }: { note: Note; words?: boolean } = $props();
</script>

<figure class={{ words }}>
  <div class="place" data-stretch={words || undefined}>
    {#await picture(note) then address}
      {#if address && drawn(address)}
        <div class="drawing" role="img" aria-label={note.picture!.text} style:mask-image="url('{address}')"></div>
      {:else if address}
        <img src={address} alt={note.picture!.text} />
      {/if}
    {/await}
  </div>
  {#if words && note.picture!.text}<figcaption>{note.picture!.text}</figcaption>{/if}
</figure>

<style>
  figure { flex: 1 1 0; min-height: 0; }
  .place { height: 100%; }
  .words .place { height: clamp(110px, 16cqi, 230px); }
  .drawing { height: 100%; background: var(--ink); mask: 50% 100% / cover no-repeat; }
  img { display: block; width: 100%; height: 100%; object-fit: cover; }
  figcaption { font-size: 14px; color: var(--sub); margin-top: 6px; }
</style>
