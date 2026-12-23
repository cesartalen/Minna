<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { app, remember } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { fill, now, whole } from "./fit.ts";
  import Form from "./Form.svelte";
  /** Everything a form has to say. It remembers where it was, and stops at whole lines. */
  interface Props {
    sheet: Sheet; name: string; w: number; h: number;
    /** What the contents are made of. */
    of: unknown[]; ready?: boolean;
    /** How much larger a short text may be set, largest first. */
    scales?: number[];
    onmove?(box: HTMLElement): void; children: Snippet;
  }
  let { sheet, name, w, h, of, ready = true, scales = [1.3, 1.2, 1.1, 1.05], onmove, children }: Props = $props();
  const key = $derived(`scroll:${sheet.id}:${name}`);
  let rest: ReturnType<typeof setTimeout> | undefined;

  function onscroll(e: Event) {
    const box = e.currentTarget as HTMLElement;
    if (box.style.clipPath) box.style.clipPath = "";
    onmove?.(box);
    clearTimeout(rest);
    rest = setTimeout(() => {
      whole(box);
      if (box.scrollTop !== (app.remembered[key] ?? 0)) remember(key, Math.round(box.scrollTop) || null);
    }, 100);
  }
  function back(box: HTMLElement) {
    const top = Number(untrack(() => app.remembered[key]) ?? 0);
    if (top) box.scrollTop = top;
    untrack(() => onmove?.(box));
    return () => clearTimeout(rest);
  }
</script>

<Form {ready}>
  <div class="scroll" tabindex="-1" {onscroll} {@attach back}>
    <div class="text" {@attach fill(now(w, h, ready, ...of), scales)}>{@render children()}</div>
  </div>
</Form>

<style>
  .scroll { height: 100%; overflow: hidden auto; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
  .scroll:focus-visible { outline: 0; }
  .text { padding: 0 var(--p); display: flow-root; }
</style>
