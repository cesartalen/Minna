<script lang="ts">
  import type { Snippet } from "svelte";
  /**
   * What every form stands in. Sizes in `cqi` and `cqh` are shares of it.
   * Until `ready` nothing is drawn, so that nothing jumps when a text arrives, but never for longer than one can notice.
   */
  let { panel = false, ready = true, children }: { panel?: boolean; ready?: boolean; children: Snippet } = $props();
  let late = $state(false);
  $effect(() => {
    if (ready) return;
    const timer = setTimeout(() => (late = true), 300);
    return () => clearTimeout(timer);
  });
</script>

<div class={["form", { panel, wait: !ready && !late }]} data-panel={panel || undefined}>{@render children()}</div>

<style>
  /* The margin stays in line with the heading, which larger text does not move. */
  .form { --edge: calc(var(--p) / var(--tz)); height: 100%; min-width: 0; container-type: size; zoom: var(--tz); font-family: var(--face); font-stretch: var(--wide); }
  .form > :global(*) { --p: var(--edge); }
  .wait > :global(*) { visibility: hidden; }
</style>
