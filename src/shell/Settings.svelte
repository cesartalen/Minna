<script lang="ts">
  import { tick } from "svelte";
  import { arrows } from "../arrows.ts";
  import { core, type CoreError } from "../core.ts";
  import { making } from "../making.svelte.ts";
  import { notes } from "../notes.svelte.ts";
  import { undoing } from "../page/open.svelte.ts";
  import { allow, allowed, deny, failed, plugins, refresh } from "../plugins.svelte.ts";
  import { get, rivals, run, titleOf } from "../registry.svelte.ts";
  import { app, change, first, go, say, trouble } from "../state.svelte.ts";
  import type { PluginInfo } from "../types.ts";
  import Fields from "./Fields.svelte";
  import Folder from "./Folder.svelte";
  import { shell } from "./shell.svelte.ts";
  import { and } from "../ui.ts";
  import { count } from "./wishes.ts";

  let busy = $state("");
  /** What each power lets a plugin do, after "It can" and "It asks to". */
  const CAN: Record<string, string> = { internet: "use the internet", programs: "start programs on this computer", disk: "read and write any file on this computer", desktop: "read what you copy and show windows over other programs", web: "show web pages in this window", webwords: "read the words of web pages in this window", secrets: "keep passwords and keys on this computer", listen: "answer other programs on this computer" };
  const can = (powers: string[]) => and(powers.map((x) => CAN[x] ?? x));
  const who = (by: string) => (by === "minna" ? "Minna" : (plugins.list.find((p) => p.id === by)?.name ?? by));
  const choices = $derived(
    Object.entries(rivals()).map(([key, by]) => ({
      key,
      by,
      title: titleOf(key) ?? `The ${key.replace(":", " ")}`,
      now: by.find((x) => x === app.arrangement.use[key]) ?? by.at(-1),
    })),
  );
  async function turn(p: PluginInfo, offer?: string) {
    busy = p.id;
    try {
      await (offer === undefined ? deny(p.id) : allow(p.id, offer)); // what comes with Minna has the offer ""
      if (offer !== undefined && choices.some((c) => c.key === "piece:shell" && c.now === p.id)) say(`${p.name} has the whole window now. Ctrl and comma opens these settings.`);
    } catch (e) {
      const { code, message } = e as Partial<CoreError>;
      if (code === "power") say(message!); // what they said, or did not, outside the page
      else if (code !== "changed") trouble(e);
      else {
        await refresh().catch(trouble);
        say(`The files of ${p.name} have just changed. Look at them again, and then turn it on.`);
      }
    }
    busy = "";
    void back(p.id);
  }
  /** The keyboard stays with the plugin when the button it was on has gone. */
  async function back(id: string) {
    await tick();
    if (document.activeElement === document.body) document.querySelector<HTMLElement>(`#plugin-${id} .btn:not(:disabled)`)?.focus();
  }
  function over() {
    change("Starting over", (draft) => void Object.assign(draft, first(notes.parts), { plugins: draft.plugins, spaces: undefined, space: undefined }));
    go("today");
    app.dialog = null;
    say("Everything lies as it did on the first day. Your notes are untouched.", undoing);
  }
</script>

