<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { focus, opened } from "../page/open.svelte.ts";
  import { leaves } from "../page/tree.ts";
  import Slot from "../Slot.svelte";
  import { app, openPage } from "../state.svelte.ts";
  import Folder from "./Folder.svelte";
  import Notice from "./Notice.svelte";
  import Phone from "./Phone.svelte";
  import { shell, toPage } from "./shell.svelte.ts";

  const page = $derived(openPage());
  $effect.pre(() => {
    shell.here = true;
    return () => void (shell.here = false);
  });
  let stage = $state<HTMLElement>();
  /** The sheet that had the keyboard last, on each page. */
  const left = new Map<string, string>();
  // What had the keyboard fades away with the page it was on. Back on a page it goes to the sheet one left.
  let was = app.page;
  $effect(() => {
    if (was !== app.page) void back(app.page);
    was = app.page;
  });
  async function back(to: string) {
    await toPage();
    const sheet = left.get(to);
    if (document.activeElement === stage && leaves(page.root).some((l) => l.id === sheet)) void focus(sheet!);
  }
  function onfocusin(e: FocusEvent) {
    const sheet = (e.target as Element).closest<HTMLElement>("[data-leaf]")?.dataset.leaf;
    if (sheet) left.set(app.page, sheet);
  }

  /** To the first sheet, or to the page itself when it has none. */
  function skip() {
    const first = leaves(page.root)[0];
    if (first) void focus(first.id);
    else stage?.focus();
  }
  /** Escape ends the search or closes the panel, wherever the hand is. After that it is the page's own. */
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || (e.target as Element).closest("main :is(input, textarea, [contenteditable])")) return;
    // A note that was opened from the search closes before the search does.
    if (opened().beside && !(e.target as Element).closest("aside")) return;
    if (shell.finding) shell.leave();
    else if (shell.yours) shell.yours = false;
    else if (shell.over) shell.over = false;
    else return;
    e.preventDefault();
    void toPage();
  }
</script>

{#if !notes.folder || app.halted}
  <main class="first"><Folder whole /></main>
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="shell" {onkeydown}>
    <button class="skip btn" data-over onclick={skip}>Skip to page</button>
    <Slot kind="piece" id="column" />
    <main>
      <Slot kind="piece" id="bar" />
      <Notice />
      <div class="place" tabindex="-1" bind:this={stage} {onfocusin}>
        {#if !notes.all.length && notes.status.phase === "ready" && !page.id.includes(":")}<Folder whole />
        {:else}<Slot kind="layout" id={[shell.phone ? "tidy" : page.layout, "tidy"]} props={{ page }} />{/if}
      </div>
      {#if shell.phone}<Phone />{/if}
    </main>
    {#if shell.yours}<Slot kind="piece" id="yours" />{/if}
  </div>
{/if}

<style>
  .shell { position: relative; display: grid; grid-template: minmax(0, 1fr) / auto minmax(0, 1fr) auto; min-height: 0; }
  main { grid-column: 2; display: grid; grid-template: auto auto minmax(0, 1fr) auto / minmax(0, 1fr); min-width: 0; min-height: 0; background: var(--bg); }
  .place { grid-row: 3; min-width: 0; min-height: 0; }
  .place:focus-visible { outline: 0; }
  .first { grid-column: auto; grid-template: none; overflow: auto; background: var(--col); }
  .skip { position: absolute; z-index: 40; left: 12px; top: 10px; }
  .skip:not(:focus-visible) { opacity: 0; pointer-events: none; }
</style>
