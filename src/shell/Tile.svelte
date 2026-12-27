<script lang="ts">
  import { get } from "../registry.svelte.ts";
  import type { Look } from "../types.ts";
  import { isDark } from "./looks.ts";

  /** A name on the paper of a look, in its letters and with its strong colour. */
  let { look: v, title, on, onclick, more = "", tinted = false }: { look: Look; title: string; on: boolean; onclick(): void; more?: string; /** As in app.css. */ tinted?: boolean } = $props();
  const l = $derived(get("look", v.id));
  const dark = $derived(isDark(v));
  const paint = (name: string) => (dark ? l?.dark?.[name] : undefined) ?? l?.vars?.[name];
</script>

<button aria-pressed={on} {onclick} style:background={paint("--bg") ?? `oklch(${dark ? (tinted ? 0.25 : 0.213) : v.paint ? 0.94 : 1} ${v.ink ? 0 : dark ? (tinted ? 0.045 : 0.01) : v.paint ? 0.04 : 0} ${v.hue})`} style:color={paint("--ink") ?? (dark ? "#edf0f4" : "#0c1117")}>
  <i style:background={paint("--panel") ?? `oklch(${dark ? 0.44 : 0.41} ${v.ink ? 0 : dark ? 0.125 : 0.165} ${v.hue})`}></i><b class={v.face}>{title}</b>{#if more}<small>{more}</small>{/if}
</button>

<style>
  button { position: relative; width: 100%; height: 58px; padding: 0 34px 0 12px; display: flex; align-items: center; gap: 8px; overflow: hidden; box-shadow: inset 0 0 0 1px var(--line); }
  b { font-size: 20px; line-height: 28px; font-weight: 700; letter-spacing: -.035em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  small { margin-left: auto; font-size: 13px; white-space: nowrap; opacity: .75; }
  .book { font-family: "Text Serif", Georgia, serif; font-weight: 600; }
  .narrow { font-stretch: 78%; font-weight: 750; }
  i { position: absolute; inset: 0 0 0 auto; width: 22px; }
  button::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
  button:hover::after { box-shadow: inset 0 0 0 2px var(--sub); }
  [aria-pressed="true"]::after { box-shadow: inset 0 0 0 3px var(--blue) !important; }
</style>
