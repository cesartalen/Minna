<script lang="ts">
  import type { Snippet } from "svelte";
  /** A piece of something long, drawn when it comes near. Until then it takes about the room it will need. */
  let { height, now = false, children }: { height: number; now?: boolean; children: Snippet } = $props();
  let seen = $state(false);
  $effect(() => void (now && (seen = true)));
  function near(place: HTMLElement) {
    const eye = new IntersectionObserver((all) => (seen ||= all.some((e) => e.isIntersecting)), { root: place.closest(".scroll"), rootMargin: "1000px 0px" });
    eye.observe(place);
    return () => eye.disconnect();
  }
</script>

{#if seen || now}{@render children()}{:else}<div style:height="{height}px" {@attach near}></div>{/if}
