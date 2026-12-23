<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import Slot from "../Slot.svelte";
  import { changePage, app } from "../state.svelte.ts";
  import type { Leaf, Node, Page, Sheet } from "../types.ts";
  let { page }: { page: Page } = $props();
  let width = $state(0);
  let height = $state(0);
  const HEAD = 42;

  type Rect = { leaf: Leaf; x: number; y: number; w: number; h: number };
  function place(n: Node | null, x: number, y: number, w: number, h: number): Rect[] {
    if (!n) return [];
    if (n.t === "leaf") return [{ leaf: n, x, y, w, h }];
    let at = 0;
    return n.kids.flatMap((kid, i) => {
      const from = at;
      const share = n.size[i]!;
      at += share;
      return n.t === "row" ? place(kid, x + from * w, y, share * w, h) : place(kid, x, y + from * h, w, share * h);
    });
  }
  function without(n: Node | null, id: string): Node | null {
    if (!n || n.t === "leaf") return n?.id === id ? null : n;
    const left = n.kids.flatMap((kid, i) => {
      const k = without(kid, id);
      return k ? [{ k, size: n.size[i]! }] : [];
    });
    const sum = left.reduce((a, l) => a + l.size, 0);
    return left.length > 1 ? { ...n, kids: left.map((l) => l.k), size: left.map((l) => l.size / sum) } : (left[0]?.k ?? null);
  }
  const part = (sheet: Sheet) => notes.part(sheet.part ?? "");
  const name = (sheet: Sheet) => part(sheet)?.title ?? notes.get(sheet.note ?? "")?.title ?? "";

  /** Marks whatever carries data-note, also inside a plugin's own form. */
  function marks(el: HTMLElement) {
    const mark = () => {
      for (const e of el.querySelectorAll<HTMLElement>("[data-note]")) e.toggleAttribute("data-lit", !!app.pick?.notes.includes(e.dataset.note!));
    };
    $effect(mark);
    const observer = new MutationObserver(mark);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }
</script>

<div class="stage" bind:clientWidth={width} bind:clientHeight={height} {@attach marks}>
  {#each place(page.root, 0, 0, width, height) as r (r.leaf.id)}
    {const sheet = $derived(r.leaf.tabs[r.leaf.on]!)}
    <section style:transform="translate({r.x}px, {r.y}px)" style:width="{r.w}px" style:height="{r.h}px">
      <header>
        <h3>{name(sheet)}</h3>
        <button class="tool sq" aria-label="Close" onclick={() => changePage(`Closing ${name(sheet)}`, (p) => void (p.root = without(p.root, r.leaf.id)))}><Icon of="close" /></button>
      </header>
      <Slot kind="form" id={[sheet.form ?? "", part(sheet)?.form ?? "", "list"]} props={{ sheet, w: r.w, h: r.h - HEAD }} />
    </section>
  {/each}
</div>

<style>
  .stage { position: relative; overflow: hidden; background: var(--col); }
  section { position: absolute; display: grid; grid-template-rows: 42px minmax(0, 1fr); background: var(--bg); box-shadow: 0 0 0 1px var(--line); font-family: var(--face); font-stretch: var(--wide); }
  header { display: flex; align-items: center; justify-content: space-between; padding: 0 6px 0 var(--p); }
  h3 { font-size: 15px; font-weight: 680; }
</style>
