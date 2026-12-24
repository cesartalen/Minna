<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  /** A piece of something long, drawn while it is near. Otherwise it takes the room it had, or about what it will need. */
  let { height, of, now = false, children }: { height: number; /** The `data-place` of what is in it. */ of: string[]; now?: boolean; children: Snippet } = $props();
  const drew = getContext<() => void>("drew");
  const sought = getContext<() => string | undefined>("sought");
  /** Asked when one comes back, since the observer tells only after a frame, or many. */
  const pieces = getContext<Set<() => void>>("pieces");
  const early = $derived(now || of.includes(sought()!));
  let near = $state(false);
  let had = $state<number>();
  function watch(place: HTMLElement) {
    const root = place.closest(".scroll")!;
    const show = (next: boolean) => {
      if (next === near || (!next && place.contains(document.activeElement))) return;
      if (!next) had = place.offsetHeight;
      near = next;
      if (next && !early) drew();
    };
    const look = () => {
      const [r, sight] = [place.getBoundingClientRect(), root.getBoundingClientRect()];
      if (r.top < sight.bottom && r.bottom > sight.top) show(true);
    };
    const eye = new IntersectionObserver((all) => show(all.at(-1)!.isIntersecting), { root, rootMargin: "700px 0px" });
    eye.observe(place);
    pieces.add(look);
    return () => {
      eye.disconnect();
      pieces.delete(look);
    };
  }
</script>

<div {@attach watch} style:height={near || early ? undefined : `${had ?? height}px`}>{#if near || early}{@render children()}{/if}</div>