<article>
  <h1>Settings</h1>
  <h2>Your notes</h2>
  <p>{count(notes.all.length, "note")} in this folder:</p>
  <Folder />

  <h2>Plugins</h2>
  <p>Plugins change what Minna shows and does.</p>
  <button class="btn alt" onclick={() => core.showFolder("plugins").catch(trouble)}>Open the plugin folder</button>
  {#if !shell.phone}<button class="btn alt" onclick={() => run("agent", "plugin")}>Make one with an agent</button>{/if}
  {#if plugins.safe}<p class="box">Plugins from your folder are off this time. They are back the next time Minna starts.</p>{/if}
  <ul>
    {#each plugins.list as p (p.id)}
      {const on = $derived(allowed(p))}
      {const uses = $derived(plugins.running.includes(p.id) ? (plugins.uses[p.id] ?? []) : [])}
      {const own = $derived(get("settings", p.id))}
      {const wrong = $derived((Object.hasOwn(plugins.errors, p.id) && plugins.errors[p.id]) || p.error)}
      {const said = $derived(wrong ? `It has a problem: ${wrong}` : p.state === "changed" ? "Its files have changed. The version you said yes to is still the one that runs." : p.bundled ? `${p.waits ? "Off until you say what it may do" : "Comes with Minna"}${p.powers.length ? `. It can ${can(p.powers)}.` : ""}` : !on ? (p.powers.length ? `It asks to ${can(p.powers)}.` : "") : plugins.safe && !plugins.running.includes(p.id) ? "Off this time" : p.had.length ? `On, with its files as they were ${new Date(p.since!).toLocaleString("sv").slice(0, 16)}. It can ${can(p.had)}.` : "On")}
      {const more = $derived(`${on && p.shows.length ? ` It shows ${and(p.shows)} files.` : ""}${uses.length ? ` It uses ${and(uses.map(who))}.` : ""}`)}
      <li id="plugin-{p.id}">
        <div>
          <b>{p.name}</b>
          <span class={{ text: wrong }}>{said}{more && !/\.$/.test(said) ? "." : ""}{more}</span>
          {#if p.state === "changed"}<button class="btn alt" disabled={!!busy} onclick={() => turn(p, p.offer)}>Use the new one</button>{/if}
          {#if on}<button class="btn alt" disabled={!!busy} aria-label="Turn off {p.name}" onclick={() => turn(p)}>Turn off</button>
          {:else if p.state !== "broken"}<button class="btn alt" disabled={!!busy} aria-label="Turn on {p.name}" onclick={() => turn(p, p.offer)}>Turn on</button>{/if}
        </div>
        {#if own?.more}<p class="own begin">{own.more}</p>{/if}
        <!-- Whatever is wrong with what one plugin says, the others can be turned off, and so can it. -->
        {#if own?.fields.length}<svelte:boundary onerror={(e) => queueMicrotask(() => failed(p.id, e))}><Fields plugin={p.id} name={p.name} fields={own.fields} />{#snippet failed()}{/snippet}</svelte:boundary>{/if}
        {#if p.powers.includes("web") && (on || p.state === "off")}
          <p class="own">Sites stay logged in, also when it is off.
            <button class="link" onclick={() => core.webForget(p.id).then(() => say(`What the pages of ${p.name} remembered is gone.`), trouble)}>Forget what its pages remember</button></p>
        {/if}
        {#if on && !p.bundled}
          <p class="own">{p.making ? `It is being made: what is saved in its folder runs at once${plugins.safe ? " when plugins are on again" : ""}.` : "Making it yourself, or with an agent?"}
            <button class="link" disabled={!!busy} onclick={async () => { busy = p.id; await making.set(p.id, !p.making); busy = ""; }}>{p.making ? "Stop that" : "Run each save at once"}</button></p>
        {/if}
      </li>
    {:else}<li class="quiet">There are none yet.</li>{/each}
  </ul>

  {#if choices.length}
    <h2>Which one to use</h2>
    <p>More than one offers the same thing.</p>
    {#each choices as c (c.key)}
      <div class="choice">
        <b id="use-{c.key}">{c.title}</b>
        <div class="seg" role="radiogroup" aria-labelledby="use-{c.key}" {@attach arrows}>
          {#each c.by as by (by)}<button role="radio" aria-checked={c.now === by} onclick={() => change(`${who(by)} for ${c.title}`, (draft) => void (draft.use[c.key] = by))}>{who(by)}</button>{/each}
        </div>
      </div>
    {/each}
  {/if}

  <h2>Start over</h2>
  <p>{app.arrangement.spaces ? "Spaces, pages" : "Pages"}, looks and choices are as on the first day. Your notes and parts stay.</p>
  <button class="btn alt" onclick={over}>Start over</button>
</article>

<style>
  h1 { font-size: 27px; line-height: 32px; font-weight: 720; letter-spacing: -.035em; }
  h2 { margin: 26px 0 4px; font-size: 16px; font-weight: 680; }
  p { font-size: 16px; line-height: 24px; }
  h2 + p, li span { color: var(--sub); }
  h2 + p + .btn { margin-top: 12px; }
  h2 + p + .btn + .btn { margin-left: 5px; }
  ul { margin-top: 10px; border-top: 1px solid var(--line); }
  li { border-bottom: 1px solid var(--line); padding: 10px 0; }
  li > div:first-child { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; min-height: 36px; }
  li span { flex: 1; }
  li b, .choice b { font-weight: 620; }
  .choice b { min-width: 0; overflow-wrap: anywhere; }
  .own { font-size: 14px; line-height: 20px; color: var(--sub); }
  .begin { color: var(--ink); }
  .btn { height: 36px; padding: 0 14px; }
  .box { margin-top: 10px; padding: 14px 16px; border-radius: 6px; background: var(--soft); }
  .choice { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; margin-top: 10px; }
  @media (max-width: 760px) { .btn { height: 44px; } }
</style>
