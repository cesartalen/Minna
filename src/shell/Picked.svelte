<script lang="ts">
  import Icon from "../Icon.svelte";
  import { notes } from "../notes.svelte.ts";
  import { calm } from "../page/open.svelte.ts";
  import { leaves } from "../page/tree.ts";
  import { app, choose, openPage, say } from "../state.svelte.ts";
  import type { Pick } from "../types.ts";
  import { date } from "../ui.ts";
  import { makePart, shell } from "./shell.svelte.ts";
  import { count, named, size } from "./wishes.ts";

  /** What is chosen, in words and as a small year, and what can be done with it. */
  let { pick }: { pick: Pick } = $props();
  const others = $derived(pick.notes.flatMap((id) => notes.get(id) ?? []).filter((n) => n.title !== pick.label));
  const KINDS: [kind: string, one: string, many?: string][] = [["note", "note"], ["day", "day"], ["news", "story", "stories"]];
  const kinds = $derived(
    KINDS.flatMap(([kind, one, many]) => {
      const n = others.filter((n) => n.kind === kind).length;
      return n ? count(n, one, many) : [];
    }).join(", ") || "Nothing else belongs to this yet",
  );
  const sum = $derived(pick.total! > pick.notes.length ? `${count(pick.total!, "note")}, the best ${pick.notes.length} marked` : kinds);
  const months = $derived(
    Array.from({ length: 12 }, (_, i) => {
      const some = others.filter((n) => Number(n.date.slice(5, 7)) === i + 1);
      return { name: date(`2026-${String(i + 1).padStart(2, "0")}-01`, { month: "long" }), notes: some.map((n) => n.id) };
    }),
  );
  const top = $derived(Math.max(1, ...months.map((m) => m.notes.length)));
  const word = $derived(pick.word ?? pick.label);
  const about = $derived(pick.notes.length > 1 && !named(word, notes.parts) ? notes.gather(word) : undefined);

  let at = -1;
  let last = "";
  /** The next thing on the page that belongs to it, in any sheet but its own. */
  function next() {
    if (last !== pick.label) at = -1;
    last = pick.label;
    const own = leaves(openPage().root).find((l) => l.tabs.some((s) => s.id === pick.from))?.id;
    const all = [...document.querySelectorAll<HTMLElement>("main [data-lit]")].filter((e) => e.offsetParent && (!own || !e.closest(`[data-leaf="${own}"]`)));
    const el = all[++at % (all.length || 1)];
    if (!el) return say("The rest of it is not on this page.");
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: calm.current ? "auto" : "smooth" });
    if (!calm.current) el.animate([{}, { boxShadow: "0 0 0 6px var(--pen)", offset: 0.3 }, {}], 700);
  }
</script>

<div class="picked" role="status" data-over>
  <b>{pick.label}</b><span class="sum">{sum}</span>
  <span class="year" role="group" aria-label="When">
    {#each months as m (m.name)}
      {const n = $derived(m.notes.length)}
      <button class={{ some: n }} disabled={!n} title="{m.name}{n ? `, ${n}` : ''}" aria-label="{m.name}, {n}" onclick={() => choose({ label: `${pick.label.split(", ")[0]}, ${m.name}`, notes: m.notes })}>
        <i style:height="{n ? 5 + (13 * n) / top : 2}px"></i>{m.name[0]}
      </button>
    {/each}
  </span>
  <span class="gap"></span>
  {#if others.length}
    <button class="tool next" onclick={next}>Next</button>
    <button class="tool only" aria-pressed={!!pick.only} title="Give the room to what belongs to it" onclick={() => (app.pick = { ...pick, only: !pick.only })}>Only these</button>
  {/if}
  {#if about && size(about)}<button class="tool keep" onclick={() => { void makePart(word); shell.leave(); }}>Keep as a part</button>{/if}
  <button class="tool sq" title="Let go (Escape)" aria-label="Let go" onclick={() => (app.pick = null)}><Icon of="close" /></button>
</div>

<style>
  .picked { flex: 1; min-width: 0; height: 40px; display: flex; align-items: center; gap: 2px; margin: 0 8px; padding: 0 4px 0 6px; border-radius: 7px; background: var(--soft); }
  b { min-width: 52px; padding: 3px 10px; font-weight: 700; border-radius: 4px; background: var(--blue); color: var(--bg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sum { min-width: 0; margin: 0 12px 0 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .gap { flex: 1; }
  .year { flex: none; display: flex; align-items: flex-end; }
  .year button { width: 15px; height: 36px; display: grid; align-content: end; justify-items: center; font-size: 13px; line-height: 15px; border-radius: 3px; color: var(--sub); }
  .year i { width: 9px; background: currentColor; }
  .year .some { color: var(--blue); font-weight: 750; }
  .year .some:hover { background: var(--hover); }
  .only[aria-pressed="true"], .only[aria-pressed="true"]:hover:not(:disabled) { background: var(--blue); color: var(--bg); }
  /* The months go first, then the count. */
  @container bar (max-width: 1140px) { .year { display: none; } }
  @container bar (max-width: 820px) { .sum { display: none; } }
  @container bar (max-width: 660px) { .next { display: none; } }
  @media (max-width: 760px) {
    .picked { position: fixed; z-index: 9; left: 8px; right: 8px; bottom: calc(66px + env(safe-area-inset-bottom)); height: 48px; margin: 0; padding: 4px 6px 4px 12px; background: var(--ink); color: var(--bg); }
    b { flex: 1; padding: 0; background: none; }
    .next { display: flex; }
    .only { display: none; }
  }
</style>
