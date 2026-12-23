<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { allow, deny, plugins } from "../plugins.svelte.ts";
  import { get, rivals, run } from "../registry.svelte.ts";
  import { app, change, first, go, say, trouble } from "../state.svelte.ts";
  import type { Kind, PluginInfo } from "../types.ts";
  import Folder from "./Folder.svelte";
  import { count } from "./wishes.ts";

  /** The plugin a person has begun to turn on. It runs only after a second yes. */
  let asking = $state("");
  let busy = $state("");
  const who = (by: string) => (by === "minna" ? "Minna" : (plugins.list.find((p) => p.id === by)?.name ?? by));
  const choices = $derived(
    Object.entries(rivals()).map(([key, by]) => {
      const [kind, id] = [key.slice(0, key.indexOf(":")) as Kind, key.slice(key.indexOf(":") + 1)];
      return { key, by, title: get(kind, id)?.title ?? id, now: app.arrangement.use[key] && by.includes(app.arrangement.use[key]) ? app.arrangement.use[key] : by.at(-1) };
    }),
  );
  async function turn(p: PluginInfo, on: boolean) {
    busy = p.id;
    try {
      await (on ? allow(p.id, p.offer) : deny(p.id));
      asking = "";
    } catch (e) {
      trouble((e as { code?: string })?.code === "changed" ? { message: `${p.name} has changed since this window was opened. Look at it again before you say yes.` } : e);
    }
    busy = "";
  }
  function over() {
    change("Starting over", (draft) => void Object.assign(draft, first(notes.parts), { plugins: draft.plugins }));
    go("today");
    app.dialog = null;
    say("Everything lies as it did on the first day. Your notes are untouched.", { title: "Undo", run: () => run("undo") });
  }
</script>

<article>
  <h1>Settings</h1>
  <h2>Your notes</h2>
  <p>{count(notes.all.length, "note")} in this folder:</p>
  <Folder />

  <h2>Plugins</h2>
  <p>Plugins change what Minna shows and does. They lie in the folder .minna/plugins beside your notes.</p>
  {#if plugins.safe}<p class="box">Plugins from your folder are off this time. They are back the next time Minna starts.</p>{/if}
  <ul>
    {#each plugins.list as p (p.id)}
      {const on = $derived(p.state === "on" || (p.state === "changed" && !!p.url))}
      {const wrong = $derived(plugins.errors[p.id] ?? p.error)}
      <li>
        <div>
          <b>{p.name}</b>
          <span>{wrong ? `It has a problem: ${wrong}` : p.state === "changed" ? "Its files have changed. The version you said yes to is still the one that runs." : p.bundled ? "Comes with Minna" : on ? "On" : ""}</span>
          {#if p.state === "changed"}<button class="btn alt" disabled={!!busy} onclick={() => (asking = p.id)}>Use the new one</button>{/if}
          {#if on}<button class="btn alt" disabled={!!busy} aria-label="Turn off {p.name}" onclick={() => turn(p, false)}>Turn off</button>
          {:else if p.state !== "broken" && asking !== p.id}<button class="btn alt" disabled={!!busy} aria-label="Turn on {p.name}" onclick={() => (p.bundled ? turn(p, true) : (asking = p.id))}>Turn on</button>{/if}
        </div>
        {#if asking === p.id}
          <div class="box" role="group" aria-label="Turn on {p.name}?">
            <p>{p.name} will be able to read all your notes, change them, and send them to others. Minna cannot check what it does. Turn it on only if you trust whoever made it.</p>
            <button class="btn" disabled={!!busy} onclick={() => turn(p, true)} {@attach (el) => el.focus()}>I trust it, turn it on</button>
            <button class="btn alt" onclick={() => (asking = "")}>Not now</button>
          </div>
        {/if}
      </li>
    {:else}<li class="quiet">There are none yet.</li>{/each}
  </ul>

  {#if choices.length}
    <h2>Which one to use</h2>
    <p>More than one offers the same thing. Without a choice it is the one turned on last.</p>
    {#each choices as c (c.key)}
      <div class="choice">
        <b id="use-{c.key}">{c.title}</b>
        <div class="seg" role="radiogroup" aria-labelledby="use-{c.key}">
          {#each c.by as by (by)}<button role="radio" aria-checked={c.now === by} onclick={() => change(`${who(by)} for ${c.title}`, (draft) => void (draft.use[c.key] = by))}>{who(by)}</button>{/each}
        </div>
      </div>
    {/each}
  {/if}

  <h2>Start over</h2>
  <p>Pages, looks and choices go back to how they were on the first day. Your notes and parts stay as they are.</p>
  <button class="btn alt" onclick={over}>Start over</button>

  <footer>
    <button class="btn" onclick={() => (app.dialog = null)}>Done</button>
    <button class="btn alt" onclick={() => (app.dialog = "help")}>How this works</button>
  </footer>
</article>

<style>
  h1 { font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  h2 { margin: 26px 0 4px; font-size: 16px; font-weight: 680; }
  p { font-size: 16px; line-height: 24px; }
  h2 + p, li span { color: var(--sub); }
  h2 + p + .btn { margin-top: 12px; }
  ul { margin-top: 10px; border-top: 1px solid var(--line); }
  li { border-bottom: 1px solid var(--line); padding: 10px 0; }
  li > div:first-child { display: flex; align-items: center; gap: 12px; min-height: 36px; }
  li span { flex: 1; }
  li b, .choice b { font-weight: 620; }
  .btn { height: 36px; padding: 0 14px; }
  .box { margin-top: 10px; padding: 14px 16px; border-radius: 6px; background: var(--soft); }
  .box p { margin-bottom: 12px; }
  .choice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; margin-top: 10px; }
  footer { display: flex; gap: 8px; margin-top: 30px; padding-top: 18px; border-top: 1px solid var(--line); }
  @media (max-width: 760px) { .btn { height: 44px; } }
</style>
