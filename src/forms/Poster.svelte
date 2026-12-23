<script lang="ts">
  import { run } from "../registry.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { grow, now } from "./fit.ts";
  import Form from "./Form.svelte";
  import { reach, soft } from "./words.ts";
  /** One line that fills a small sheet. */
  let { sheet, w, h, text, press = false, panel = false, lang }: { sheet: Sheet; w: number; h: number; text: string; press?: boolean; panel?: boolean; lang?: string } = $props();
</script>

<Form {panel}>
  <div class="room">
    <button class={[reach(text), { press }]} {lang} onclick={() => run("fill", sheet.id)} {@attach grow(now(w, h, text), 130)}><span dir="auto">{soft(text, 7)}</span></button>
  </div>
</Form>

<style>
  .room { height: 100%; padding: 0 var(--p) calc(var(--p) * .6); }
  button { display: flex; align-items: flex-start; width: 100%; height: 100%; overflow: hidden; }
  span { display: -webkit-box; width: 100%; -webkit-box-orient: vertical; overflow: hidden; padding-bottom: .1em; font-weight: 720; line-height: 1; letter-spacing: -.04em; text-wrap: balance; }
  .press span { font-family: Head, "Arial Narrow", sans-serif; font-weight: 900; line-height: .92; letter-spacing: -.005em; }
  .high span { padding-top: .16em; }
  .tall span { line-height: 1.3; }
  @container (max-width: 180px) or (max-height: 90px) { .room { padding: 0 12px 4px var(--p); } }
</style>
