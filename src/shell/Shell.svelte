<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import Slot from "../Slot.svelte";
  import { openPage } from "../state.svelte.ts";
  import Folder from "./Folder.svelte";
  import Notice from "./Notice.svelte";
  import Phone from "./Phone.svelte";
  import { shell } from "./shell.svelte.ts";

  const page = $derived(openPage());
  let stage = $state<HTMLElement>();

  function measure(el: HTMLElement) {
    const observer = new ResizeObserver(() => (shell.size = [el.clientWidth, el.clientHeight]));
    observer.observe(el);
    return () => observer.disconnect();
  }
  /** Escape ends the search or closes the panel, wherever the hand is. After that it is the page's own. */
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || (e.target as Element).closest("main :is(input, textarea, [contenteditable])")) return;
    if (shell.finding) shell.leave();
    else if (shell.yours) shell.yours = false;
    else if (shell.over) shell.over = false;
    else return;
    e.preventDefault();
    if (document.activeElement === document.body) stage?.focus();
  }
</script>

{#if !notes.folder}
  <main class="first"><Folder /></main>
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="shell" {onkeydown}>
    <button class="skip btn" onclick={() => stage?.focus()}>Skip to page</button>
    <Slot kind="piece" id="column" />
    <main>
      <Slot kind="piece" id="bar" />
      <Notice />
      <div class="stage" tabindex="-1" bind:this={stage} {@attach measure}>
        <Slot kind="layout" id={[shell.phone ? "tidy" : page.layout, "tidy"]} props={{ page }} />
      </div>
      {#if shell.phone}<Phone />{/if}
    </main>
    {#if shell.yours}<Slot kind="piece" id="yours" />{/if}
  </div>
{/if}

<style>
  .shell { position: relative; display: grid; grid-template: minmax(0, 1fr) / auto minmax(0, 1fr) auto; min-height: 0; }
  main { grid-column: 2; display: grid; grid-template-rows: auto auto minmax(0, 1fr) auto; min-width: 0; min-height: 0; background: var(--bg); }
  .stage { grid-row: 3; min-width: 0; min-height: 0; }
  .stage:focus-visible { outline: 0; }
  .first { grid-column: auto; grid-template-rows: none; overflow: auto; background: var(--col); }
  .skip { position: absolute; z-index: 40; left: 12px; top: 10px; }
  .skip:not(:focus-visible) { opacity: 0; pointer-events: none; }
</style>
