<script lang="ts">
  import { core, type Change, type Undone } from "../core.ts";
  import { changes, notes } from "../notes.svelte.ts";
  import Icon from "../Icon.svelte";
  import { run } from "../registry.svelte.ts";
  import { say, trouble } from "../state.svelte.ts";
  import { differing, latest, said, when } from "./said.ts";
  import Words from "./Words.svelte";

  /** What was done to the notes outside Minna, by an agent or by hand, and the way back from each of it. */
  type Refused = Undone["refused"][number];
  /** One thing to look at. `with`: notes that were taken away because their words moved into this one. */
  interface Item { change: Change; with: Change[] }
  interface Run { id: number; at: number; items: Item[]; agent: boolean }

  let count = $state(1);
  const runs = $derived.by(() => {
    const all = changes.all;
    const recent = new Set(latest(all).map((c) => c.run));
    const list = [...new Set(all.map((c) => c.run))].map((id): Run => {
      const list = all.filter((c) => c.run === id);
      // Words that moved are told once, where they are now.
      const into = new Map<string, Change>();
      for (const c of list) for (const p of c.pieces) if (p.from && !into.has(p.from)) into.set(p.from, c);
      const folded = (c: Change) => c.kind === "removed" && into.get(c.note) !== c && into.has(c.note);
      return {
        id,
        at: list[0]!.at,
        agent: list.every((c) => c.why),
        items: list.filter((c) => !folded(c)).map((change) => ({ change, with: list.filter((c) => folded(c) && into.get(c.note) === change) })),
      };
    });
    const some = Math.max(1, list.filter((r) => recent.has(r.id)).length);
    return { shown: list.slice(0, some + count - 1), more: list.length - some - count + 1 };
  });

  const KINDS = { removed: "removed", moved: "moved", new: "new", edited: "changed" } as const;
  const sum = (items: Item[]) =>
    Object.entries(KINDS)
      .map(([kind, word]) => [items.filter((i) => i.change.kind === kind).length, word] as const)
      .filter(([n]) => n)
      .map((x) => x.join(" "))
      .join(", ");
  const time = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  /** What is folded out, or in where it would have been out. */
  let flipped = $state.raw<string[]>([]);

  let refused = $state.raw<Record<string, Refused>>({});
  let busy = $state(false);
  const undone = ({ change }: Item) => !!change.undone;
  async function flip(items: Item[], back: boolean) {
    busy = true;
    const all = items.flatMap((i) => [i.change, ...i.with]);
    try {
      const { refused: no } = await changes.undo(back ? all.flatMap((c) => c.undone ?? []).reverse() : all.map((c) => c.id));
      const byUndo = new Map(all.map((c) => [back ? c.undone : c.id, c.id]));
      refused = { ...Object.fromEntries(Object.entries(refused).filter(([id]) => !all.some((c) => c.id === id))), ...Object.fromEntries(no.map((r) => [byUndo.get(r.change)!, r])) };
    } catch (e) {
      trouble(e);
    }
    busy = false;
  }
  const no = (item: Item) => [item.change, ...item.with].map((c) => refused[c.id]).find(Boolean);
  async function keepEarlier(item: Item, text: string) {
    try {
      const saved = await notes.create(text);
      if (!saved.ok) return;
      const { [item.change.id]: _, ...others } = refused;
      refused = others;
      say("The earlier text is a note of its own, in your inbox.", { title: "Open", run: () => run("open", saved.id) });
    } catch (e) {
      trouble(e);
    }
  }

  const WHY = {
    touched: "The same paragraph has been written in since, and undoing would take those words away, so nothing was done. You can open the note and change it yourself, or keep the earlier text.",
    taken: "Another note has its old name now, so nothing was done. Move that one to another part, and try again.",
    busy: "Another program is using the file. Try again in a moment.",
  };
  const place = (id: string) => (id.startsWith("inbox/") ? "in your inbox" : `in ${notes.parts.find((p) => p.folders.includes(id.slice(0, id.lastIndexOf("/"))))?.title ?? (id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "your folder")}`);
  const now = (id: string) => {
    const note = notes.get(id);
    return note ? `in ${note.folder === "inbox" ? "your inbox" : (notes.partOf(note)?.title ?? "your folder")}` : place(id);
  };
  const plain = (text: string) => text.replace(/^---\n[^]*?\n---\n/, "").trim().split(/\n{2,}/).map(said).join("\n");

  /** The text of a note that is removed, which only its history has. */
  async function removed(c: Change) {
    const history = await core.history(c.note);
    const last = history.filter((v) => !v.gone && v.size).sort((a, b) => b.at - a.at)[0];
    return last ? plain(await core.versionText(last.version)) : "";
  }
  /** As much of a text as tells which one it was. */
  function begins(text: string) {
    if (text.length < 300) return text;
    const end = text.lastIndexOf(" ", 280);
    return `${text.slice(0, end > 0 ? end : 280)} …`;
  }
  const back = (c: Change) => ({ edited: "Undone. That change is taken back.", moved: `Undone. It is ${place(c.from ?? c.note)} again.`, new: "Undone. The note is away.", removed: "Undone. The note is back." })[c.kind];
