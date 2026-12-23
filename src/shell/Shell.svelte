<script lang="ts">
  import Slot from "../Slot.svelte";
  import { openPage } from "../state.svelte.ts";
  const page = $derived(openPage());
</script>

<div class="shell">
  <Slot kind="piece" id="column" />
  <main>
    <Slot kind="piece" id="bar" />
    <Slot kind="layout" id={[page.layout, "tidy"]} props={{ page }} />
  </main>
</div>

<style>
  .shell { display: grid; grid-template-columns: auto minmax(0, 1fr); min-height: 0; }
  main { display: grid; grid-template-rows: auto minmax(0, 1fr); min-width: 0; min-height: 0; background: var(--bg); }
</style>
