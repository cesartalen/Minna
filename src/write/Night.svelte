<script lang="ts" module>
  /** Why something could not be undone, by change. `part`: only one paragraph or step was asked for. */
  let refused = $state.raw<Record<string, Undone["refused"][number] & { part?: boolean }>>({});
</script>

<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { core, type Change, type Undone, type Why } from "../core.ts";
  import { changes, notes } from "../notes.svelte.ts";
  import { files } from "../files/files.svelte.ts";
  import { plugins } from "../plugins.svelte.ts";
  import { isPicture, seen } from "../ui.ts";
  import Icon from "../Icon.svelte";
  import { run } from "../registry.svelte.ts";
  import { go, say, trouble } from "../state.svelte.ts";
  import { group } from "../forms/words.ts";
  import { differing, latest, said, when } from "./said.ts";
  import Words from "./Words.svelte";

  /** What was done to the notes outside Minna, by an agent or by hand, and the way back from each of it. */
  type Refused = Undone["refused"][number];
  /** One thing to look at. `with`: notes that were taken away because their words moved into this one. */
  interface Item { change: Change; with: Change[] }
  interface Run { id: number; at: number; items: Item[]; agent: boolean; plugin?: string }

  let count = $state(1);
  const runs = $derived.by(() => {
    const all = changes.all;
    const recent = new Set(latest(all).map((c) => c.run));
    const list = group(all, (c) => `${c.run}`).map(([, list]): Run => {
      // Words that moved are told once, where they are now.
      const into = new Map<string, Change>();
      for (const c of list) for (const p of c.pieces) if (p.from && !into.has(p.from)) into.set(p.from, c);
      const folded = new Map(group(list, (c) => { const by = c.kind === "removed" && into.get(c.note); return by && by !== c ? by.id : ""; }));
      const told = folded.get("") ?? [];
      return {
        id: list[0]!.run,
        at: list[0]!.at,
        plugin: list[0]!.plugin,
        agent: told.some((c) => c.why) && told.every((c) => c.why || c.picture),
        items: told.map((change) => ({ change, with: folded.get(change.id) ?? [] })),
      };
    });
    const some = Math.max(1, list.filter((r) => recent.has(r.id)).length);
    return { shown: list.slice(0, some + count - 1), more: list.length - some - count + 1 };
  });

  /** How many of a run are drawn, since thousands at once would stop the window. More are when one comes near the last. */
  const SOME = 100;
  let drawn = $state.raw<Record<number, number>>({});
  const more = (run: number, to: number) => (place: HTMLElement) => {
    const eye = new IntersectionObserver((all) => all.at(-1)!.isIntersecting && (drawn = { ...drawn, [run]: to }), { root: place.closest(".scroll"), rootMargin: "700px 0px" });
    eye.observe(place);
    return () => eye.disconnect();
  };

  /** What the person wrote and then undid. Redo may have forgotten it long ago. */
  let own = $state.raw<Change[]>([]);
  $effect(() => {
    void changes.all; // fetched anew after every change
    void core.changes(0, "app").then(({ list }) => (own = list.filter((c) => c.undone && /new|edited/.test(c.kind))), trouble);
  });
  async function bring(c: Change) {
    if (await flip([{ change: c, with: [] }], true)) say(`“${c.title}” is as you wrote it again.`, { title: "Open", run: () => run("open", c.note) });
  }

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

  /** Hundreds take a while, and one may be somewhere else when they are done. */
  let away = false;
  onDestroy(() => ((away = true), (refused = {})));
  let busy = $state(false);
  const undone = ({ change }: Item) => !!change.undone;
  const stuck = ({ change: c }: Item) => !c.undone && !!c.picture && c.picture !== "yes";
  function flip(items: Item[], back: boolean) {
    const all = items.flatMap((i) => [i.change, ...i.with]);
    return take(back ? all.flatMap((c) => (c.undone ? [[c.undone, c] as const] : [])).reverse() : all.map((c) => [c.id, c]));
  }
  /** Undoes these, and says at each change what could not be. */
  async function take(all: (readonly [id: string, of: Change])[], part = false) {
    if (busy) return false;
    busy = true;
    pressed = document.activeElement;
    near = [pressed?.closest("section"), pressed?.closest("section, header")?.nextElementSibling, pressed?.closest("section")?.previousElementSibling, night];
    try {
      const { refused: no } = await changes.undo(all.map(([id]) => id));
      const of = new Map(all.map(([id, c]) => [id, c.id]));
      refused = { ...Object.fromEntries(Object.entries(refused).filter(([id]) => !all.some(([, c]) => c.id === id))), ...Object.fromEntries(no.map((r) => [of.get(r.change)!, { ...r, part }])) };
      if (no.length && away) say(no.length > 1 ? `${no.length} changes could not be undone.` : `“${all.find(([id]) => id === no[0]!.change)![1].title}” could not be undone.`, { title: "See why", run: () => go("form:night") });
      return !no.length;
    } catch (e) {
      trouble(e);
    } finally {
      busy = false;
    }
  }
  /** When a run came back after a while, the last time before that, and what undoes only what came after it. */
  function late(items: Item[]) {
    const all = items.flatMap((i) => [i.change, ...i.with]);
    const times = all.flatMap((c) => [...(c.steps ?? []).map((s) => s.at), c.back?.at ?? c.at]).sort((a, b) => b - a);
    const at = times.find((t, i) => i && times[i - 1]! - t >= 120_000);
    if (!at) return;
    // What was before that must not go too.
    const back = (c: Change) => c.steps?.findLast((s) => s.at <= at)?.id ?? ((c.began ?? c.at) > at ? c.id : null);
    const some = all.filter((c) => (c.back?.at ?? c.at) > at);
    const ids = some.map((c) => [back(c), c] as const).filter((x): x is readonly [string, Change] => !!x[0]);
    return { at, ids, stay: some.filter((c) => !back(c)) };
  }
  const goTo = async (r: Run, id: string) => {
    drawn = { ...drawn, [r.id]: Math.max(drawn[r.id] ?? SOME, r.items.findIndex((i) => i.change.id === id) + 1) };
    await tick();
    const row = night.querySelector<HTMLElement>(`[data-change="${id}"] h2 button`);
    row?.focus();
    row?.scrollIntoView({ block: "center" });
  };
  /** The button that was pressed may go with what it did. Then the keyboard goes on beside it. */
  let night: HTMLElement;
  let pressed: Element | null = null;
  let near: (Element | null | undefined)[] = [];
  $effect(() => {
    void [runs, own];
    if (!pressed || pressed.isConnected) return;
    pressed = null;
    if (document.activeElement !== document.body) return;
    const by = near.find((el) => el?.isConnected);
    (by?.querySelector<HTMLElement>(".head .btn[aria-label]") ?? by?.querySelector("button") ?? night).focus();
  });
  const no = (item: Item) => [item.change, ...item.with].map((c) => refused[c.id]).find(Boolean);
  async function keepEarlier(c: Change, text: string) {
    try {
      const saved = await notes.create(text);
      if (!saved.ok) return;
      const { [c.id]: _, ...others } = refused;
      refused = others;
      say("The earlier text is a note of its own, in your inbox.", { title: "Open", run: () => run("open", saved.id) });
    } catch (e) {
      trouble(e);
    }
  }

  const WHY: Record<Why, string> = {
    touched: "The same paragraph has been written in since, so nothing was done. Change the note yourself, or keep the earlier text.",
    words: "Some words would then be gone, or there twice, so nothing was done. Undo or redo what they belong with first.",
    gone: "It is gone already, so there was nothing left to undo.",
    taken: "Another note has its old name now, so nothing was done. Move that one to another part, and try again.",
    busy: "Another program is using the file. Try again in a moment.",
    lost: "There is no copy of the picture.",
    readonly: "The file may not be changed, so nothing was done. It is read-only, or Windows does not let Minna write there.",
    full: "The disk is full. Make room, and then look here again: it may have been done all the same.",
    outside: "Its place leads out of your folder now, so nothing was done.",
    copy: "Minna could not keep a copy of the picture that is there now, so nothing was done. The disk may be full.",
    failed: "Something went wrong. Look here again in a moment: it may have been done all the same.",
  };
  const WHY_PICTURE: Partial<typeof WHY> = {
    touched: "The picture has been changed since, so nothing was done.",
    taken: "Something else has its name now, so nothing was done.",
  };
  const NOT = {
    big: "This cannot be undone: Minna keeps no copies of pictures over 10 MB.",
    none: "This cannot be undone: Minna had no copy of the picture. It keeps at most 500 MB of them, and none that are only in the cloud.",
  };
  /** `touched`, when one side is no note at all: there are no two texts to look at, and nothing to change. */
  const alone = (r: Refused) => r.why !== "touched" || (r.before !== null && r.now !== null) ? undefined : r.now === null ? "The note has been taken away since, so nothing was done." : "It has been written in since, so nothing was done.";
  /** Other files are cared for as pictures are. */
  const of = (c: Change, words: string) => (c.picture && !isPicture(c.note) ? words.replaceAll("picture", "file") : words);
  const place = (id: string, folder = id.slice(0, Math.max(0, id.lastIndexOf("/")))) =>
    `in ${folder === "inbox" ? "your inbox" : (notes.parts.find((p) => p.folders.includes(folder))?.title ?? (folder || "your folder"))}`;
  const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
  /** Where it was before it was moved, or what it was called. */
  const was = (c: Change, now = "") => {
    const [from, to, there] = [name(c.from ?? ""), name(c.note), place(c.from ?? "")];
    const near = there === place(c.note);
    const is = now && `, and is ${now} now`;
    // The heading may still say the old name.
    if (from !== to && from === c.title) return `Its file was called “${from}”, and is “${to}” now.${near ? "" : ` It was ${there}${is}.`}`;
    return `It was ${[from !== to && `called “${from}”`, from !== to && near ? "" : there].filter(Boolean).join(", ")}${is}.`;
  };
  const now = (id: string) => place(id, notes.get(id)?.folder);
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
  const back = (c: Change) => c.picture ? { edited: "Undone. The picture is as it was.", moved: "Undone. The picture has its place and name again.", new: "Undone. The picture is away.", removed: "Undone. The picture is back." }[c.kind] : ({ edited: "Undone. That change is taken back.", moved: "Undone. It has its old name and place again.", new: "Undone. The note is away.", removed: "Undone. The note is back." })[c.kind];
