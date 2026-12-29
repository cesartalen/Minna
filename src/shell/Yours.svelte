<script lang="ts">
  import { arrows } from "../arrows.ts";
  import Icon from "../Icon.svelte";
  import { list, run } from "../registry.svelte.ts";
  import { app, change, FIRST } from "../state.svelte.ts";
  import type { Entries, LookValues } from "../types.ts";
  import { whole } from "./looks.ts";
  import { shell, toPage } from "./shell.svelte.ts";
  import Tile from "./Tile.svelte";

  /** The panel for how everything looks. Each choice shows at once and can be undone. `onclose`: in another window than ours. */
  let { onclose = () => void (shell.yours = false) }: { onclose?(): void } = $props();
  const now = $derived(app.arrangement.look);
  const chosen = (l: Entries["look"]) => Object.entries(whole(l)).every(([k, v]) => now[k as keyof LookValues] === v);

  const set = <K extends keyof LookValues>(key: K, value: LookValues[K], what: string) => change(what, (draft) => void ((draft.look as LookValues)[key] = value));
  /** Shown while it is pulled, kept when it is let go. */
  function pull(e: Event) {
    const root = document.documentElement.style;
    root.setProperty("--h", (e.target as HTMLInputElement).value);
    root.setProperty("--c", "1");
  }
  let at = 0;
  let step: unknown;
  /** Arrow keys give one change each. A row of them is one step to undo. */
  function hue(e: Event) {
    const more = Date.now() - at < 1000 && app.steps.at(-1) === step;
    change(more ? "" : "The colour", (draft) => void Object.assign(draft.look, { hue: Number((e.target as HTMLInputElement).value), ink: false }));
    at = Date.now();
    step = app.steps.at(-1);
  }
</script>

{#snippet few<K extends keyof LookValues>(title: string, key: K, some: [LookValues[K], string][])}
  <h3 id="yours-{key}">{title}</h3>
  <div class="seg" role="radiogroup" aria-labelledby="yours-{key}" {@attach arrows}>
    {#each some as [value, name] (value)}<button role="radio" aria-checked={now[key] === value} onclick={() => set(key, value, title)}>{name}</button>{/each}
  </div>
{/snippet}
{#snippet check(title: string, on: boolean, flip: () => void)}
  <button class="check" role="switch" aria-checked={on} onclick={flip}>{title}<i></i></button>
{/snippet}

<aside aria-label="Make it yours" data-over {@attach () => () => void toPage()}>
  <header><h2>Make it yours</h2><button class="tool sq" aria-label="Close" onclick={onclose}><Icon of="close" /></button></header>
  <div class="looks" role="group" aria-label="Looks" {@attach arrows}>
    {#each list("look") as l (l.id)}<Tile look={whole(l)} title={l.title} tinted={(app.space ?? FIRST) !== FIRST} on={chosen(l)} onclick={() => run("look", l.id)} />{/each}
  </div>
  <h3>Colour</h3>
  <input type="range" min="0" max="359" value={now.hue} aria-label="Colour" oninput={pull} onchange={hue} />
  {@render check("Use colour", !now.ink, () => set("ink", !now.ink, "Colour on or off"))}
  {@render check("A colour for every part", now.paint, () => set("paint", !now.paint, "A colour for every part"))}
  {@render few("Light", "mode", [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]])}
  {@render few("Letters", "face", [["plain", "Plain"], ["book", "Book"], ["narrow", "Narrow"]])}
  {@render few("Letters in notes", "read", [["book", "Book"], ["plain", "Like the rest"]])}
  {@render few("Size of text", "size", [[0, "Small"], [1, "Normal"], [2, "Large"], [3, "Larger"]])}
  {@render few("Room around things", "dense", [[0, "Close"], [1, "Normal"], [2, "Airy"]])}
  {#if !shell.phone}<div class="last">{@render check("Show the left column", app.arrangement.column, () => run("column"))}</div>{/if}
</aside>

<style>
  aside { zoom: var(--tz); width: 296px; padding: 0 20px 24px; overflow: auto; background: var(--bg); border-left: 1px solid var(--line); }
  header { display: flex; align-items: center; justify-content: space-between; height: 60px; margin-right: -8px; }
  h2 { font-size: 19px; font-weight: 720; letter-spacing: -.03em; }
  h3 { margin: 20px 0 8px; font-size: 14px; font-weight: 600; }
  .looks { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .seg button { flex: 1; padding: 0 4px; white-space: nowrap; }
  input { width: 100%; height: 26px; padding: 0 3px; appearance: none; cursor: pointer; border-radius: 13px; background: linear-gradient(90deg in oklch longer hue, oklch(.55 .16 0), oklch(.55 .16 359.9)); }
  input::-webkit-slider-thumb { appearance: none; width: 20px; height: 20px; border: 3px solid #fff; border-radius: 50%; background: var(--panel); box-shadow: 0 1px 4px #0006; }
  .check { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 0; font-weight: 500; }
  .check i { position: relative; width: 34px; height: 20px; margin-left: auto; border-radius: 10px; background: var(--sub); transition: background .15s; }
  .check i::after { content: ""; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--bg); transition: translate .15s; }
  .check[aria-checked="true"] i { background: var(--blue); }
  .check[aria-checked="true"] i::after { translate: 14px; }
  .last { margin-top: 14px; }
  /* From 1280 the page makes room. Below that there is none to give, so the panel lies over it. */
  @media (max-width: 1279px) { aside { position: fixed; z-index: 20; inset: calc(60px / var(--tz)) 0 0 auto; box-shadow: -22px 0 44px -30px #0a142850; } }
  @media (max-width: 760px) {
    aside { z-index: 25; inset: auto 0 0; width: auto; height: calc(62dvh / var(--tz)); border: 0; border-top: 1px solid var(--line); border-radius: 14px 14px 0 0; box-shadow: 0 -20px 60px #0a142830; animation: up .22s var(--ease); }
    .seg button { height: 38px; }
    .check { padding: 11px 0; }
  }
  @keyframes up { from { translate: 0 80px; opacity: 0; } }
</style>
