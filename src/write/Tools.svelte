<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { get } from "../registry.svelte.ts";
  import type { Note } from "../types.ts";
  import { nameOf, titled } from "./links.ts";
  import type { Mark } from "./md.ts";
  import type { About, Editor } from "./editor.ts";
  /** What can be done with the words that are chosen, with the table the caret is in, or on an empty line. It never takes the caret away. */
  let { ed, page, note }: { ed: Editor; page: HTMLElement; note?: string | null } = $props();

  let about = $state.raw<About | null>(null);
  let at = $state.raw<{ x: number; y: number; by: number } | null>(null);
  let width = $state(0);
  let held = false;
  /** Where the chosen words are to lead is being written. */
  let asking = $state(false);
  /** Where a "+" stands beside an empty line, and whether it was pressed. */
  let plus = $state.raw<{ x: number; y: number } | null>(null);
  let adding = $state(false);
  let file = $state<HTMLInputElement>();

  function look() {
    if (asking) return;
    const s = getSelection();
    const here = !held && document.activeElement === page && s?.rangeCount && page.contains(s.anchorNode);
    const now = here ? ed.about() : null;
    if (now?.name === undefined) shut = false;
    const name = shut ? undefined : now?.name;
    about = now && (!now.empty || now.type === "table" || now.blank || name !== undefined) && now.type !== "code" && now.type !== "raw" ? now : null;
    if (name !== word) [word, on] = [name, 0];
    plus = null;
    if (!about?.blank) adding = false;
    if (!about) return void (at = null);
    const range = s!.getRangeAt(0);
    const node = s!.focusNode!;
    const el = node instanceof HTMLElement ? node : node.parentElement!;
    const table = el.closest(about.blank ? "p" : "table");
    const box = (table ?? range).getBoundingClientRect();
    let view = page.parentElement!;
    while (view.parentElement && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
    const { x, width, top, bottom } = view.getBoundingClientRect();
    if (box.bottom < top || box.top > bottom) return void (at = null);
    if (about.blank && !adding) plus = { x: box.left - x > 40 ? box.left - 38 : box.right - 32, y: (box.top + box.bottom) / 2 - 16 };
    if (word !== undefined) return void (at = { x: box.left, y: box.bottom > innerHeight / 2 ? box.top - 6 : box.bottom + 6, by: 0 });
    // Over the table, or the beginning of what is chosen, so that it stays there while more is chosen. A phone has a bar of its own there.
    const first = innerWidth > 760 && (table ? box : range.getClientRects()[0]);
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

  /** The name of a note that is being written, after [[ or in the field. The notes it may be are shown. */
  let word = $state<string>();
  let on = $state(0);
  /** Put away by Escape, until another name is begun. */
  let shut = false;
  const found = $derived(word === undefined ? [] : titled(word, note));
  /** In the field only a title that begins so is chosen by itself, since what is written there may be a name for a new note. */
  function write(name: string) {
    word = name;
    on = name && found[0]?.title.toLowerCase().startsWith(name.toLowerCase()) ? 0 : -1;
  }
  function take(note: Note) {
    if (asking) {
      asking = false;
      ed.link(nameOf(note), true);
    } else ed.name(nameOf(note), note.title);
    word = undefined;
    soon();
  }
  function keys(e: KeyboardEvent) {
    if (word === undefined || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (by && found.length) on = (Math.max(on + by, by < 0 ? -1 : 0) + found.length) % found.length;
    else if ((e.key === "Enter" || (e.key === "Tab" && !asking)) && found[on]) take(found[on]!);
    else if (asking && e.key === "Enter") answer(word);
    else if (e.key === "Escape" && asking) answer();
    else if (e.key === "Escape" && found.length) [word, shut] = [undefined, true];
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  $effect(() => {
    page.addEventListener("keydown", keys, true);
    return () => page.removeEventListener("keydown", keys, true);
  });
  /** In the top layer, because the sheet around it is moved by a transform. */
  const above = (el: HTMLElement) => el.showPopover();
  const MARKS: [Mark, string, string][] = [["b", "B", "Bold (Ctrl B)"], ["i", "I", "Italic (Ctrl I)"]];
  const TURNS = [
    ["Title", "Heading (Ctrl Alt 2)", { type: "h", level: 2 }],
    ["List", "List (- and a space)", { type: "li" }],
    ["To do", "Something to tick ([] and a space)", { type: "li", check: false }],
    ["Quote", "Quote (> and a space)", { type: "quote" }],
  ] as const;
  const is = (to: (typeof TURNS)[number][2]) =>
    about!.type === to.type && (to.type !== "h" || about!.level === to.level) && (to.type !== "li" || (about!.check === undefined) === !("check" in to));
  const TABLE = [
    ["Add row", "row", true, "Down"], ["Remove row", "row", false, "Up"], ["Add column", "column", true, "Right"], ["Remove column", "column", false, "Left"],
  ] as const;
</script>

<svelte:document onselectionchange={soon} onscrollcapture={() => at && soon()} />
<svelte:window onpointerdown={() => (held = true)} onpointerup={() => ((held = false), soon())} onpointercancel={() => (held = false)} onresize={soon} />

{#snippet names()}
  {#if found.length}
    <div class="names" role="listbox" aria-label="Notes it may lead to">
      {#each found as n, i (n.id)}
        <button tabindex="-1" role="option" aria-selected={i === on} onclick={() => take(n)}><b>{n.title}</b> <span>{notes.partOf(n)?.title}</span></button>
      {/each}
    </div>
  {/if}
{/snippet}

<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden bind:this={file} onchange={() => (ed.pictures([...file!.files!]), (file!.value = ""))} />
<!-- A press takes no focus, so the words stay chosen. -->
{#if plus}
  <button class="plus" popover="manual" {@attach above} tabindex="-1" title="Add a table, a picture or something else" aria-label="Add a table, a picture or something else" onmousedown={(e) => e.preventDefault()} onclick={act(() => (adding = true))} style:left="{plus.x}px" style:top="{plus.y}px"><Icon of="plus" /></button>
{:else if at && word !== undefined && !asking}
  <div class={["at", { up: at.y > innerHeight / 2 }]} popover="manual" {@attach above} tabindex="-1" role="presentation" onmousedown={(e) => e.preventDefault()} style:left="clamp(8px, {at.x}px, calc(100vw - 348px))" style:top="{at.y}px">{@render names()}</div>
{:else if about && at && (adding || !about.blank)}
  <div class="tools" popover="manual" {@attach above} role="toolbar" aria-label="What to do with these words" tabindex="-1" onmousedown={(e) => (e.target as Element).tagName !== "INPUT" && e.preventDefault()} style:left="clamp(8px, {at.x - width * at.by}px, calc(100vw - {width + 8}px))" style:top="{at.y}px" bind:offsetWidth={width}>
    {#if asking}
      <input aria-label="Where the words lead" placeholder="An address or a note's name" value="" oninput={(e) => write(e.currentTarget.value)} {@attach (el) => el.focus()} onkeydown={keys} onblur={() => ((asking = false), soon())} />
      <div class={["at", { up: at.y > innerHeight / 2 }]}>{@render names()}</div>
    {:else}
      {#if !about.empty}
        {#each MARKS as [mark, sign, title] (mark)}
          <button tabindex="-1" class={["sign", mark]} {title} aria-label={title} aria-pressed={about.marks.includes(mark)} onclick={act(() => ed.mark(mark))}>{sign}</button>
        {/each}
        <button tabindex="-1" title="Link to a page or a note" aria-label="Link to a page or a note" aria-pressed={about.marks.includes("a") || about.marks.includes("w")} onclick={() => ([asking, word, on] = [true, "", -1])}>Link</button>
      {/if}
      {#if about.type === "table"}
        {#each TABLE as [sign, what, add, key] (sign)}
          <button tabindex="-1" title="{sign} (Ctrl Alt {key})" onclick={act(() => ed.table(what, add))}>{sign}</button>
        {/each}
      {:else}
        {#if !adding}<i></i>{/if}
        {#each TURNS as [sign, title, to] (sign)}
          <button tabindex="-1" {title} aria-label={title} aria-pressed={is(to)} onclick={act(() => ed.turn(to))}>{sign}</button>
        {/each}
        {#if adding}
          <i></i>
          <button tabindex="-1" onclick={act(() => ed.add("table"))}>Table</button>
          <button tabindex="-1" onclick={() => file!.click()}>Picture</button>
          <button tabindex="-1" title="A line across" onclick={act(() => ed.add("hr"))}>Line</button>
        {:else if get("command", "quiz")}<button tabindex="-1" title="A question with these words as its answer" onclick={act(ed.ask)}>Question</button>{/if}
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
  .plus { zoom: calc(1 / var(--tz)); position: fixed; inset: auto; margin: 0; border: 0; width: 32px; height: 32px; min-width: 0; padding: 0; display: grid; place-items: center; background: none; color: var(--sub); animation: in .2s .4s both; }
  .plus:hover { background: var(--hover); color: var(--ink); }
  .at { position: absolute; left: 0; top: calc(100% + 4px); }
  .at[popover] { zoom: calc(1 / var(--tz)); position: fixed; inset: auto; margin: 0; padding: 0; border: 0; overflow: visible; background: none; }
  .up { top: auto; bottom: calc(100% + 4px); }
  .up[popover] { bottom: auto; translate: 0 -100%; }
  .names { width: min(340px, calc(100vw - 16px)); padding: 4px; background: var(--ink); color: var(--bg); border-radius: 8px; box-shadow: 0 6px 24px #0003; }
  .names button { display: block; width: 100%; text-align: left; overflow: hidden; text-overflow: ellipsis; }
  .names [aria-selected="true"] { background: color-mix(in oklab, var(--bg) 22%, transparent); }
  .names b { font-weight: 600; }
  .names span { margin-left: 6px; font-weight: 400; opacity: .75; }
  @keyframes in { from { opacity: 0; translate: 0 4px; } }
  @media (max-width: 760px) { button, input { height: 40px; } button { padding: 0 6px; } }
</style>