</script>

{#snippet sides(before: string, after: string, titles: [string, string], agent: boolean, same = false)}
  {const [gone, fresh] = $derived(before && after && same ? differing(before, after) : [[], []])}
  <div class="sides">
    <div><h3>{titles[0]}</h3>{#if before}<Words text={before} only={gone} old />{:else}<p class="quiet">Nothing. This is new.</p>{/if}</div>
    <div class={{ agent }}><h3>{titles[1]}</h3>{#if after}<Words text={after} only={fresh} />{:else}<p class="quiet">Taken away.</p>{/if}</div>
  </div>
{/snippet}

{#snippet side(address: string | null | undefined, none: string, title: string)}
  {#if address}<img onload={seen} src={address} alt={title} />{:else}<p class="quiet">{none}</p>{/if}
{/snippet}

{#snippet not(problem: Refused, c: Change, done: string)}
  <div class="refused">
    <p><b>This could not be {done}.</b> {of(c, (c.picture ? WHY_PICTURE[problem.why] : alone(problem)) ?? WHY[problem.why])}</p>
    {#if problem.why === "touched" && problem.before !== null}
      {#if problem.now !== null}{@render sides(plain(problem.before), plain(problem.now), ["Before, what undo would bring back", "Now"], false, true)}{/if}
      <button class="link" onclick={() => keepEarlier(c, problem.before!)}>Keep the earlier text as a note of its own</button>
    {/if}
  </div>
{/snippet}

<div class="scroll">
  <div class="night" tabindex="-1" bind:this={night}>
    {#if !changes.all.length && !own.length}
      <h1>Nothing yet</h1>
      <p class="intro">What an agent or another program does to your notes is seen here, and can be undone.</p>
    {/if}
    {#each runs.shown as r (r.id)}
      {const open = $derived(r.items.filter((i) => !undone(i) && !stuck(i)))}
      {const after = $derived(late(open))}
      {const left = $derived(r.items.length > 1 ? r.items.filter(no) : [])}
      <header>
        <div>
          <h1>{(([first = "", ...rest]) => first.toUpperCase() + rest.join(""))([...when(r.at)])}</h1>
          <p class="intro">{r.plugin ? `What the plugin ${plugins.list.find((p) => p.id === r.plugin)?.name ?? r.plugin} did by itself` : r.agent ? "What the agent did" : "What was changed outside Minna"}: {sum(r.items)}. Undo never deletes your words.</p>
          {#if after?.ids.length}
            <button class="link part" aria-disabled={busy} onclick={() => take(after.ids, true)}>Undo only what came after {time(after.at)}</button>
            {#if after.stay.length}<p class="quiet">{after.stay.length > 1 ? `${after.stay.length} of them stay as they are` : `“${after.stay[0]!.title}” stays as it is`}, since there is no copy from in between.</p>{/if}
          {/if}
        </div>
        {#if open.length > 1}<button class="btn alt" aria-disabled={busy} onclick={() => flip(open, false)}>Undo all {open.length}</button>{/if}
      </header>
      {#if left.length}
        <p class="refused" role="alert"><b>Not everything could be done.</b> Look at {#each left.slice(0, 5) as { change: c }, i (c.id)}{i ? ", " : ""}<button class="link" onclick={() => goTo(r, c.id)}>{c.title}</button>{/each}{left.length > 5 ? ` and ${left.length - 5} more` : ""}.</p>
      {/if}
      {const some = $derived(drawn[r.id] ?? SOME)}
      {#each r.items.slice(0, some) as item (item.change.id)}
        {const c = $derived(item.change)}
        {const off = $derived(undone(item))}
        {const problem = $derived(no(item))}
        {const note = $derived(notes.get(c.note))}
        {const cannot = $derived(stuck(item) ? of(c, NOT[c.picture as keyof typeof NOT]) : "")}
        {const out = $derived(!!problem || (r.items.length < 2) !== flipped.includes(c.id))}
        <section class={{ off }} data-change={c.id}>
          <div class="head">
            <h2><button aria-expanded={out} onclick={() => (flipped = flipped.includes(c.id) ? flipped.filter((id) => id !== c.id) : [...flipped, c.id])}>
              <Icon of={out ? "down" : "right"} /><span>{c.title}</span><small>{!off && c.from && place(c.from) === place(c.note) ? "renamed" : KINDS[c.kind]} {time(c.back?.at ?? c.at)}</small>
            </button></h2>
            {#if out && !note && files.get(c.note)}<button class="btn alt" onclick={() => run("open", c.note)}>Open file</button>{/if}
            {#if note && out}<button class="btn alt" data-note={note.id} onclick={() => run("open", note.id)}>Open note</button>{/if}
            {#if !cannot}<button class="btn alt" aria-disabled={busy} aria-label="{off ? 'Redo' : 'Undo'} the change to {c.title}" onclick={() => flip([item], off)}>{off ? "Redo" : "Undo"}</button>{/if}
            <p class={["quiet", { line: !out && !off && !cannot }]} role="status">{off ? of(c, back(c)) + (c.terminal ? " It was done from a terminal, perhaps by an agent." : "") : [!out && c.back && `What came after ${time(c.back.at)} is undone.`, !out && c.kind === "moved" && was(c), c.why].filter(Boolean).join(" ")} {cannot}</p>
          </div>
          {const strays = $derived(c.strays?.length ? changes.all.filter((x) => c.strays!.includes(x.id)) : [])}
          {#if strays.length}
            <p class="quiet more" role="status">Words that came from {strays.slice(0, 3).map((x) => `“${x.title}”`).join(", ")}{strays.length > 3 ? ` and ${strays.length - 3} more` : ""} went with it, and are not there either now. <button class="link" aria-disabled={busy} onclick={() => take(strays.map((x) => [x.id, x]))}>{strays.length > 1 ? "Undo those changes too" : "Undo that change too"}</button></p>
          {/if}
          {const steps = $derived(c.steps?.filter((s) => s.id) ?? [])}
          {#if out && !off && (c.back || steps.length)}
            <p class="quiet more">
              {#if c.back}{const { at, by } = $derived(c.back)}What came after {time(at)} is undone. <button class="link" aria-disabled={busy} onclick={() => take([[by, c]], true)}>Redo it</button>{/if}
              {#if steps.length}Go back to how it was at {#each steps.slice(-5) as s, i (s.id)}{i ? ", " : ""}<button class="link" aria-disabled={busy} aria-label="Go back to how {c.title} was at {time(s.at)}" onclick={() => take([[s.id!, c]], true)}>{time(s.at)}</button>{/each}.{/if}
            </p>
          {/if}
          {#if problem}{@render not(problem, c, problem.part ? "done" : "undone")}{/if}
          {#if problem && !problem.part}<!-- that is all -->
          {:else if !out}<!-- one line -->
          {:else if c.picture}
            {const there = $derived(c.kind === "removed" ? off : c.kind !== "new" || !off)}
            <p class="quiet more">{c.kind === "moved" && !off ? was(c, place(c.note)) : `The ${of(c, "picture")} ${there ? "is" : "was"} ${place(c.from ?? c.note)}.`}</p>
            {#if isPicture(c.note)}{#await core.pictureSides(c.id) then [before, after]}
              <div class="sides">
                <div><h3>Before</h3>{@render side(before, c.kind === "new" ? "Nothing. This is new." : "Not kept.", c.title)}</div>
                <div><h3>After</h3>{@render side(after, c.kind === "removed" ? "Taken away." : "Not kept.", c.title)}</div>
              </div>
            {:catch}<p class="quiet more">The picture cannot be shown.</p>{/await}{/if}
          {:else if c.kind === "edited" || (c.kind === "moved" && c.pieces.length)}
            {#if c.from && !off}<p class="quiet more">{was(c, now(c.note))}</p>{/if}
            {#each c.pieces as p, i (i)}
              {const gone = $derived(!off && p.undone)}
              <div class={{ off: gone }}>
              {#if p.from}{@render sides(`Your words, ${place(p.from)}.`, said(p.after ?? ""), ["Before", `After, ${now(c.note)}`], false)}
              {:else}{@render sides(plain(p.before ?? ""), plain(p.after ?? ""), ["Before", c.why && p.after ? "After, in the agent’s words" : "After"], !!p.after, true)}{/if}
              {#if p.id && !off}<button class="link part" aria-disabled={busy} aria-label="{gone ? 'Redo' : 'Undo'} only paragraph {i + 1} of {c.title}" onclick={() => take([[p.undone ?? p.id!, c]], true)}>{gone ? "Undone. Redo this" : "Undo only this"}</button>{:else if gone}<p class="quiet part">Undone.</p>{/if}
              </div>
            {/each}
            {#if c.cut}<p class="quiet more">There is more. Open the note to see all of it.</p>{/if}
          {:else if c.kind === "removed"}
            {#await removed(c) then text}
              {@render sides(begins(text), "", ["Before", "After"], false)}
              {#if begins(text) !== text}<p class="quiet more">There is more. Undo brings all of it back.</p>{/if}
            {/await}
          {:else}
            {#if c.kind === "moved" && !off && name(c.from!) !== name(c.note)}<p class="quiet more">{was(c)}</p>{/if}
            {@render sides(c.kind === "moved" ? `Your words, ${place(c.from!)}.` : "", c.kind === "new" ? said(c.wrote) : note ? note.gist || said(note.start) || note.title : off ? c.title : "", ["Before", `After, ${now(c.note)}`], false)}
          {/if}
        </section>
      {/each}
      {#if some < r.items.length}{#key some}<div {@attach more(r.id, some + SOME)}></div>{/key}{/if}
    {/each}
    {#if own.length}
      <header>
        <div>
          <h1>What you undid</h1>
          <p class="intro">Words you took back with Undo are kept here.</p>
        </div>
      </header>
      {#each own.slice(0, 5 * count) as c (c.id)}
        <section>
          <div class="head">
            <h2>{c.title}</h2>
            <small>{when(c.at)}</small>
            <button class="btn alt" aria-disabled={busy} aria-label="Bring back what you wrote in {c.title}" onclick={() => bring(c)}>Bring it back</button>
          </div>
          {#if refused[c.id]}{@render not(refused[c.id]!, c, "brought back")}
          {:else}
            {#each c.pieces as p, i (i)}
              {const after = $derived(plain(p.after ?? ""))}
              <Words text={after} only={differing(plain(p.before ?? ""), after)[1]} />
            {:else}<Words text={said(c.wrote)} />{/each}
          {/if}
        </section>
      {/each}
    {/if}
    {#if runs.more > 0 || own.length > 5 * count}<button class="link earlier" onclick={() => count++}>Earlier changes</button>
    {:else if changes.more}<p class="quiet earlier">There are older changes that are not shown here.</p>{/if}
    {#if changes.unkept}
      {const { count, some } = $derived(changes.unkept)}
      <p class="quiet earlier">Minna keeps copies of your pictures{some.every(isPicture) ? "" : " and other files"}, so that changes to them can be undone, but has none of {some.map((p) => p.split("/").pop()).join(", ")}{count > some.length ? ` and ${count - some.length} more` : ""}. {some.every(isPicture) ? "Pictures" : "Files"} over 10 MB, or beyond 500 MB in all, are not kept, nor those that are only in the cloud.</p>
    {/if}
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
  h2 button { display: flex; align-items: baseline; gap: 4px; width: calc(100% + 20px); margin-left: -20px; padding: 5px 0; font: inherit; letter-spacing: inherit; text-align: left; overflow-wrap: anywhere; }
  h2 button :global(svg) { flex: none; align-self: center; color: var(--sub); }
  small { flex: none; padding-left: 8px; margin-left: auto; font-size: 14px; font-weight: 400; letter-spacing: 0; color: var(--sub); }
  .head p { flex-basis: 100%; font-size: 15px; }
  .head p:empty { display: none; }
  .head .line { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .part { margin-top: 8px; font-size: 14px; }
  .btn { height: 34px; padding: 0 14px; font-size: 14px; }
  .btn[aria-disabled="true"] { opacity: .5; }
  .night:focus { outline: none; }
  .sides { display: grid; grid-template-columns: 2fr 3fr; gap: 16px 28px; margin-top: 12px; font-size: 17px; line-height: 26px; }
  .sides img { display: block; max-width: 100%; max-height: 260px; border-radius: 4px; }
  h3 { font-size: 14px; font-weight: 600; margin-bottom: 4px; }
  .agent { position: relative; }
  .agent::before { content: ""; position: absolute; left: -19px; top: 0; bottom: 0; border-left: 5px double var(--blue); }
  .off h2, .off .sides > :last-child { color: var(--sub); }
  .off h2 span { text-decoration: line-through; }
  .off .agent::before { border-color: var(--line); }
  .off .sides > :last-child :global(p) { text-decoration: line-through; }
  .refused { margin-top: 12px; padding: 14px 16px 16px; background: var(--col); border-radius: 6px; }
  .refused .link { margin-top: 12px; }
  p.refused { margin-bottom: 20px; }
  p.refused .link { margin: 0; }
  .more { margin-top: 10px; }
  .earlier { margin-top: 28px; }
  @container (max-width: 600px) {
    .sides { grid-template-columns: 1fr; }
  }
</style>
