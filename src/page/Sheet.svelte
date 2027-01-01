<script module lang="ts">
  /** Those in sight that are not filled yet. */
  const first = new Set<object>();
</script>

<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import { answered } from "../plugins.svelte.ts";
  import { cubicOut } from "svelte/easing";
  import Icon from "../Icon.svelte";
  import Menu from "../Menu.svelte";
  import Slot from "../Slot.svelte";
  import { arrows } from "../arrows.ts";
  import { notes } from "../notes.svelte.ts";
  import { app, openPage, zoom } from "../state.svelte.ts";
  import type { Leaf, Pick } from "../types.ts";
  import { icons } from "../ui.ts";
  import { answer, bring, goBack, lits, whereIs, type Answer, type Went } from "./answers.ts";
  import { drag } from "./drag.svelte.ts";
  import Forms from "./Forms.svelte";
  import { glide, was } from "./glide.ts";
  import { answers, back, calm, close, closeNote, fill, keepNote, narrow, opened, show, stage } from "./open.svelte.ts";
  import { belonging, formOf, head, hueOf, itself, nameOf, pageName } from "./sheets.ts";
  import SheetMenu from "./SheetMenu.svelte";
  import { soon } from "./soon.ts";
  import { shown, type Rect } from "./tree.ts";

  /**
   * One leaf of a page, drawn by any layout: its frame, heading, menus, tabs, colour, form, the marks on what belongs to
   * what is chosen, and their number in the heading. It lies at `at` in the nearest positioned box, in pixels, heading included.
   *   <Sheet {leaf} at={{ x, y, w, h, z }}>…</Sheet>   children lie on top, for handles to size it by
   * `unseen`: nobody can read it now, so its form keeps the size it had until somebody can.
   * In the page it is `[data-leaf="<id>"]`, its heading `[data-drag="leaf:<id>"]`.
   * A form can put `data-panel` on its outermost element: then the whole sheet, with its heading, is a strong colour with white text.
   */
  let { leaf, at: place, beside = false, unseen = false, inert = false, children }: { leaf: Leaf; at: Rect & { z?: number }; beside?: boolean; unseen?: boolean; inert?: boolean; children?: Snippet } = $props();
  /** Where it was last, when it is off the page already and something here is still told of that. */
  let had = untrack(() => place);
  const at = $derived((had = place ?? had));
  const sheet = $derived(shown(leaf));
  const form = $derived(formOf(sheet));
  const open = $derived(opened());
  const page = $derived(openPage());
  const filled = $derived(open.fill === leaf.id);
  const many = $derived(leaf.tabs.length > 1);
  const alone = $derived(!beside && page.root?.t === "leaf");
  const before = $derived(beside ? open.trail?.at(-1) : undefined);
  /** What the heading says of what belongs to the chosen thing. */
  let said = $state.raw<Answer>({ count: 0, more: "" });
  // The name comes first. The control beside it gets shorter, then becomes a picture.
  const title = $derived(many ? leaf.tabs.map(nameOf).join("") : alone && nameOf(sheet) === pageName(page) ? "" : nameOf(sheet));
  /** The bar says its name and has its tools, on a phone also those above. What is left of the heading is a margin to hold it by.
   *  A note begins with its title, but nothing else says what a file is called. */
  const bare = $derived(!!stage.bar && (narrow.current ? !many && !said.count && sheet.form !== "file" && (!alone || !title) : alone && !title && !filled && page.layout === "tidy"));
  /** What it shows begins with a coloured area from edge to edge, which then reaches the bar. */
  let flush = $state(false);
  const top = $derived(bare ? (flush ? 0 : 14) : head());
  $effect(() => {
    if (!bare || narrow.current) return;
    const { parentElement } = tools;
    stage.bar!.append(tools);
    return () => parentElement!.append(tools);
  });
  /** A note says its name itself, until that has scrolled away. */
  let quiet = $state(untrack(() => form?.id === "note"));
  const listen = () => {
    const name = form?.id === "note" && body.querySelector("h1, .small > b");
    quiet = !!name && name.getBoundingClientRect().bottom > body.getBoundingClientRect().top;
  };
  const wide = $derived(at.w / zoom());
  const room = $derived(wide - title.length * 8.6 - (many ? leaf.tabs.length * 18 : 0) - (filled ? 110 : 0) - (said.count && 40 + said.more.length * 8) - 120);
  const tight = $derived(room < 40 && !beside && !filled);

  /** Somebody has just gone to the page that this sheet is, which is told once. */
  const fresh = $derived(app.opened === sheet.id);
  $effect(() => {
    if (fresh && drawn) void tick().then(() => (app.opened = "")); // not before the form has been made
  });
  /** The page shows at once with its headings, and the sheets are filled in while they fade in. */
  let drawn = $state(false);
  /** Nothing of the form is seen until all of it is there. */
  let whole = $state(false);
  const fillIn = () => soon(make);
  const make = () => {
    drawn = true;
    void tick().then(clear);
  };
  /** Where it lay in the layout before this one, and a picture of what was in it, until the form has found its sizes. */
  const old = untrack(() => was.get(leaf.id));
  function clear() {
    if (body?.querySelector(".wait")) return void requestAnimationFrame(clear);
    whole = true;
    if (old) {
      old.body?.remove();
      old.body = undefined;
    } else if (!calm.current && !beside) body?.animate({ opacity: [0, 1] }, 120);
  }
  function come(el: HTMLElement) {
    if (!old?.body) return;
    was.delete(leaf.id);
    body.before(old.body);
    old.body.inert = true;
    old.body.style.cssText += "position:absolute;top:var(--head)";
    untrack(() => glide(el, old.at, at));
  }
  // What is in sight comes first, and what is not is ready before anybody gets there.
  $effect(() => {
    if (drawn) return;
    if (beside || sheet.form === "here") return make(); // what is typed now belongs in it
    if (!unseen) {
      const me = {};
      first.add(me);
      requestAnimationFrame(fillIn);
      return () => first.delete(me); // filled, or gone
    }
    let timer = setTimeout(function later() {
      if (first.size) timer = setTimeout(later, 100);
      else fillIn();
    }, 400);
    return () => clearTimeout(timer);
  });
  let left = false;
  $effect(() => () => (left = true)); // also when it goes at once, without fading away
  const home = app.page;
  /** Pages change at once, and never show through each other. A note goes out to the side, as solid as it is. */
  const pass = (_: Element, coming: boolean) => ({
    duration: calm.current || coming || app.page !== home ? 0 : 240,
    easing: cubicOut,
    css: (t: number) => (beside ? `translate: ${100 - 100 * t}%` : `opacity: ${t}`),
  });

  let menu = $state(false);
  let pictures = $state(false);
  let grip: HTMLElement;
  let tools: HTMLElement;

  // What is in the sheet follows its frame within a few milliseconds a frame, see `soon`. When only the heading is left
  // the form keeps its last size, so that nothing has to be set again when it comes back.
  const room_ = () => ({ w: at.w, h: at.h - top });
  let inner = $state.raw(untrack(room_));
  const follow = (late: boolean) => {
    // Its turn may come while the sheet fades away, or after that.
    if (left || unseen || at.h <= top + 1) return;
    inner = room_();
    // Set anew after it has only been scaled, it comes forward instead of jumping.
    if (late && !calm.current) body?.animate({ opacity: [0.5, 1] }, { duration: 220, easing: "ease-out" });
  };
  $effect(() => {
    const { w, h } = room_();
    if (unseen) return;
    untrack(() => (w !== inner.w || h !== inner.h) && (stage.atOnce ? follow(false) : soon(follow)));
  });

  let strong = $state(untrack(() => !!form && !!answered("form", form, () => form.panel?.(sheet, at.w, at.h - top))));
  let body: HTMLElement;
  let wait: ReturnType<typeof setTimeout> | undefined;
  function count() {
    clearTimeout(wait);
    const { pick } = app;
    if (!pick || sheet.note || pick.from === sheet.id || itself(sheet, pick)) said = { count: 0, more: "" };
    // Measuring waits until everything has found its place.
    else wait = setTimeout(() => left || (said = answer(body, belonging(sheet, pick))), 120);
  }
  /** Marks whatever carries data-note, also inside a plugin's own form. */
  function marks(el: HTMLElement) {
    let was: Pick | null = null;
    /** Where it was before it scrolled by itself to show its answer, as long as nobody has read on from there. */
    let went: Went | undefined;
    const { id } = leaf;
    const mark = () => {
      const { pick } = app;
      const chosen = new Set(pick && !itself(sheet, pick) ? pick.notes : []);
      for (const e of el.querySelectorAll<HTMLElement>("[data-note], [data-lit]")) e.toggleAttribute("data-lit", chosen.has(e.dataset.note!));
      if (drawn) {
        strong = !!el.querySelector("[data-panel]");
        let first: Element | null = el;
        while ((first = first.firstElementChild) && getComputedStyle(first).backgroundColor === "rgba(0, 0, 0, 0)");
        flush = !strong && !!first && first.getBoundingClientRect().width > el.getBoundingClientRect().width * 0.95;
        listen();
      }
      answers(id, !!el.querySelector("[data-lit]"));
      count();
      if (pick && pick !== was && pick.from !== sheet.id) {
        const all = lits(el);
        if (all.length && all.every((e) => whereIs(e, el))) went = bring(all[0]!, el, went);
      }
      if (!pick && went) {
        goBack(went);
        went = undefined;
      }
      was = pick;
    };
    const reads = (e: Event) => {
      if ((e as KeyboardEvent).key !== "Escape") went = undefined; // which lets go
    };
    for (const what of ["wheel", "touchmove", "pointerdown", "keydown"]) el.addEventListener(what, reads, { passive: true });
    $effect(mark);
    // What a form hides since it has no room is only counted again.
    // One that fades away is not told of anything any more.
    const observer = new MutationObserver((all) => left || (all.some((e) => e.attributeName !== "hidden") ? mark() : count()));
    observer.observe(el, { childList: true, subtree: true, attributeFilter: ["data-note", "data-panel", "hidden"] });
    const scrolls = () => {
      if (left) return;
      listen();
      count();
    };
    el.addEventListener("scroll", scrolls, { capture: true, passive: true });
    return () => {
      answers(id, false);
      observer.disconnect();
      clearTimeout(wait);
    };
  }
  $effect(() => {
    void inner;
    count();
  });
  function more() {
    const own = app.pick && belonging(sheet, app.pick);
    const out = lits(body, own).filter((e) => whereIs(e, body));
    const next = out.find((e) => whereIs(e, body) > 0) ?? out[0];
    if ((next && bring(next, body)) || filled) return;
    // There is more than it can show at this size. Filling the page it shows all, and goes to the first when that is drawn.
    const { id } = leaf;
    fill(id);
    setTimeout(() => {
      const now = document.querySelector(`[data-leaf="${id}"] .body`); // on a wall it is another sheet that fills the page
      const [first] = now ? lits(now, own) : [];
      if (first && whereIs(first, now!)) bring(first, now!);
    }, 300);
  }

  /** The one that `arrows` lets the keyboard stop at. */
  const STOP = "button:not([tabindex='-1'])";
  function onkeydown(e: KeyboardEvent) {
    if (e.target !== grip || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (!e.repeat) close(leaf); // held down it would take away the next one too
    } else if ((e.key === "Enter" || e.key === " ") && !beside && !tools.hidden) menu = true;
    else if (e.key === "ArrowRight") (grip.querySelector<HTMLElement>(STOP) ?? tools.querySelector<HTMLElement>(STOP))?.focus();
    else return;
    e.preventDefault();
  }
