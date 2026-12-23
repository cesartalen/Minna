<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { app, remember } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { fill, now, unclip, whole } from "./fit.ts";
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
    unclip(box);
    onmove?.(box);
    clearTimeout(rest);
    rest = setTimeout(() => {
      whole(box);
      const was = app.remembered[key] as Place | undefined;
      if (Math.abs(box.scrollTop - (was?.[0] ?? 0)) >= 1) remember(key, box.scrollTop ? place(box) : null);
    }, 100);
  }
  /** How far down, and the first note there with its distance to the top: what is above it is not always drawn, nor as high as before. */
  type Place = [top: number, note: string, away: number];
  const away = (box: HTMLElement, e: Element) => (e.getBoundingClientRect().top - box.getBoundingClientRect().top) / (box.getBoundingClientRect().height / box.offsetHeight || 1);
  const marks = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>("[data-note]")].filter((e) => !e.closest("[data-over]"));
  function place(box: HTMLElement): Place {
    const first = marks(box).find((e) => away(box, e) >= 0);
    return [Math.round(box.scrollTop), first?.dataset.note ?? "", first ? Math.round(away(box, first)) : 0];
  }
  function back(box: HTMLElement) {
    const was = untrack(() => app.remembered[key]) as Place | undefined;
    let drawn: typeof rest;
    if (was) {
      box.scrollTop = was[0];
      drawn = setTimeout(() => {
        const off = marks(box).filter((e) => e.dataset.note === was[1]).map((e) => away(box, e) - was[2]);
        if (off.length) box.scrollTop += off.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
      }, 60);
    }
    untrack(() => onmove?.(box));
    return () => (clearTimeout(rest), clearTimeout(drawn));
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
