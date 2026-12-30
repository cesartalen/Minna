<script lang="ts">
  import { untrack } from "svelte";
  import { failed, fell } from "./plugins.svelte.ts";
  import { get, later, ownerOf } from "./registry.svelte.ts";
  import type { Handle, View, ViewKind } from "./types.ts";
  import { asking } from "./write/hand.ts";

  /** Of several ids the first that exists is shown, so a sheet can fall back when its plugin is off. */
  let { kind, id, props = {}, by }: { kind: ViewKind; id: string | string[]; props?: object; /** The plugin that shows it, if one does. */ by?: string } = $props();
  const entry = $derived([id].flat().map((x) => get(kind, x) as View<object> | undefined).find(Boolean));

  // Mounts in the first run of the effect, not before it: a parent may measure itself and change the props in between.
  const put = (view: View<object>) => (el: HTMLElement) => {
    let handle: Handle<object> | void;
    let up = false;
    $effect(() => {
      const now = props;
      untrack(() => {
        try {
          asking(() => {
            if (up) return handle?.update?.(now);
            up = true;
            handle = view.mount(el, now);
          });
        } catch (e) {
          // Not at once: the registry must not change in the middle of an effect that reads it.
          queueMicrotask(() => fell(kind, view, e, by));
        }
      });
    });
    return () =>
      later(() => {
        try {
          handle?.stop?.();
        } catch (e) {
          failed(undefined, e);
        }
      });
  };
</script>

{#key entry}
  {#if entry}<div class={["slot", { theirs: ownerOf(entry) !== "minna" }]} {@attach put(entry)}></div>{/if}
{/key}

<style>
  .slot { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); min-width: 0; min-height: 0; height: 100%; }
</style>
