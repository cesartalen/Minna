<script lang="ts">
  import type { Snippet } from "svelte";
  import Slot from "../Slot.svelte";
  import type { Leaf } from "../types.ts";
  import { formOf, nameOf } from "./sheets.ts";
  import { shown, type Rect } from "./tree.ts";

  /**
   * One leaf of a page, drawn by any layout: its frame, heading, menus, tabs, colour, form, the marks on what belongs to
   * what is chosen, and their number in the heading. It lies at `at` in the nearest positioned box, in pixels, heading included.
   *   <Sheet {leaf} at={{ x, y, w, h, z }}>…</Sheet>   children lie on top, for handles to size it by
   * In the page it is `[data-leaf="<id>"]`, its heading `[data-drag="leaf:<id>"]`.
   * A form can put `data-panel` on its outermost element: then the whole sheet, with its heading, is a strong colour with white text.
   */
  let { leaf, at, beside = false, children }: { leaf: Leaf; at: Rect & { z?: number }; beside?: boolean; children?: Snippet } = $props();
  const sheet = $derived(shown(leaf));
</script>

<section data-leaf={leaf.id} aria-label={nameOf(sheet)} class={{ beside }} style:transform="translate({at.x}px, {at.y}px)" style:width="{at.w}px" style:height="{at.h}px" style:z-index={at.z}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <header data-drag="leaf:{leaf.id}" tabindex="0"><h2>{nameOf(sheet)}</h2></header>
  <Slot kind="form" id={formOf(sheet)?.id ?? "list"} props={{ sheet, w: at.w, h: at.h - 42 }} />
  {@render children?.()}
</section>

<style>
  section { position: absolute; left: 0; top: 0; display: grid; grid-template-rows: var(--head) minmax(0, 1fr); overflow: hidden; background: var(--bg); box-shadow: 0 0 0 1px var(--line); font-family: var(--face); font-stretch: var(--wide); }
  header { display: flex; align-items: center; padding: 0 6px 0 var(--p); cursor: grab; touch-action: none; }
  h2 { font: 680 15px Mona, sans-serif; }
</style>
