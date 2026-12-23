<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import Around from "../page/Around.svelte";
  import Slot from "../Slot.svelte";
  import type { Page } from "../types.ts";
  import Stage from "./Stage.svelte";

  let { page }: { page: Page } = $props();
  const narrow = new MediaQuery("max-width: 760px");
</script>

<!-- A phone has no room for a wall: there the sheets come one at a time, as on a tidy page. -->
{#if narrow.current}
  <Slot kind="layout" id="tidy" props={{ page }} />
{:else}
  <Around {page} fills>{#key page.id}<Stage {page} />{/key}</Around>
{/if}
