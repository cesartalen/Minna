<script lang="ts">
  import { get } from "../registry.svelte.ts";
  import type { Mark } from "./md.ts";
  import type { About, Editor } from "./editor.ts";
  /** What can be done with the words that are chosen, or with the table the caret is in. It never takes the caret away. */
  let { ed, page }: { ed: Editor; page: HTMLElement } = $props();

  let about = $state.raw<About | null>(null);
  let at = $state.raw<{ x: number; y: number; by: number } | null>(null);
  let width = $state(0);
  let held = false;
  /** Where the chosen words are to lead is being written. */
  let asking = $state(false);

  function look() {
    if (asking) return;
    const s = getSelection();
    const here = !held && document.activeElement === page && s?.rangeCount && page.contains(s.anchorNode);
    const now = here ? ed.about() : null;
    about = now && (!now.empty || now.type === "table") && now.type !== "code" && now.type !== "raw" ? now : null;
    if (!about) return void (at = null);
    const box = (about.empty ? (s!.anchorNode as Node).parentElement!.closest("table") : s!.getRangeAt(0))?.getBoundingClientRect();
    if (!box) return void (at = null);
    let view = page.parentElement!;
    while (view.parentElement && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
    const { x, width, top, bottom } = view.getBoundingClientRect();
    if (box.bottom < top || box.top > bottom) return void (at = null);
    // Over the beginning of what is chosen, so that it stays there while more is chosen. A phone has a bar of its own there.
    const first = !about.empty && innerWidth > 760 && s!.getRangeAt(0).getClientRects()[0];
    if (first && first.top > top + 84) return void (at = { x: first.left, y: first.top - 44, by: 0 });
    const low = Math.min(bottom, innerHeight) - 54;
    at = { x: x + width / 2, y: box.bottom < low - 8 ? low : top + 12, by: 0.5 };
  }
  let frame = 0;
  const soon = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(look);
  };
  $effect(() => () => cancelAnimationFrame(frame));

  const act = (what: () => void) => () => {
    what();
    soon();
  };
  const answer = (to?: string) => {
    asking = false;
    if (to === undefined) page.focus({ preventScroll: true });
    else ed.link(to.trim());
    soon();
  };
  function keys(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    answer(e.key === "Enter" ? e.currentTarget.value : undefined);
  }
  /** In the top layer, because the sheet around it is moved by a transform. */
  const above = (el: HTMLElement) => el.showPopover();
  const MARKS: [Mark, string, string][] = [["b", "B", "Bold (Ctrl B)"], ["i", "I", "Italic (Ctrl I)"]];
  const TURNS = [
    ["Title", "Heading (Ctrl Alt 2)", { type: "h", level: 2 }],
    ["List", "List (- and a space)", { type: "li" }],
    ["To do", "Something to tick ([] and a space)", { type: "li", check: false }],
    ["Quote", "Quote (> and a space)", { type: "quote" }],
  ] as const;
  const on = (to: (typeof TURNS)[number][2]) =>
    about!.type === to.type && (to.type !== "h" || about!.level === to.level) && (to.type !== "li" || (about!.check === undefined) === !("check" in to));
  const TABLE = [
    ["Add row", "row", true, "Down"], ["Remove row", "row", false, "Up"], ["Add column", "column", true, "Right"], ["Remove column", "column", false, "Left"],
  ] as const;
</script>

<svelte:document onselectionchange={soon} onscrollcapture={() => at && soon()} />
<svelte:window onpointerdown={() => (held = true)} onpointerup={() => ((held = false), soon())} onpointercancel={() => (held = false)} onresize={soon} />

<!-- A press takes no focus, so the words stay chosen. -->
{#if about && at}
  <div class="tools" popover="manual" {@attach above} role="toolbar" aria-label="What to do with these words" tabindex="-1" onmousedown={(e) => !asking && e.preventDefault()} style:left="clamp(8px, {at.x - width * at.by}px, calc(100vw - {width + 8}px))" style:top="{at.y}px" bind:offsetWidth={width}>
    {#if asking}
      <input aria-label="Where the words lead" placeholder="An address or a note's name" {@attach (el) => el.focus()} onkeydown={keys} onblur={() => ((asking = false), soon())} />
    {:else}
      {#if !about.empty}
        {#each MARKS as [mark, sign, title] (mark)}
          <button tabindex="-1" class={["sign", mark]} {title} aria-label={title} aria-pressed={about.marks.includes(mark)} onclick={act(() => ed.mark(mark))}>{sign}</button>
        {/each}
        <button tabindex="-1" title="Link to a page or a note" aria-label="Link to a page or a note" aria-pressed={about.marks.includes("a") || about.marks.includes("w")} onclick={() => (asking = true)}>Link</button>
      {/if}
      {#if about.type === "table"}
        {#each TABLE as [sign, what, add, key] (sign)}
          <button tabindex="-1" title="{sign} (Ctrl Alt {key})" onclick={act(() => ed.table(what, add))}>{sign}</button>
        {/each}
      {:else}
        <i></i>
        {#each TURNS as [sign, title, to] (sign)}
          <button tabindex="-1" {title} aria-label={title} aria-pressed={on(to)} onclick={act(() => ed.turn(to))}>{sign}</button>
        {/each}
        {#if get("command", "quiz")}<button tabindex="-1" title="A question with these words as its answer" onclick={act(ed.ask)}>Question</button>{/if}
      {/if}
    {/if}
  </div>
{/if}

<style>
  .tools { zoom: calc(1 / var(--tz)); position: fixed; inset: auto; margin: 0; border: 0; overflow: visible; display: flex; align-items: center; gap: 1px; padding: 3px; background: var(--ink); color: var(--bg); border-radius: 8px; box-shadow: 0 6px 24px #0003; animation: in .12s var(--ease); }
  button { height: 32px; min-width: 32px; padding: 0 9px; font-size: 14px; font-weight: 550; text-align: center; white-space: nowrap; }
  button:hover { background: color-mix(in oklab, var(--bg) 16%, transparent); }
  button[aria-pressed="true"] { background: var(--bg); color: var(--ink); }
  input { width: 260px; height: 32px; padding: 0 9px; border: 0; outline: 0; background: none; color: inherit; font: 15px var(--face); }
  input::placeholder { color: inherit; opacity: .75; }
  .b { font-weight: 800; }
  .i { width: auto; height: 32px; font-family: var(--read); font-style: italic; font-size: 17px; }
  i { width: 1px; height: 18px; margin: 0 4px; background: color-mix(in oklab, var(--bg) 30%, transparent); }
  @keyframes in { from { opacity: 0; translate: 0 4px; } }
  @media (max-width: 760px) { button, input { height: 40px; } button { padding: 0 6px; } }
</style>