</script>

<section
  data-leaf={leaf.id}
  aria-label={nameOf(sheet)}
  {inert}
  class={{ beside, drawn, flash: stage.flash === leaf.id, lifted: drag.held?.from === leaf.id && !drag.held.sheet }}
  style:transform="translate({at.x}px, {at.y}px)"
  style:width="{at.w}px"
  style:height="{at.h}px"
  style:--head={bare ? "14px" : null}
  style:z-index={at.z}
  onoutrostart={() => (left = true)}
  onintrostart={() => (left = false)}
  in:pass={true}
  out:pass={false}
  {@attach come}
>
  <div class={["paper", { unnamed: quiet && !unseen, flush: bare && flush, panel: strong, own: strong && hueOf(sheet) !== null, tint: !strong && hueOf(sheet) !== null }]} style:--h={hueOf(sheet)}>
    <header>
      {#if before}
        <button class="tool sq before" aria-label="Back to {notes.get(before)?.title ?? before}" title="Back to {notes.get(before)?.title ?? before}" onclick={back}><Icon of="left" /></button>
      {:else if filled}
        <button class="tool back" onclick={back}><Icon of="left" />{pageName(page)}</button>
      {/if}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="grip"
        role="group"
        tabindex="0"
        aria-label="{nameOf(sheet)}. Drag to move, or press Alt Shift and an arrow"
        data-drag="leaf:{leaf.id}"
        bind:this={grip}
        {onkeydown}
        ondblclick={(e) => !(e.target as Element).closest("button") && fill(leaf.id)}
      >
        {#if many}
          <div class="tabs" role="tablist" {@attach arrows}>
            {#each leaf.tabs as tab, i (tab.id)}
              <button role="tab" aria-selected={tab === sheet} data-drag="sheet:{tab.id}" onclick={() => show(leaf, i)}>{nameOf(tab)}</button>
            {/each}
          </div>
        {:else if title && !bare && !(quiet && !unseen)}
          <h2 class={{ slim: wide - title.length * 8.6 < (sheet.part ? 94 : 62) }}>{title}</h2>
        {/if}
        {#if said.count && !bare}
          <b class="count" aria-label="{said.count} belong to it">{said.count}</b>
          {#if said.more}<span class="more fits"><button class="link" onclick={more}>{said.more}</button></span>{/if}
        {/if}
      </div>
      <div class="tools" role="toolbar" aria-label="For {nameOf(sheet)}" hidden={narrow.current && !!stage.bar} bind:this={tools} {@attach arrows}>
        {#if beside}
          <button class="tool keep" onclick={keepNote}>Keep it here</button>
          <button class="tool sq" aria-label={open.wide ? "Beside the page" : "Fill the page"} title={open.wide ? "Beside the page (F)" : "Fill the page (F)"} onclick={() => fill(leaf.id)}><Icon of="fill" /></button>
          <button class="tool sq" aria-label="Close this note" title="Close (Escape)" onclick={closeNote}><Icon of="close" /></button>
        {:else if drawn || old}
          {#if !tight && !filled && !(alone && page.layout === "tidy")}
            <button class="tool sq hov" aria-label="Fill the page" title="Fill the page (F)" onclick={() => fill(leaf.id)}><Icon of="fill" /></button>
          {/if}
          {#if !tight && !filled && !bare && !(alone && page.id.includes(":"))}
            <button class="tool sq hov" aria-label="Take away" title="Take away (Delete)" onclick={() => close(leaf)}><Icon of="close" /></button>
          {/if}
          {#if sheet.part && form && room > -26}
            <Menu title="Shown as {form.title}. Change" kind={room > 130 ? "" : "sq"} wide bind:open={pictures}>
              {#snippet button()}{#if room > 130}<span>{form.title}</span><Icon of="down" />{:else}<Icon of={form.id in icons ? (form.id as keyof typeof icons) : "list"} />{/if}{/snippet}
              {#snippet children(close)}<Forms {sheet} {close} />{/snippet}
            </Menu>
          {/if}
          <Menu title="More for {nameOf(sheet)}" kind="sq" bind:open={menu}>
            {#snippet button()}<Icon of="dots" />{/snippet}
            {#snippet children(close)}<SheetMenu {leaf} {close} forms={() => (pictures = true)} />{/snippet}
          </Menu>
        {/if}
      </div>
    </header>
    <div class="body text" bind:this={body} hidden={at.h <= top + 1} style:width="{inner.w}px" style:height="{inner.h}px" style:scale={at.w / inner.w} style:opacity={whole ? null : 0} {@attach marks}>
      {#if drawn}{#key sheet.id}<Slot kind="form" id={[form?.id ?? "", "list"]} props={{ sheet, w: inner.w, h: inner.h, opened: fresh }} />{/key}{/if}
    </div>
  </div>
  {@render children?.()}
</section>

<style>
  section { position: absolute; left: 0; top: 0; contain: layout paint style; overflow: clip; background: var(--bg); box-shadow: 0 0 0 1px var(--line); }
  .paper { height: 100%; background: var(--bg); }
  .panel { background: var(--panel); color: #fff; }
  .lifted { opacity: .3; }
  .beside { box-shadow: -1px 0 0 var(--line), -22px 0 44px -30px #0a142850; }
  .beside > .paper { animation: slide .24s ease-out; }
  @keyframes slide { from { translate: 64px; } }
  .flash::after { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 3px var(--blue); pointer-events: none; opacity: 0; animation: flash 1s ease-out; }
  @keyframes flash { 0%, 40% { opacity: 1; } to { opacity: 0; } }

  header { --ui: 1; zoom: var(--tz); height: calc(var(--head) / var(--tz)); display: flex; align-items: center; padding: 0 6px 0 0; }
  .grip { flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; padding-left: calc(var(--p) / var(--tz)); cursor: grab; touch-action: none; user-select: none; }
  .grip:focus-visible { outline-offset: -2px; }
  /* An empty heading has its ring round the name in the note. */
  .unnamed .grip:focus-visible { outline: 0; }
  .unnamed:has(.grip:focus-visible) :global(:is(h1, .small > b)) { outline: 2px solid var(--blue); outline-offset: 4px; }
  .flush > header { position: relative; z-index: 1; margin-bottom: -14px; }
  .flush .grip:focus-visible { outline-color: #fff; }
  .tool + .grip { padding-left: 6px; }
  .tools { flex: none; display: flex; gap: 2px; }
  .panel :is(.grip, [role="tab"], .tools :global(.tool)):focus-visible, .panel .body :global(:focus-visible) { outline-color: #fff; }
  h2, [role="tab"] { min-width: 0; font-size: 15px; font-weight: 680; letter-spacing: -.012em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  h2 { flex: 0 1 auto; min-width: min(100%, 64px); }
  .slim { font-stretch: 75%; letter-spacing: -.02em; }
  /* Shown whole or not at all: what has no room beside the first, empty one goes to a line that is not seen. */
  .fits { display: flex; flex-wrap: wrap; min-width: 0; height: 28px; line-height: 28px; overflow: clip; }
  .fits::before { content: ""; height: 100%; }
  .tabs { display: flex; min-width: 0; height: 100%; margin-left: -9px; }
  [role="tab"] { padding: 0 9px; font-weight: 550; color: var(--sub); border-radius: 0; cursor: grab; }
  [role="tab"]:hover { color: var(--ink); }
  [role="tab"]:focus-visible { outline-offset: -2px; }
  [aria-selected="true"] { font-weight: 680; color: var(--ink); box-shadow: inset 0 -2px var(--ink); }
  .panel [role="tab"] { color: var(--psub); }
  .panel [aria-selected="true"] { color: #fff; box-shadow: inset 0 -2px #fff; }
  .count { flex: none; min-width: 22px; height: 22px; margin-left: 8px; padding: 0 6px; border-radius: 11px; background: var(--blue); color: var(--bg); font-size: 13.5px; line-height: 22px; font-weight: 700; text-align: center; }
  .panel .count { background: #fff; color: var(--panel); }
  .more { flex: none; max-width: calc(100% - 100px); }
  .more .link { padding: 0 7px; font-size: 13.5px; white-space: nowrap; }
  .panel .link { color: #fff; }
  header :global(.tool) { height: 30px; font-size: 13.5px; color: var(--sub); }
  header :global(.tool.sq) { width: 30px; }
  .panel > header :global(.tool) { color: #fff; }
  .panel > header :global(.tool:hover) { background: #ffffff22; }
  header .back { margin-left: calc(var(--p) - 9px); color: var(--ink); font-weight: 600; }
  .panel > header .back { color: #fff; }
  .tools .keep { color: var(--blue); font-weight: 650; }
  .hov { opacity: 0; }
  section:is(:hover, :focus-within) .hov { opacity: 1; }
  @media (hover: none) { .hov { opacity: 1; } }

  /* While something is pulled, what has not been set anew yet follows its frame as a picture of itself. */
  :global(:not(.still)) > section .body { scale: none !important; }
  /* As a layer of its own it is stretched, not drawn anew in each frame, which takes ten times as long. */
  :global(.still) > section .body { will-change: scale; }
  /* Inside, since a sheet cuts off what is outside it. */
  .body :global([data-note]:focus-visible) { outline-offset: -2px; }
  .body { contain: strict; transform-origin: 0 0; font-family: var(--face); font-stretch: var(--wide); }

  @media (max-width: 760px) {
    section { scroll-snap-align: start; scroll-snap-stop: always; box-shadow: none; }
    .grip { touch-action: auto; }
    /* The bar above has the way back. */
    .before, .back, .tools .hov, .beside .tools { display: none; }
    .tool + .grip { padding-left: var(--p); }
  }
</style>
