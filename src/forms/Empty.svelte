<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { get, run } from "../registry.svelte.ts";
  import { zoom } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { now, shrink } from "./fit.ts";
  import Form from "./Form.svelte";
  import { soft } from "./words.ts";
  /** A part with nothing in it yet, or with nothing that suits the form. */
  interface Props { sheet: Sheet; w: number; h: number; /** Something is on its way that may have what is missing. */ waits?: boolean; title?: string; text?: string }
  let { sheet, w, h, waits = false, title, text }: Props = $props();
  const part = $derived(notes.part(sheet.part ?? ""));
  const still = $derived(waits || (!!part?.about && !notes.gather(part.about)));
  const where = $derived(part?.about ? `about ${part.about}` : !part || part.folders.includes("*") ? "here" : `in ${part.title}`);
</script>

<Form ready={!still}>
  <div class="empty" {@attach shrink(now(w, h, title, where, still))}>
    <h2>{still ? "One moment" : (title ?? soft(`Nothing ${where} yet`, 7))}</h2>
    <p>{still ? "Your notes are being read." : (text ?? `Everything you write ${part?.about ? "about it " : ""}gathers here.`)}</p>
    {#if !still && !text && get("command", "write")}<button class="btn" onclick={() => run("write", part?.id)}>{w / zoom() < 270 ? "Write" : "Write the first note"}</button>{/if}
  </div>
</Form>

<style>
  .empty { height: 100%; overflow: hidden; user-select: none; padding: 4px var(--p) calc(var(--p) * .7); }
  h2 { font-size: max(15px, clamp(22px, min(9cqi, 17cqh), 56px) * var(--k, 1)); line-height: 1.04; font-weight: 700; letter-spacing: -.04em; text-wrap: balance; }
  p { margin-top: 10px; max-width: 46ch; font-size: calc(17px * max(.8, var(--k, 1))); line-height: 1.5; color: var(--sub); text-wrap: pretty; }
  .btn { margin-top: 18px; height: auto; min-height: 40px; padding: 8px 18px; }
  @container (max-height: 190px) or (max-width: 200px) { p { display: none; } .btn { margin-top: 10px; } }
  @container (max-height: 90px) { .btn { display: none; } }
</style>
