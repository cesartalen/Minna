<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  /** A piece of something long, drawn while it is near. Otherwise it takes the room it had, or about what it will need. */
  let { height, now = false, children }: { height: number; now?: boolean; children: Snippet } = $props();
  const drew = getContext<() => void>("drew");
  let near = $state(false);
  let had = $state<number>();
  function watch(place: HTMLElement) {
    const eye = new IntersectionObserver(
      (all) => {
        const next = all.at(-1)!.isIntersecting;
        if (next === near || (!next && place.contains(document.activeElement))) return;
        if (!next) had = place.offsetHeight;
        near = next;
        if (next && !now) drew();
      },
      { root: place.closest(".scroll"), rootMargin: "700px 0px" },
    );
    eye.observe(place);
    return () => eye.disconnect();
  }
</script>

<div {@attach watch} style:height={near || now ? undefined : `${had ?? height}px`}>{#if near || now}{@render children()}{/if}</div>
