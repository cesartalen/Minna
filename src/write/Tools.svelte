<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { failed, fell } from "../plugins.svelte.ts";
  import { get, list, ownerOf, placed } from "../registry.svelte.ts";
  import { asking as unwritten, hand } from "./hand.ts";
  import type { Entries, Note, Offer } from "../types.ts";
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
    const s = getSelection();
    // The words are not shown as chosen while the hand is in the bar and others have changed the text. They still are.
    if (asking || (document.activeElement!.closest(".tools") && !s?.rangeCount)) return;
    const here = !held && document.activeElement === page && s?.rangeCount && page.contains(s.anchorNode);
    const now = here ? ed.about() : null;
    if (now?.name === undefined) shut = false;
    const name = shut ? undefined : now?.name;
    if (name !== undefined || now?.before === undefined) forget();
    else if (now.before !== before) ask(now.before);
    about = now && (!now.empty || now.type === "table" || now.blank || name !== undefined || offered.length) && now.type !== "code" && now.type !== "raw" ? now : null;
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
    if (word !== undefined || offered.length) return void (at = { x: box.left, y: box.bottom > innerHeight / 2 ? box.top - 6 : box.bottom + 6, by: 0 });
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
    if (!getSelection()?.rangeCount) page.focus({ preventScroll: true });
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
  /** What plugins offer instead of what was just written, for as long as they are on. */
  let offers = $state.raw<{ by: Entries["suggest"]; title: string; more?: string; take(): void }[]>([]);
  const offered = $derived(offers.filter((o) => list("suggest").includes(o.by)));
  /** What can be chosen from the list. */
  const choices = $derived(
    word === undefined
      ? offered.map(({ title, more, take }, i) => ({ key: `${i}`, title, more, take }))
      : found.map((n) => ({ key: n.id, title: n.title, more: notes.partOf(n)?.title, take: () => take(n) })),
  );

  // ---------------------------------------------------------------- what plugins offer while one writes

  /** What they were asked about last. */
  let before: string | undefined;
  /** What stood before the caret when they were put away by Escape, until something is written that nobody has an offer for. */
  let quiet: string | undefined;
  /** Counts what is asked, so that a late answer to an old question is not shown. */
  let turn = 0;
  function forget() {
    turn++;
    before = undefined;
    if (offers.length) offers = [];
  }
  function ask(now: string) {
    forget();
    before = now;
    const some = hand.typed ? list("suggest") : [];
    if (!some.length) return void (quiet = undefined);
    const mine = turn;
    let any = false;
    const got = (s: Entries["suggest"], offer: Offer | null | undefined) => {
      if (!offer) return;
      if (!Array.isArray(offer.options)) throw new TypeError(`suggest "${s.id}": offer gives { instead, options: [...] }, or nothing`);
      if (!offer.options.length) return;
      any = true;
      if (mine !== turn) return;
      if (typeof offer.instead !== "string" || !now.endsWith(offer.instead)) throw new TypeError(`suggest "${s.id}": instead must be the end of what stands before the caret`);
      if (quiet !== undefined && (!offer.instead || now.length - offer.instead.length < quiet.length)) return; // not begun since then
      if (!offered.length) on = 0;
      offers = [...offers, ...offer.options.map((o) => ({ by: s, title: String(o.title), more: o.more && String(o.more), take: () => choose(s, offer.instead, o) }))].slice(0, 8);
    };
    const wait: Promise<void>[] = [];
    for (const s of some) {
      const fall = (e: unknown) => void queueMicrotask(() => fell("suggest", s, e));
      try {
        const offer = unwritten(() => s.offer(now, note ?? undefined));
        if (offer instanceof Promise) wait.push(offer.then((o) => (got(s, o), soon())).catch(fall));
        else got(s, offer);
      } catch (e) {
        fall(e);
      }
    }
    if (quiet !== undefined) void Promise.all(wait).then(() => mine === turn && !any && (quiet = undefined));
  }
  async function choose(s: Entries["suggest"], instead: string, { text = "", run }: Offer["options"][number]) {
    forget();
    hand.typed = false;
    const by = ownerOf(s);
    try {
      await ed.said(instead.length).put(String(text));
      run?.();
    } catch (e) {
      failed(by, e);
    }
    soon();
  }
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
    if (!/^(Shift|Control|Alt|AltGraph|Meta|CapsLock)$/.test(e.key)) hand.typed = !/^(Arrow|Home|End|Page|Escape|Enter|Tab|F\d)/.test(e.key) && !((e.ctrlKey || e.metaKey) && !e.altKey);
    // Put away, they come again with what is begun anew. Of what somebody fast writes between two pictures, no letter may be missed.
    if (quiet !== undefined && ed.about()?.before !== before) look();
    // Written on since they were offered, by somebody fast.
    if (offered.length && word === undefined && ed.about()?.before !== before) forget();
    if ((word === undefined && !offered.length) || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (by && choices.length) on = (Math.max(on + by, by < 0 ? -1 : 0) + choices.length) % choices.length;
    else if ((e.key === "Enter" || (e.key === "Tab" && !asking)) && choices[on]) choices[on]!.take();
    else if (asking && e.key === "Enter") answer(word);
    else if (e.key === "Escape" && asking) answer();
    else if (e.key === "Escape" && choices.length) {
      if (word === undefined) [offers, quiet, turn] = [[], before, turn + 1];
      else [word, shut] = [undefined, true];
      soon(); // a table has its bar again
    }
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
<svelte:window onpointerdown={() => ((held = true), (hand.typed = false))} onpointerup={() => ((held = false), soon())} onpointercancel={() => (held = false)} onresize={soon} />

{#snippet names()}
  {#if choices.length}
    <div class="names" role="listbox" aria-label={word === undefined ? "What it may be" : "Notes it may lead to"}>
      {#each choices as c, i (c.key)}
        <button tabindex="-1" role="option" aria-selected={i === on} onclick={c.take}><b>{c.title}</b> <span>{c.more}</span></button>
      {/each}
    </div>
  {/if}
{/snippet}

<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden bind:this={file} onchange={() => (ed.pictures([...file!.files!]), (file!.value = ""))} />
<!-- A press takes no focus, so the words stay chosen. -->
{#if plus}
  <button class="plus" data-over popover="manual" {@attach above} tabindex="-1" title="Add a table, a picture or something else" aria-label="Add a table, a picture or something else" onmousedown={(e) => e.preventDefault()} onclick={act(() => (adding = true))} style:left="{plus.x}px" style:top="{plus.y}px"><Icon of="plus" /></button>
{:else if at && (word !== undefined || offered.length) && !asking}
  <div class={["at", { up: at.y > innerHeight / 2 }]} data-over popover="manual" {@attach above} tabindex="-1" role="presentation" onmousedown={(e) => e.preventDefault()} style:left="clamp(8px, {at.x}px, calc(100vw - 348px))" style:top="{at.y}px">{@render names()}</div>
{:else if about && at && (adding || asking || !about.empty || about.type === "table")}
  <div class="tools" data-over popover="manual" {@attach above} role="toolbar" aria-label="What to do with these words" tabindex="-1" onmousedown={(e) => (e.target as Element).tagName !== "INPUT" && e.preventDefault()} style:left="clamp(8px, {at.x - width * at.by}px, calc(100vw - {width + 8}px))" style:top="{at.y}px" bind:offsetWidth={width}>
    {#if asking}
      <input aria-label="Where the words lead" placeholder="An address or a note's name" value="" oninput={(e) => write(e.currentTarget.value)} {@attach (el) => el.focus()} onkeydown={keys} onblur={() => ((asking = false), soon())} />
      <div class={["at", { up: at.y > innerHeight / 2 }]} data-over>{@render names()}</div>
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
        {#each placed(adding ? "line" : "words") as c (c.id)}<button tabindex="-1" onclick={act(() => c.run(note ?? undefined))}>{c.title}</button>{/each}
      {/if}
    {/if}
  </div>
{/if}

<style>
  .tools { zoom: calc(1 / var(--tz)); position: fixed; inset: auto; margin: 0; border: 0; overflow: visible; display: flex; flex-wrap: wrap; width: max-content; max-width: calc(100vw - 16px); align-items: center; gap: 1px; padding: 3px; background: var(--ink); color: var(--bg); border-radius: 8px; box-shadow: 0 6px 24px #0003; animation: in .12s var(--ease); }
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
