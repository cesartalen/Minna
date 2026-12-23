<script lang="ts">
  import { setContext, untrack, type Snippet } from "svelte";
  import { app, remember } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { now } from "./fit.ts";
  import Form from "./Form.svelte";
  import { below, fill, unclip, whole } from "./scroll.ts";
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
  /** Goes up when a piece was drawn that had not been measured. While one scrolls that waits until it rests. */
  let drawn = $state(0);
  setContext("drew", () => rest || drawn++);

  function onscroll(e: Event) {
    const box = e.currentTarget as HTMLElement;
    unclip(box);
    hold(box);
    onmove?.(box);
    clearTimeout(rest);
    rest = setTimeout(() => {
      rest = undefined;
      whole(box);
      const was = app.remembered[key] as Place | undefined;
      if (Math.abs(box.scrollTop - (was?.[0] ?? 0)) >= 1) remember(key, box.scrollTop ? place(box) : null);
    }, 100);
  }
  /**
   * What one reads stays where it is when something above it changes. Browsers do that by themselves, but Chromium
   * does not in what has `container-type`.
   */
  let held: { e: Element; away: number } | undefined;
  function hold(box: HTMLElement) {
    held = undefined;
    const r = box.getBoundingClientRect();
    if (box.scrollTop)
      for (const share of [0.3, 0.45, 0.6]) {
        const e = document.elementFromPoint(r.left + r.width * 0.4, r.top + r.height * share)?.closest("button, p, h3, li");
        if (e && box.contains(e) && !e.closest("[data-over]")) return void (held = { e, away: below(box, e) });
      }
  }
  function steady(text: HTMLElement) {
    const box = text.parentElement!;
    const observer = new ResizeObserver(() => {
      const off = held?.e.isConnected ? below(box, held.e) - held.away : 0;
      if (Math.abs(off) > 1) box.scrollTop += off;
      hold(box);
    });
    observer.observe(text);
    return () => observer.disconnect();
  }
  /** Home and End lead to the first and the last of all. The arrow keys' list knows only what is drawn. */
  function onkeydown(e: KeyboardEvent) {
    if (!e.defaultPrevented || (e.key !== "Home" && e.key !== "End")) return;
    const box = e.currentTarget as HTMLElement;
    const end = e.key === "End";
    const go = (times: number) => {
      const at = document.activeElement!;
      box.scrollTo({ top: end ? box.scrollHeight : 0, behavior: "instant" });
      if (!end) at.scrollIntoView({ block: "nearest", behavior: "instant" });
      if (!times) return;
      setTimeout(() => {
        if (document.activeElement !== at) return; // one has gone on
        if (end) [...box.querySelectorAll<HTMLElement>("button:not(:disabled)")].findLast((b) => b.offsetParent)?.focus({ preventScroll: true });
        go(times - 1);
      }, 80);
    };
    go(4);
  }
  /** How far down, and the first note there with its distance to the top: what is above it is not always drawn, nor as high as before. */
  type Place = [top: number, note: string, away: number];
  const marks = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>("[data-note]")].filter((e) => !e.closest("[data-over]"));
  function place(box: HTMLElement): Place {
    const first = marks(box).find((e) => below(box, e) >= 0);
    return [Math.round(box.scrollTop), first?.dataset.note ?? "", first ? Math.round(below(box, first)) : 0];
  }
  function back(box: HTMLElement) {
    const was = untrack(() => app.remembered[key]) as Place | undefined;
    let again: typeof rest;
    if (was) {
      box.scrollTop = was[0];
      again = setTimeout(() => {
        const off = marks(box).filter((e) => e.dataset.note === was[1]).map((e) => below(box, e) - was[2]);
        if (off.length) box.scrollTop += off.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
      }, 60);
    }
    untrack(() => onmove?.(box));
    return () => (clearTimeout(rest), clearTimeout(again));
  }
</script>

<Form {ready}>
  <div class="scroll" role="none" tabindex="-1" {onscroll} {onkeydown} {@attach back}>
    <div class="text" {@attach steady} {@attach fill(now(w, h, ready, drawn, ...of), scales)}>{@render children()}</div>
  </div>
</Form>

<style>
  .scroll { height: 100%; overflow: hidden auto; overflow-anchor: none; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
  .scroll:focus-visible { outline: 0; }
  .text { padding: 0 var(--p); display: flow-root; zoom: var(--fill, 1); }
</style>
