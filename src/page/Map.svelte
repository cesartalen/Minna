<script lang="ts">
  import type { Node } from "../types.ts";
  import { nameOf } from "./sheets.ts";
  import { boxes, shown, type Rect } from "./tree.ts";

  /**
   * A small true picture of an arrangement, in the colour of the text around it.
   *   <Map root={page.root} />                        22 by 16, for a page in the column. `--map-w` and `--map-h` change it.
   *   <Map root={result} fresh={[leaf.id]} />         what is new stands out
   *   <Map root={result} fresh={[leaf.id]} named />   as wide as its box, with the names of the sheets
   *   <Map root={page.root} places={wall} />          where the sheets lie on a wall, by leaf id, in any unit
   */
  let { root, fresh = [], named = false, places }: { root: Node | null; fresh?: string[]; named?: boolean; places?: Record<string, Rect> } = $props();

  const all = $derived.by(() => {
    const tidy = boxes(root);
    const laid = tidy.flatMap(([leaf]) => (places?.[leaf.id] ? [[leaf, places[leaf.id]!] as const] : []));
    if (!laid.length) return tidy;
    const x = Math.min(...laid.map(([, r]) => r.x));
    const y = Math.min(...laid.map(([, r]) => r.y));
    const w = Math.max(...laid.map(([, r]) => r.x + r.w)) - x;
    const h = Math.max(...laid.map(([, r]) => r.y + r.h)) - y;
    return laid.map(([leaf, r]) => [leaf, { x: (r.x - x) / w, y: (r.y - y) / h, w: r.w / w, h: r.h / h }] as const);
  });
</script>

<span class={["map", { named }]} aria-hidden="true">
  {#each all as [leaf, r] (leaf.id)}
    <i class={{ fresh: fresh.includes(leaf.id) }} style:left="{r.x * 100}%" style:top="{r.y * 100}%" style:width="{r.w * 100}%" style:height="{r.h * 100}%">{named ? nameOf(shown(leaf)) : ""}</i>
  {/each}
</span>

<style>
  .map { position: relative; flex: none; display: block; width: var(--map-w, 22px); height: var(--map-h, 16px); }
  i { position: absolute; background: currentColor; background-clip: padding-box; border: solid transparent; border-width: 0 1.5px 1.5px 0; border-radius: 2px; opacity: var(--map-dim, .42); }
  .fresh { opacity: 1; background-color: var(--map-fresh, currentColor); }
  .named { width: 100%; height: 132px; margin: 10px 0 12px; }
  .named i { padding: 5px 7px; overflow: hidden; border: 0; border-radius: 0; opacity: 1; background: var(--bg); color: var(--sub); box-shadow: inset 0 0 0 1px var(--line); font: 550 12px/16px Mona, sans-serif; }
  .named .fresh { background: var(--panel); color: #fff; }
</style>
