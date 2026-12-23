<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { zoom } from "../state.svelte.ts";
  import type { Note, Sheet } from "../types.ts";
  import { date, today } from "../ui.ts";
  import { chooseDays } from "./about.ts";
  import { into, marks } from "./words.ts";
  /** One year as a line: a mark for each day with something in it, landmarks in colour, and the months to go to. */
  interface Props { sheet: Sheet; w: number; days: Note[]; year: string; years: string[]; now?: string; onmonth(month: string): void; onyear(year: string): void }
  let { sheet, w, days, year, years, now, onmonth, onyear }: Props = $props();
  const some = $derived([...new Map(days.filter((n) => n.date.startsWith(year)).map((n) => [n.date, n])).values()]);
  const width = $derived(w / zoom() - 48);
  const landmarks = $derived(marks(notes.landmarks, year, today(), width));
  const named = $derived(width > 650);
  const months = $derived(Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`));
  const full = $derived(new Set(some.map((n) => n.date.slice(0, 7))));
  // Months too narrow for three letters have one.
  const short = $derived(width < 440);
</script>

<div class={["strip", { named: named && landmarks.length, short }]}>
  {#if years.length > 1}
    <div class="years">{#each years.slice(0, Math.max(2, Math.floor(width / 60))).reverse() as y (y)}<button aria-current={y === year || undefined} onclick={() => onyear(y)}>{y}</button>{/each}</div>
  {/if}
  <div class="axis">
    {#each months as m (m)}
      {const name = $derived(date(`${m}-01`, { month: "long" }))}
      <button class="month" aria-label={name} aria-current={m === now || undefined} disabled={!full.has(m)} onclick={() => onmonth(m)}>{name.slice(0, short ? 1 : 3)}</button>
    {/each}
    {#each landmarks as { note, left, width, label } (note.id)}
      <button class={["landmark", label]} aria-label={note.title} title={note.title} style:left="{left}%" style:width="{width}%" onclick={() => chooseDays(note.title, note.span!.from, note.span!.to ?? today(), sheet)}>
        {#if named && label}<span>{note.title}</span>{/if}
      </button>
    {/each}
    {#each some as n (n.id)}<i class={{ thin: some.length > width / 9 }} data-note={n.id} style:left="{into(n.date)}%"></i>{/each}
  </div>
</div>

<style>
  .strip { flex: none; padding: 14px 0 6px; }
  .named { padding-top: 30px; }
  .axis { position: relative; border-top: 3px solid var(--ink); display: grid; grid-template-columns: repeat(12, 1fr); }
  .month { border-radius: 0; padding: 12px 0 4px 5px; border-left: 1px solid var(--line); font-size: 15px; font-weight: 600; }
  .short .month { padding-left: 0; text-align: center; }
  .month:hover:not(:disabled) { color: var(--blue); }
  .month[aria-current] { color: var(--ink); font-weight: 800; box-shadow: inset 0 -4px var(--blue); }
  .month:disabled { color: var(--sub); font-weight: 400; }
  i { position: absolute; z-index: 1; top: -10px; width: 5px; height: 17px; margin-left: -2px; background: var(--ink); border: solid var(--bg); border-width: 0 1px; pointer-events: none; }
  .thin { width: 1px; margin-left: 0; border: 0; }
  i:global([data-lit]) { background: var(--blue); height: 25px; top: -14px; z-index: 2; }
  .landmark { position: absolute; z-index: 1; top: -7px; height: 11px; min-width: 3px; background: var(--blue); border-radius: 2px; }
  .landmark::before { content: ""; position: absolute; inset: -9px 0; }
  .landmark span { position: absolute; bottom: 14px; left: 0; white-space: nowrap; font-size: 14px; line-height: 18px; font-weight: 600; color: var(--blue); }
  .landmark:hover span { text-decoration: underline; text-underline-offset: 3px; }
  .end span { left: auto; right: 0; }
  .years { display: flex; justify-content: flex-end; gap: 14px; margin: -8px 0 12px; }
  .named .years { margin: -22px 0 26px; }
  .years button { font-size: 14px; font-weight: 550; color: var(--sub); }
  .years button:hover { color: var(--blue); }
  .years [aria-current] { color: var(--ink); font-weight: 750; }
</style>
