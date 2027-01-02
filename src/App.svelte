<script lang="ts">
  import { tick } from "svelte";
  import { core } from "./core.ts";
  import Icon from "./Icon.svelte";
  import { making } from "./making.svelte.ts";
  import Near from "./Near.svelte";
  import { notes } from "./notes.svelte.ts";
  import { plugins, uncaught } from "./plugins.svelte.ts";
  import { get, list, ownerOf } from "./registry.svelte.ts";
  import Notice from "./shell/Notice.svelte";
  import { shell } from "./shell/shell.svelte.ts";
  import Slot from "./Slot.svelte";
  import { app, FIRST, trouble, zoom } from "./state.svelte.ts";
  import { and, hex } from "./ui.ts";

  const serif = '"Text Serif", Georgia, serif';

  let painting: ReturnType<typeof setTimeout> | undefined;
  const own = $derived(get("look", app.look.id) ?? get("look", "clear"));
  // A look is variables on the root, and everything else follows by itself. What is undefined is as in app.css.
  // Before the forms fit themselves, which measure with the size of text.
  $effect.pre(() => {
    const v = app.look;
    const look = own;
    const { dark } = app;
    const vars: Record<string, string | undefined> = {
      "--h": `${v.hue}`,
      "--c": v.ink ? "0" : "1",
      "--tz": `${zoom()}`,
      "--p": ["18px", undefined, "34px"][v.dense],
      "--head": ["38px", undefined, "48px"][v.dense],
      "--face": v.face === "book" ? serif : undefined,
      "--wide": v.face === "narrow" ? "78%" : undefined,
      "--read": v.read === "plain" ? "inherit" : undefined,
      ...look?.vars,
      ...(dark ? look?.dark : {}),
    };
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.classList.toggle("tinted", (app.space ?? FIRST) !== FIRST);
    for (const [name, value] of Object.entries(vars)) if (value) root.style.setProperty(name, value);
    const now = getComputedStyle(root);
    const told = () => void core.colours(hex(now.getPropertyValue("--col")), hex(now.getPropertyValue("--ink"))).catch(trouble);
    // When it has come to rest, but the first time before the window is seen: the core writes them down.
    clearTimeout(painting);
    painting = setTimeout(told, painting ? 100 : 0);
    return () => Object.keys(vars).forEach((name) => root.style.removeProperty(name));
  });

  /** Closed by a button in it, it does not give the keyboard back by itself. */
  function modal(el: HTMLDialogElement) {
    const from = document.activeElement as HTMLElement;
    el.showModal();
    return () => void tick().then(() => document.activeElement === document.body && (from.isConnected ? from : document.querySelector<HTMLElement>(".place"))?.focus({ preventScroll: true }));
  }

  /** One press is one press: a held Enter would go on to press whatever has focus next. In a text it is new lines. */
  function onkeydowncapture(e: KeyboardEvent) {
    if (!e.repeat || e.key !== "Enter" || !(e.target as Element).closest("button, a, input")) return;
    e.preventDefault();
    e.stopPropagation();
  }
  /** The field that somebody has just emptied. In any other empty one there is nothing of its own to undo. */
  let emptied: EventTarget | null = null;
  const oninputcapture = (e: Event) => void (emptied = (e.target as HTMLInputElement).value === "" ? e.target : null);
  function onkeydown(e: KeyboardEvent) {
    // Before there are notes there is nothing to command.
    if (e.defaultPrevented || e.isComposing || app.halted || !notes.folder) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = `${ctrl ? "Ctrl " : ""}${e.altKey ? "Alt " : ""}${e.shiftKey && (ctrl || e.key.length > 1) ? "Shift " : ""}${e.key}`.toLowerCase().replace("ctrl shift z", "ctrl y");
    // While somebody writes, plain letters are text, and undo is the field's own.
    const field = (e.target as Element).closest("input, textarea, select, [contenteditable]");
    const typed = !ctrl && !e.altKey && !/^F\d+$/.test(e.key);
    if (ctrl && e.altKey && e.key.length === 1 && !/[a-z0-9]/i.test(e.key)) return; // AltGr is told as both, and this is the sign it wrote
    if (field && (typed || (/^ctrl [zy]$/.test(key) && !field.matches("[type=range], [type=checkbox], [type=radio]") && ((field as HTMLInputElement).value !== "" || field === emptied)))) return;
    if (app.dialog && !document.querySelector("dialog:modal")) app.dialog = null; // the browser tells of it only later
    if (app.dialog && !ctrl) return;
    const command = list("command").find((c) => c.key?.toLowerCase().split(" or ").includes(key) && (!field || ctrl || ownerOf(c) !== "minna")); // Alt and an arrow is the text's own, unless a plugin wants it
    if (!command) return;
    e.preventDefault();
    command.run();
  }
  /** What is marked is let go of by a press beside it, which the browser does only where words can be marked. */
  function onmousedown(e: MouseEvent) {
    if (!e.defaultPrevented && getComputedStyle(e.target as Element).userSelect === "none") getSelection()?.removeAllRanges();
  }