</script>

{#snippet sides(before: string, after: string, titles: [string, string], agent: boolean, same = false)}
  {const [gone, fresh] = $derived(before && after && same ? differing(before, after) : [[], []])}
  <div class="sides">
    <div><h3>{titles[0]}</h3>{#if before}<Words text={before} only={gone} old />{:else}<p class="quiet">Nothing. This is new.</p>{/if}</div>
    <div class={{ agent }}><h3>{titles[1]}</h3>{#if after}<Words text={after} only={fresh} />{:else}<p class="quiet">Taken away.</p>{/if}</div>
  </div>
{/snippet}

<div class="scroll">
  <div class="night">
    {#if !changes.all.length}
      <h1>Nothing yet</h1>
      <p class="intro">When an agent or another program changes your notes, this is where you see what was done, and undo what you do not like.</p>
    {/if}
    {#each runs.shown as r (r.id)}
      {const open = $derived(r.items.filter((i) => !undone(i)))}
      <header>
        <div>
          <h1>{(([first = "", ...rest]) => first.toUpperCase() + rest.join(""))([...when(r.at)])}</h1>
          <p class="intro">{r.agent ? "What the agent did" : "What was changed outside Minna"}: {sum(r.items)}. Undo never deletes your words.</p>
        </div>
        {#if open.length > 1}<button class="btn alt" disabled={busy} onclick={() => flip(open, false)}>Undo all {open.length}</button>{/if}
      </header>
      {#each r.items as item (item.change.id)}
        {const c = $derived(item.change)}
        {const off = $derived(undone(item))}
        {const problem = $derived(no(item))}
        {const note = $derived(notes.get(c.note))}
        {const out = $derived(!!problem || (r.items.length < 2) !== flipped.includes(c.id))}
        <section class={{ off }}>
          <div class="head">
            <h2><button aria-expanded={out} onclick={() => (flipped = flipped.includes(c.id) ? flipped.filter((id) => id !== c.id) : [...flipped, c.id])}>
              <Icon of={out ? "down" : "right"} /><span>{c.title}</span><small>{KINDS[c.kind]} {time(c.at)}</small>
            </button></h2>
            {#if note && out}<button class="btn alt" data-note={note.id} onclick={() => run("open", note.id)}>Open note</button>{/if}
            <button class="btn alt" disabled={busy} aria-label="{off ? 'Redo' : 'Undo'} the change to {c.title}" onclick={() => flip([item], off)}>{off ? "Redo" : "Undo"}</button>
            <p class="quiet" role="status">{off ? back(c) : out ? c.why : ""}</p>
          </div>
          {#if problem}
            <div class="refused">
              <p><b>This could not be undone.</b> {WHY[problem.why]}</p>
              {#if problem.why === "touched" && problem.before !== null && problem.now !== null}
                {@render sides(plain(problem.before), plain(problem.now), ["Before, what undo would bring back", "Now"], false, true)}
                <button class="link" onclick={() => keepEarlier(item, problem.before!)}>Keep the earlier text as a note of its own</button>
              {/if}
            </div>
          {:else if !out}<!-- one line -->
          {:else if c.kind === "edited" || (c.kind === "moved" && c.pieces.length)}
            {#each c.pieces as p, i (i)}
              {#if p.from}{@render sides(`Your words, ${place(p.from)}.`, said(p.after ?? ""), ["Before", `After, ${now(c.note)}`], false)}
              {:else}{@render sides(plain(p.before ?? ""), plain(p.after ?? ""), ["Before", c.why && p.after ? "After, in the agent’s words" : "After"], !!p.after, true)}{/if}
            {/each}
            {#if c.cut}<p class="quiet more">There is more. Open the note to see all of it.</p>{/if}
          {:else if c.kind === "removed"}
            {#await removed(c) then text}
              {@render sides(begins(text), "", ["Before", "After"], false)}
              {#if begins(text) !== text}<p class="quiet more">There is more. Undo brings all of it back.</p>{/if}
            {/await}
          {:else}
            {@render sides(c.kind === "moved" ? `Your words, ${place(c.from!)}.` : "", c.kind === "new" ? said(c.wrote) : note ? note.gist || said(note.start) || note.title : off ? c.title : "", ["Before", `After, ${now(c.note)}`], false)}
          {/if}
        </section>
      {/each}
    {/each}
    {#if runs.more > 0}<button class="link earlier" onclick={() => count++}>Earlier changes</button>{/if}
  </div>
</div>

<style>
  .scroll { zoom: var(--tz); height: 100%; overflow-y: auto; container-type: inline-size; }
  .night { max-width: calc(820px + 2 * var(--p)); margin: 0 auto; padding: 0 var(--p) 28px; }
  header { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 12px; padding-top: 28px; }
  h1 { font-size: 36px; line-height: 42px; font-weight: 680; letter-spacing: -.03em; font-stretch: var(--wide); }
  .night > h1 { padding-top: 28px; }
  .intro { color: var(--sub); font-size: 16px; line-height: 24px; margin-top: 6px; max-width: 60ch; }
  section { border-top: 1px solid var(--line); padding: 10px 0; }
  header + section { margin-top: 20px; }
  .head { display: flex; flex-wrap: wrap; align-items: center; gap: 0 8px; }
  h2 { flex: 1 1 200px; min-width: 0; font-size: 17px; line-height: 24px; font-weight: 650; letter-spacing: -.01em; }
  h2 button { display: flex; align-items: baseline; gap: 8px; width: calc(100% + 24px); margin-left: -24px; padding: 5px 0; font: inherit; letter-spacing: inherit; text-align: left; overflow-wrap: anywhere; }
  h2 button :global(svg) { flex: none; align-self: center; color: var(--sub); }
  small { flex: none; margin-left: auto; font-size: 14px; font-weight: 400; letter-spacing: 0; color: var(--sub); }
  .head p { flex-basis: 100%; font-size: 15px; }
  .head p:empty { display: none; }
  .btn { height: 34px; padding: 0 14px; font-size: 14px; }
  .btn:disabled { opacity: .5; }
  .sides { display: grid; grid-template-columns: 2fr 3fr; gap: 16px 28px; margin-top: 12px; font-size: 17px; line-height: 26px; }
  h3 { font-size: 14px; font-weight: 600; margin-bottom: 4px; }
  .agent { position: relative; }
  .agent::before { content: ""; position: absolute; left: -19px; top: 0; bottom: 0; border-left: 5px double var(--blue); }
  .off h2, .off .sides > :last-child { color: var(--sub); }
  .off h2 span { text-decoration: line-through; }
  .off .agent::before { border-color: var(--line); }
  .off .sides > :last-child :global(p) { text-decoration: line-through; }
  .refused { margin-top: 12px; padding: 14px 16px 16px; background: var(--col); border-radius: 6px; }
  .refused .link { margin-top: 12px; }
  .more { margin-top: 10px; }
  .earlier { margin-top: 28px; }
  @container (max-width: 600px) {
    .sides { grid-template-columns: 1fr; }
    .head h2 { flex-basis: 100%; }
    .head .btn { order: 1; }
  }
</style>
