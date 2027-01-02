<script module lang="ts">
  /** How far down, and which thing one was reading, by its `data-place`, with its distance to the top. */
  type Place = [top: number, what: string, away: number];
  /** Where every form was left, also in the middle of a scroll. `remembered` has it as well, for the next start. */
  const places = new Map<string, Place>();
</script>

<script lang="ts">
  import { setContext, untrack, type Snippet } from "svelte";
  import { app, moving, remember } from "../state.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { find, now } from "./fit.ts";
  import Form from "./Form.svelte";
  import { below, evenTop, fill, unclip, whole } from "./scroll.ts";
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
  /** For a while there is less to see. Then one comes back to where one was. */
  const less = $derived(!!app.pick?.only && app.pick.from !== sheet.id);
  let rest: ReturnType<typeof setTimeout> | undefined;
  /** Goes up when a piece was drawn that had not been measured. While one scrolls that waits until it rests. */
  let drawn = $state(0);
  setContext("drew", () => rest || drawn++);
  const left = () => places.get(key) ?? (app.remembered[key] as Place | undefined);
  /** Is drawn from the start, wherever it is: only then its place is known. */
  const sought = $derived((void less, untrack(left))?.[1]);
  setContext("sought", () => sought);
  const pieces = new Set<() => void>();
  setContext("pieces", pieces);

  /** What one reads stays where it is when something above it changes. Browsers do that by themselves, but Chromium does not in what has `container-type`. */
  let held: { e: HTMLElement; away: number } | undefined;
  /** Where it was scrolled to from here. As long as it is there nobody has scrolled, and what is held is the same. */
  let set = 0;
  /** Somebody has scrolled since it was opened. Until then lines are as they were left. */
  let moved = false;
  function hold(box: HTMLElement) {
    const { top, height, bottom } = box.getBoundingClientRect();
    const under = (y: number) => (e: Element) => e.getBoundingClientRect().bottom > y;
    const seen = box.scrollTop ? find(box, "[data-place]").filter((e) => under(top)(e) && e.getBoundingClientRect().top < bottom) : [];
    const e = seen.find(under(top + height * 0.3)) ?? seen.at(-1);
    held = e && { e, away: below(box, e) };
    if (!less) places.set(key, [box.scrollTop, e?.dataset.place ?? "", held?.away ?? 0]);
  }
  function keep(box: HTMLElement) {
    // Where one jumped to nothing was drawn yet. Now there may be.
    if (!held && moved) hold(box);
    if (!held) return;
    const { away } = held;
    if (!held.e.isConnected) {
      // Drawn anew in another place.
      const e = box.querySelector<HTMLElement>(`[data-place="${CSS.escape(held.e.dataset.place!)}"]`);
      if (!e) return;
      held = { e, away };
    }
    const off = below(box, held.e) - away;
    if (Math.abs(off) > 0.5) box.scrollTop += off;
    set = box.scrollTop;
    // It could not stay, since the end has come nearer.
    if (moved && Math.abs(below(box, held.e) - away) > 1) hold(box);
  }
  /** Holds what is seen now, if it has moved. */
  function look(box: HTMLElement) {
    if (!box.clientHeight || Math.abs(box.scrollTop - set) <= 1) return;
    moved = true;
    set = -9;
    hold(box);
  }
  function onscroll(e: Event) {
    const box = e.currentTarget as HTMLElement;
    if (!box.clientHeight) return; // it has gone, and this comes late and says 0
    unclip(box);
    look(box); // where there are no scroll timelines
    onmove?.(box);
    clearTimeout(rest);
    moving.add(save);
    rest = setTimeout(() => {
      rest = undefined;
      whole(box);
      if (moved) evenTop(box);
      save();
    }, 100);
  }
  function save() {
    moving.delete(save);
    const now = places.get(key);
    if (!less && now && now[0] !== (app.remembered[key] as Place | undefined)?.[0]) remember(key, now[0] ? now : null);
  }
  function steady(text: HTMLElement) {
    const box = text.parentElement!;
    let still: typeof rest;
    const observer = new ResizeObserver(() => {
      if (!box.clientHeight) return; // it has gone
      text.style.paddingBottom = "";
      keep(box);
      clearTimeout(still);
      still = setTimeout(() => rest || !moved || evenTop(box), 150);
    });
    observer.observe(text);
    // The scroll event tells where it was a frame ago. On a slow computer that is far from what is seen, and one may leave right then.
    const steps = new ResizeObserver(() => look(box));
    steps.observe(box.lastElementChild!);
    return () => {
      clearTimeout(still);
      observer.disconnect();
      steps.disconnect();
    };
  }
  /** Home and End lead to the first and the last of all. The arrow keys' list knows only what is drawn. */
  function onkeydown(e: KeyboardEvent) {
    if (!e.defaultPrevented || (e.key !== "Home" && e.key !== "End")) return;
    const box = e.currentTarget as HTMLElement;
    const end = e.key === "End";
    const go = (times: number) => {
      const at = document.activeElement!;
      box.scrollTo({ top: end ? box.scrollHeight : 0, behavior: "instant" });
      for (const look of pieces) look(); // or a slow computer draws what is here after the last time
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
  function back(box: HTMLElement) {
    if (less) return;
    const [top, what, away] = untrack(left) ?? [0, "", 0];
    // What is below may take more room than one knew. Until it is drawn one must still get as far down.
    if (top) (box.firstElementChild as HTMLElement).style.paddingBottom = "100vh";
    box.scrollTop = top;
    const e = top ? box.querySelector<HTMLElement>(`[data-place="${CSS.escape(what)}"]`) : null;
    held = e ? { e, away } : undefined;
    moved = false;
    keep(box);
    set = box.scrollTop;
    untrack(() => {
      if (top) for (const look of pieces) look();
      onmove?.(box);
    });
    return () => {
      if (rest) save();
      clearTimeout(rest);
      rest = undefined;
    };
  }
</script>

<Form {ready}>
  <div class="scroll" role="none" tabindex="-1" {onscroll} {onkeydown} {@attach back}>
    <div class="text" {@attach steady} {@attach fill(now(w, h, ready, drawn, ...of), scales)}>{@render children()}</div>
    <i></i>
  </div>
</Form>

<style>
  .scroll { height: 100%; overflow: hidden auto; overflow-anchor: none; scroll-timeline: --at; }
  /* As wide as it has scrolled far, so that it is known in the same frame. */
  i { position: absolute; right: 100%; contain: strict; animation: at linear !important; animation-timeline: --at !important; }
  @keyframes at { from { width: 0; } to { width: 99999px; } }
  .scroll:focus-visible { outline: 0; }
  .text { padding: 0 var(--p); display: flow-root; zoom: var(--fill, 1); }
</style>
