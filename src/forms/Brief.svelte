<script lang="ts">
  import type { Snippet } from "svelte";
  import { arrows } from "../arrows.ts";
  import { run } from "../registry.svelte.ts";
  import type { Sheet } from "../types.ts";
  import { now, trim } from "./fit.ts";
  import Form from "./Form.svelte";
  import Poster from "./Poster.svelte";
  /** Only what fits, whole: see `trim` for how the contents are marked. If nothing does, `poster` is shown instead. */
  interface Props {
    sheet: Sheet; w: number; h: number; poster: string; press?: boolean;
    /** What the contents are made of, each thing by itself: as long as all are the same, nothing is fitted anew. */
    of: unknown[]; ready?: boolean; scales?: number[];
    /** Rows reach a little into the margin, and the last one over the room above the way to all. */
    wide?: boolean;
    /** How many there are, for a way to all of them. */
    count?: number; what?: string;
    above?: Snippet; children: Snippet;
    /** Fills the room that is left. */
    below?: Snippet;
  }
  let { sheet, w, h, poster, press, of, ready = true, scales, wide = false, count, what = "", above, children, below }: Props = $props();
  let was: unknown[] = [];
  const deps = $derived.by(() => {
    const next = now(w, h, ready, ...of);
    return next.length === was.length && next.every((d, i) => d === was[i]) ? was : (was = next);
  });
  let tight = $state.raw<unknown[]>();
</script>

{#if tight === deps}
  <Poster {sheet} {w} {h} text={poster} {press} />
{:else}
  <Form {ready}>
    <div class="brief" {@attach arrows}>
      {@render above?.()}
      <div class={["trim", { wide, filled: below }]} {@attach trim(deps, () => (tight = deps), scales)}>{@render children()}</div>
      {#if count}<p class="all" data-count={count}><button class="link" onclick={() => run("fill", sheet.id)}>See {count > 1 ? `all ${count}${what}` : "it"}</button></p>{/if}
      {@render below?.()}
    </div>
  </Form>
{/if}

<style>
  .brief { height: 100%; padding: 0 var(--p) calc(var(--p) * .7); display: flex; flex-direction: column; }
  .trim { flex: 1; min-height: 0; overflow: hidden; zoom: var(--g, 1); }
  .trim :global(:focus-visible) { outline-offset: -2px; }
  .wide { margin: 0 -12px -8px; }
  .all { flex: none; padding-top: 8px; font-size: 14px; }
  .filled { flex: 0 1 auto; }
</style>
