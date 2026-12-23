<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Sheet } from "../types.ts";
  import { now, rove, trim } from "./fit.ts";
  import Form from "./Form.svelte";
  import Poster from "./Poster.svelte";
  /** Only what fits, whole: see `trim` for how the contents are marked. If nothing does, `poster` is shown instead. */
  interface Props {
    sheet: Sheet; w: number; h: number; poster: string; press?: boolean;
    /** What the contents are made of. */
    of: unknown[]; ready?: boolean; scales?: number[]; air?: number;
    /** Rows reach a little into the margin. */
    wide?: boolean;
    /** Something in `below` fills the room that is left. */
    filled?: boolean;
    above?: Snippet; children: Snippet; below?: Snippet;
  }
  let { sheet, w, h, poster, press, of, ready = true, scales, air, wide = false, filled = false, above, children, below }: Props = $props();
  const deps = $derived(now(w, h, ready, ...of));
  let tight = $state.raw<unknown[]>();
</script>

{#if tight === deps}
  <Poster {sheet} {w} {h} text={poster} {press} />
{:else}
  <Form {ready}>
    <div class="brief" {@attach rove}>
      {@render above?.()}
      <div class={["trim", { wide, filled }]} {@attach trim(deps, () => (tight = deps), scales, air)}>{@render children()}</div>
      {@render below?.()}
    </div>
  </Form>
{/if}

<style>
  .brief { height: 100%; padding: 0 var(--p) calc(var(--p) * .7); display: flex; flex-direction: column; }
  .trim { flex: 1; min-height: 0; overflow: hidden; zoom: var(--g, 1); }
  .wide { margin: -4px -12px 0; }
  .filled { flex: 0 1 auto; }
</style>
