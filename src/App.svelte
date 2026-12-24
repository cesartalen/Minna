<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { core } from "./core.ts";
  import Icon from "./Icon.svelte";
  import { notes } from "./notes.svelte.ts";
  import { failed } from "./plugins.svelte.ts";
  import { get, list } from "./registry.svelte.ts";
  import Slot from "./Slot.svelte";
  import { app, trouble, zoom } from "./state.svelte.ts";
  import { hex } from "./ui.ts";

  const night = new MediaQuery("prefers-color-scheme: dark");
  const serif = '"Text Serif", Georgia, serif';

  // A look is variables on the root, and everything else follows by itself. What is undefined is as in app.css.
  // Before the forms fit themselves, which measure with the size of text.
  $effect.pre(() => {
    const v = app.look;
    const look = get("look", v.id) ?? get("look", "clear");
    const dark = v.mode === "dark" || (v.mode === "auto" && night.current);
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
    for (const [name, value] of Object.entries(vars)) if (value) root.style.setProperty(name, value);
    const now = getComputedStyle(root);
    core.colours(hex(now.getPropertyValue("--col")), hex(now.getPropertyValue("--ink"))).catch(trouble);
    return () => Object.keys(vars).forEach((name) => root.style.removeProperty(name));
  });

  /** One press is one press: a held Enter would go on to press whatever has focus next. In a text it is new lines. */
  function onkeydowncapture(e: KeyboardEvent) {
    if (!e.repeat || e.key !== "Enter" || !(e.target as Element).closest("button, a, input")) return;
    e.preventDefault();
    e.stopPropagation();
  }
  function onkeydown(e: KeyboardEvent) {
    // Before there are notes there is nothing to command.
    if (e.defaultPrevented || e.isComposing || app.halted || !notes.folder) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = `${ctrl ? "Ctrl " : ""}${e.altKey ? "Alt " : ""}${e.shiftKey && (ctrl || e.key.length > 1) ? "Shift " : ""}${e.key}`.toLowerCase().replace("ctrl shift z", "ctrl y");
    // While somebody writes, plain letters are text, and undo is the field's own.
    const field = (e.target as Element).closest("input, textarea, select, [contenteditable]");
    if (field && (!ctrl || (/^ctrl [zy]$/.test(key) && !field.matches("[type=range]")))) return;
    if (app.dialog && !ctrl) return;
    const command = list("command").find((c) => c.key?.toLowerCase().split(" or ").includes(key));
    if (!command) return;
    e.preventDefault();
    command.run();
  }

  /** A plugin's own address is in the error, so it can be named. */
  function onerror(error: unknown) {
    const id = /\/plugins\/([a-z0-9-]+)\//.exec((error as Error)?.stack ?? "")?.[1];
    if (id) failed(id, error);
  }
</script>

<svelte:window {onkeydown} {onkeydowncapture} onerror={(e) => onerror((e as unknown as ErrorEvent).error)} onunhandledrejection={(e) => onerror(e.reason)} />

<Slot kind="piece" id="shell" />

<!-- Outside the shell, so that no shell can lose them. -->
{#if app.dialog}
  <dialog aria-label={(get("piece", app.dialog) as { title?: string } | undefined)?.title} {@attach (el) => el.showModal()} onclose={() => (app.dialog = null)}>
    <button class="tool sq" aria-label="Close" onclick={() => (app.dialog = null)}><Icon of="close" /></button>
    <Slot kind="piece" id={app.dialog} />
    {@render message()}
  </dialog>
{:else}{@render message()}{/if}

<!-- In the dialog while there is one, since nothing outside it can be pressed then. Pressing it leaves the focus where one writes. -->
{#snippet message()}
{#if app.message}
  {const { text, actions } = $derived(app.message)}
  <div class={["message", { up: app.pick }]} role="status" popover={app.dialog ? undefined : "manual"} {@attach (el) => { el.onmousedown = (e) => e.preventDefault(); if (el.popover) el.showPopover(); }}>
    <span>{text}</span>
    {#each actions as { title, run } (title)}<button onclick={() => { const go = run; app.message = null; go(); }}>{title}</button>{/each}
    <button aria-label="Close" onclick={() => (app.message = null)}>×</button>
  </div>
{/if}
{/snippet}

<style>
  /* `--ui`: a message or menu in here is as large as this already. */
  dialog { --ui: 1; zoom: var(--tz); margin: auto; width: min(560px, calc((100vw - 32px) / var(--tz))); max-height: calc((100dvh - 32px) / var(--tz)); overflow: auto; padding: 28px 32px; border: 0; border-radius: 10px; background: var(--bg); color: var(--ink); box-shadow: 0 24px 80px #0006; }
  dialog:focus-visible { outline: 0; }
  .sq { float: right; position: sticky; z-index: 1; top: -12px; margin: -12px -16px 0 8px; background: var(--bg); }
  dialog::backdrop { background: #0a142870; }
  .message { zoom: var(--ui, var(--tz)); position: fixed; inset: auto auto 20px 50%; translate: -50%; display: flex; align-items: center; gap: 12px; min-height: 46px; max-width: calc((100vw - 24px) / var(--tz)); padding: 6px 8px 6px 18px; border: 0; border-radius: 7px; background: var(--ink); color: var(--bg); font-weight: 500; }
  .message button { padding: 6px 10px; font-weight: 700; }
  .message button:focus-visible { outline-color: var(--bg); }
  /* Over the field for writing, and to the left of it if it needs more room. When something is chosen that field is away, and what can be done is to the right. */
  @media (min-width: 761px) {
    .message[popover] { min-height: 52px; inset: 4px anchor(--jot right, 12px) auto calc(anchor(--bar left, 0px) + 12px); justify-self: end; translate: none; }
    .message.up { justify-self: start; }
    /* Just below the bar while the field is in use. */
    :global(body:has(.jot input:is(:focus, :not(:placeholder-shown)))) .message[popover] { top: calc(anchor(--bar bottom, 60px) + 8px); }
  }
  /* Above the pages along the bottom, and above what is chosen. */
  @media (max-width: 760px) {
    .message { bottom: calc(70px + env(safe-area-inset-bottom)); width: max-content; }
    .up { bottom: calc(122px + env(safe-area-inset-bottom)); }
  }
</style>
