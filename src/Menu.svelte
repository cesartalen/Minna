<script lang="ts">
  import type { Snippet } from "svelte";
  import { arrows } from "./arrows.ts";
  import Icon from "./Icon.svelte";
  import type { icons } from "./ui.ts";

  /**
   * A button and what opens from it: beside it, or from below on a phone. It closes on Escape, a click elsewhere, or `close`.
   * Whatever takes text in it has focus at once, otherwise its first button. Its lines are buttons with the class `mi`;
   * `line` makes one that closes the menu and then runs.
   * `from` is a place to open at instead of a button, and what had the focus there.
   * `kind` is more classes for the button, such as `sq`. `wide` is for pictures rather than lines.
   */
  let {
    title,
    kind = "",
    wide = false,
    open = $bindable(false),
    from,
    button,
    children,
  }: { title: string; kind?: string; wide?: boolean; open?: boolean; from?: { x: number; y: number; el: HTMLElement }; button?: Snippet; children: Snippet<[close: () => void, line: Snippet<[icon: keyof typeof icons, text: string, run: () => void, more?: string, disabled?: boolean]>]> } = $props();

  let own = $state.raw<HTMLElement>();
  const opener = $derived(from?.el ?? own!);
  let was = false; // a press on the button closes the menu before the click comes
  const close = () => (open = false);

  function show(el: HTMLElement) {
    el.showPopover();
    const place = () => {
      const [r, { width: w, height: h }, zoom] = [from ? new DOMRect(from.x, from.y) : opener.getBoundingClientRect(), el.getBoundingClientRect(), el.currentCSSZoom];
      const x = r.left + w > innerWidth - 12 ? r.right - w : r.left;
      const y = r.bottom + 6 + h > innerHeight - 12 && r.top - h > 18 ? r.top - h - 6 : r.bottom + 6;
      el.style.setProperty("--x", `${Math.max(12, x) / zoom}px`);
      el.style.setProperty("--y", `${Math.max(12, Math.min(y, innerHeight - h - 12)) / zoom}px`);
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(el);
    window.addEventListener("resize", place);
    el.querySelector<HTMLElement>("input, button:not(:disabled)")?.focus({ preventScroll: true });
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      if (el.contains(document.activeElement)) opener.focus();
    };
  }
  /** From the field down to the first line, and Enter takes that line. */
  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Escape") e.stopPropagation(); // it closes the menu and nothing more
    if (!(e.target as Element).matches("input") || e.isComposing) return;
    const first = (e.currentTarget as Element).querySelector<HTMLElement>(".mi:not(:disabled)");
    if (e.key !== "Enter" && e.key !== "ArrowDown") return;
    e.preventDefault();
    if (e.key === "Enter") first?.click();
    else first?.focus();
  }
</script>

{#if button}<button bind:this={own} class="tool {kind}" {title} aria-label={title} aria-haspopup="dialog" aria-expanded={open} onpointerdown={() => (was = open)} onclick={() => { open = !open && !was; was = false; }}>{@render button()}</button>{/if}
{#snippet mi(icon: keyof typeof icons, text: string, run: () => void, more = "", disabled = false)}
  <button class={["mi", { del: icon === "close" }]} {disabled} onclick={() => { opener.focus({ preventScroll: true }); close(); run(); }}><Icon of={icon} /><span>{text}</span>{#if more}<small>{more}</small>{/if}</button>
{/snippet}
{#if open}
  <div class={["menu", { wide }]} popover="auto" role="dialog" aria-label={title} tabindex="-1" {onkeydown} ontoggle={(e) => e.newState === "closed" && close()} {@attach show} {@attach arrows}>
    {@render children(close, mi)}
  </div>
{/if}

<style>
  .menu { zoom: var(--ui, var(--tz)); position: fixed; inset: var(--y, 0) auto auto var(--x, 0); width: 268px; max-height: calc((100dvh - 24px) / var(--tz)); overflow: auto; padding: 6px; border: 0; border-radius: 8px; background: var(--bg); color: var(--ink); box-shadow: 0 0 0 1px var(--line), 0 24px 60px -10px #0a142840; font: 15px/22px Mona, "Segoe UI", system-ui, sans-serif; }
  .wide { width: auto; max-width: min(900px, calc((100vw - 24px) / var(--tz))); padding: 18px 20px 20px; }
  /* But not in a small picture of a form. */
  .menu :global(h2:where(:not(.mini *))) { padding: 9px 10px 4px; font-size: 13px; line-height: 22px; font-weight: 550; letter-spacing: 0; color: var(--sub); }
  .menu :global(hr) { margin: 6px 10px; border: 0; border-top: 1px solid var(--line); }
  .menu :global(p:where(:not(.mini *))) { padding: 4px 10px 8px; font-size: 14px; line-height: 20px; color: var(--sub); }
  .menu :global(input) { width: 100%; height: 38px; padding: 0 12px; box-shadow: inset 0 0 0 1px var(--line); }
  .menu :global(input::placeholder) { color: var(--sub); opacity: 1; }
  .menu :global(input:focus) { outline: 2px solid var(--blue); outline-offset: -1px; }
  .menu :global(.mi) { display: flex; align-items: center; gap: 11px; width: 100%; min-height: 34px; padding: 5px 10px; font-weight: 550; }
  .menu :global(.mi:is(:hover, :focus-visible):not(:disabled)) { background: var(--hover); }
  .menu :global(.mi:focus-visible) { outline-offset: -2px; }
  .menu :global(.mi:disabled) { opacity: .45; }
  .menu :global(.mi svg) { color: var(--sub); }
  .menu :global(.mi span) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .menu :global(.mi small) { margin-left: auto; font-size: 13px; color: var(--sub); white-space: nowrap; }
  .menu :global(.mi.del) { color: var(--del); }
  .menu :global(.pad) { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; padding: 2px 10px 8px; }
  .menu :global(.pad button) { height: 40px; display: grid; place-items: center; box-shadow: inset 0 0 0 1px var(--line); color: var(--blue); --map-w: 34px; --map-h: 24px; --map-dim: .75; }
  .menu :global(.pad button:hover) { background: var(--soft); box-shadow: inset 0 0 0 1px var(--blue); }
  @media (max-width: 760px) {
    .menu { inset: auto 0 0; width: auto; max-width: none; max-height: calc(84dvh / var(--tz)); padding: 14px 10px max(24px, env(safe-area-inset-bottom)); border-radius: 14px 14px 0 0; animation: up .22s var(--ease); }
    .menu::backdrop { background: #0a142870; }
    .menu :global(.mi) { min-height: 46px; font-size: 16px; }
    .menu :global(input) { height: 46px; font-size: 17px; }
  }
  @keyframes up { from { translate: 0 60px; opacity: 0; } }
</style>