</script>

<svelte:window {onkeydown} {onmousedown} {onkeydowncapture} {oninputcapture} onerror={(e) => uncaught((e as unknown as ErrorEvent).error, (e as unknown as ErrorEvent).filename)} onunhandledrejection={(e) => uncaught(e.reason)} />

<Slot kind="piece" id="shell" />
<Near />

<!-- Outside the shell, so that no shell can lose them. -->
{#if !shell.here && notes.folder && !app.halted}<Notice />{/if}
{#if making.list.length}
  <div class="making" role="status" data-over>
    <!-- The folder's name, since what a plugin calls itself comes from files that nobody has said yes to. -->
    <span><b>{and(making.list.map((p) => p.id))}</b> {making.list.length > 1 ? "are" : "is"} being made. {plugins.safe ? "Plugins are off this time, so nothing that is saved there runs." : "What is saved there runs at once."}</span>
    <button onclick={() => making.list.forEach((p) => void making.set(p.id, false))}>Stop</button>
  </div>
{/if}
{#if app.dialog}
  <!-- Each has its own: the last one tells that it is closed when the next may be open already. -->
  {#key app.dialog}
  {const id = app.dialog}
  <dialog class={{ wide: id === "settings" }} closedby="any" aria-label={(get("piece", id) as { title?: string } | undefined)?.title} {@attach modal} onclose={() => app.dialog === id && (app.dialog = null)}>
    <button class="tool sq" aria-label="Close" onclick={() => (app.dialog = null)}><Icon of="close" /></button>
    <Slot kind="piece" {id} />
    {@render message()}
  </dialog>
  {/key}
{:else}{@render message()}{/if}

<!-- In the dialog while there is one, since nothing outside it can be pressed then. Pressing it leaves the focus where one writes. -->
{#snippet message()}
{#if app.message}
  {const { text, actions } = $derived(app.message)}
  <div class={["message", { up: app.pick, over: making.list.length }]} role="status" data-over popover={app.dialog ? undefined : "manual"} {@attach (el) => { el.onmousedown = (e) => e.preventDefault(); if (el.popover) el.showPopover(); }}>
    <span>{text}</span>
    {#each actions as { title, run } (title)}<button onclick={() => { const go = run; app.message = null; go(); }}>{title}</button>{/each}
    <button aria-label="Close" onclick={() => (app.message = null)}>×</button>
  </div>
{/if}
{/snippet}

<style>
  /* `--ui`: a message or menu in here is as large as this already. */
  dialog { user-select: none; --ui: 1; zoom: var(--tz); margin: auto; width: min(var(--across, 560px), calc((100vw - 32px) / var(--tz))); max-height: calc((100dvh - 32px) / var(--tz)); overflow: auto; padding: 28px 32px; border: 0; border-radius: 10px; background: var(--bg); color: var(--ink); box-shadow: 0 24px 80px #0006; }
  .wide { --across: 680px; }
  dialog:focus-visible { outline: 0; }
  .sq { float: right; position: sticky; z-index: 1; top: -12px; margin: -12px -16px 0 8px; background: var(--bg); }
  dialog::backdrop { background: #0a142870; }
  .making { position: relative; z-index: 2147483647; zoom: var(--tz); display: flex; align-items: center; justify-content: center; gap: 4px 8px; min-height: 32px; padding: 3px 12px; background: var(--pen); color: var(--ink); font-size: 14px; line-height: 19px; }
  .making span { min-width: 0; overflow-wrap: anywhere; }
  .making b { display: inline-block; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
  .making button { padding: 3px 8px; font-weight: 700; }
  .making button:hover { text-decoration: underline; }
  .message { zoom: var(--ui, var(--tz)); position: fixed; inset: auto auto 20px 50%; translate: -50%; display: flex; align-items: center; gap: 12px; min-height: 40px; max-width: calc((100vw - 24px) / var(--tz)); padding: 3px 6px 3px 16px; border: 0; border-radius: 7px; background: var(--ink); color: var(--bg); font-weight: 500; }
  /* Above the tools of a wall. */
  :global(body:has(.stage + .near)) .message { bottom: 68px; }
  .message.over { margin-bottom: 40px; }
  .message button { padding: 6px 10px; font-weight: 700; white-space: nowrap; }
  .message button:focus-visible { outline-color: var(--bg); }
  /* Above the pages along the bottom, and above what is chosen. */
  @media (max-width: 760px) {
    .message { bottom: calc(70px + env(safe-area-inset-bottom)); width: max-content; }
    .up { bottom: calc(122px + env(safe-area-inset-bottom)); }
  }
</style>
