<script lang="ts">
  import Slot from "../Slot.svelte";
  import type { Sheet } from "../types.ts";

  /** A live picture of a sheet in one of its forms, `width` pixels wide. */
  let { form, sheet, width }: { form: string; sheet: Sheet; width: number } = $props();
  const [W, H] = [700, 560];
</script>

<div class="mini" inert aria-hidden="true" style:width="{width}px" style:height="{(width * H) / W}px">
  <div style:width="{W}px" style:height="{H}px" style:transform="scale({width / W})">
    <Slot kind="form" id={form} props={{ sheet: { ...sheet, id: "mini" }, w: W, h: H }} />
  </div>
</div>

<style>
  .mini { overflow: clip; border-radius: 4px; background: var(--bg); color: var(--ink); box-shadow: 0 0 0 1px var(--line); font-family: var(--face); font-stretch: var(--wide); pointer-events: none; }
  .mini:has(:global([data-panel])) { background: var(--panel); color: #fff; }
  .mini > div { padding-top: 18px; transform-origin: 0 0; overflow: clip; }
</style>
