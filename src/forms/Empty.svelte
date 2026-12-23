<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { get, run } from "../registry.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { now, shrink } from "./fit.ts";
  import Form from "./Form.svelte";
  /** A part with nothing in it yet, or with nothing that suits the form. */
  let { sheet, w, h, ready, title = "Nothing here yet", text }: { sheet: Sheet; w: number; h: number; ready?: boolean; title?: string; text?: string } = $props();
  const part = $derived(notes.part(sheet.part ?? ""));
</script>

<Form {ready}>
  <div class="empty" {@attach shrink(now(w, h, title, text))}>
    <h2>{title}</h2>
    <p>{text ?? (part ? `Notes about “${part.about || part.title}” gather here as you write them.` : "Your notes gather here as you write them.")}</p>
    {#if !text && get("command", "write")}<button class="btn" onclick={() => run("write", part?.id)}>Write the first one</button>{/if}
  </div>
</Form>

<style>
  .empty { height: 100%; overflow: hidden; padding: 4px var(--p) calc(var(--p) * .7); }
  h2 { font-size: calc(clamp(22px, min(9cqi, 17cqh), 56px) * var(--k, 1)); line-height: 1.04; font-weight: 700; letter-spacing: -.04em; text-wrap: balance; }
  p { margin-top: 10px; max-width: 46ch; font-size: calc(17px * max(.8, var(--k, 1))); line-height: 1.5; color: var(--sub); text-wrap: pretty; }
  .btn { margin-top: 18px; }
  @container (max-height: 190px) or (max-width: 200px) { p { display: none; } .btn { margin-top: 10px; } }
  @container (max-height: 90px) { .btn { display: none; } }
</style>
