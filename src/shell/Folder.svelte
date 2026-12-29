<script lang="ts">
  import Icon from "../Icon.svelte";
  import { core, type Look } from "../core.ts";
  import { notes } from "../notes.svelte.ts";
  import { run } from "../registry.svelte.ts";
  import { app, leaving, say, trouble } from "../state.svelte.ts";
  import Name from "./Name.svelte";
  import { shell } from "./shell.svelte.ts";
  import { count } from "./wishes.ts";

  /** Choosing the notes folder: the `whole` window at the first start and when the folder could not be opened, the first page while the folder is empty, a few lines in Settings. */
  let { whole = false }: { whole?: boolean } = $props();
  let look = $state.raw<Look | null>(null);
  /** The folder that was to be made was there. */
  let had = $state(false);
  let opening = $state(false);

  const REFUSED = {
    drive: "That is a whole drive. Choose a folder in it.",
    home: "That is your home folder, with everything you have. Choose a folder in it.",
    readonly: "Nothing can be written in that folder.",
    missing: "That folder is not there any more.",
  };
  const found = $derived(look && `${count(look.notes, "note")}${look.more ? " or more" : ""}`);

  /** The easy way: a folder made for the person. If there is something in it already, that is asked about first. */
  async function make() {
    try {
      const { path, made } = await core.makeFolder();
      if (made) return void use(path);
      look = await core.inspectFolder(path);
      had = true;
    } catch (e) {
      if ((e as { code?: string })?.code === "folder") say("There is no folder for documents. Choose one yourself.");
      else trouble(e);
    }
  }
  async function pick() {
    try {
      const path = await core.pickFolder();
      had = false;
      if (path) look = await core.inspectFolder(path);
    } catch (e) {
      trouble(e);
    }
  }
  async function use(path: string) {
    opening = true;
    try {
      await leaving(() => core.openFolder(path));
      location.reload();
    } catch (e) {
      opening = false;
      trouble(e);
    }
  }
</script>

{#snippet choice(first: string)}
  {#if look?.refused}
    <p role="alert">{REFUSED[look.refused]}</p>
  {:else if look}
    <div class="found" role="status">
      <p class="path text">{look.path}</p>
      <p><b>{had ? `You have a folder called Minna already, with ${found}. Use it?` : look.notes ? `${found} found.` : "It is empty, ready for your first note."}</b>
        {look.notes ? "They stay as they are. Minna only adds a folder called .minna, for its own things." : ""}
        {look.cloud ? "The folder is kept in the cloud, so notes that are not on this computer yet are fetched when you open them." : ""}</p>
    </div>
  {/if}
  <div class="row2">
    {#if look && !look.refused}<button class="btn" disabled={opening} onclick={() => use(look!.path)}>{opening ? "Opening…" : "Use this folder"}</button>
    {:else if !whole}<button class="btn alt" onclick={() => core.showFolder("notes").catch(trouble)}>Open the folder</button>
    {:else if !app.halted}
      {#if notes.folder}<button class="btn" onclick={() => run("write")}>Write the first note</button>
      {:else}<button class="btn" disabled={opening} onclick={make}>Make a folder for me</button>{/if}
    {/if}
    <button class="btn alt" disabled={opening} onclick={pick}>{look ? "Choose another" : first}</button>
  </div>
{/snippet}

{#if !whole}
  <p class="path text">{notes.folder}</p>
  {@render choice("Use another folder")}
{:else if app.halted}
  <section>
    <Name />
    <h1>Your notes could not be opened</h1>
    <p class="why" role="alert">{app.halted.text}
      {#if app.halted.code === "folder"}Perhaps a drive is not connected. Minna opens your notes by itself as soon as they are back.{/if}</p>
    {#if notes.folder}<p class="path text">{notes.folder}</p>{/if}
    <p>Nothing has been changed.</p>
    <div class="row2"><button class="btn" onclick={() => location.reload()}>Try again</button></div>
    {@render choice("Use another folder")}
  </section>
{:else if notes.folder}
  <section>
    <h1>What is on your mind?</h1>
    <p>A thought, a recipe or a word to learn. One line is enough.</p>
    {@render choice("Use a folder I have")}
    {#if !shell.phone}<button class="link" onclick={() => run("agent")}>Let an agent help</button>{/if}
  </section>
{:else}
  <section>
    <Name />
    <h1>Where should your notes live?</h1>
    <p>Every note is an ordinary text file in a folder of yours. Minna can make one among your documents, or you choose one you have.</p>
    {@render choice("Choose a folder")}
    <ul>
      <li><Icon of="note" />The files are yours. Any other program can read them.</li>
      <li><Icon of="undo" />Everything can be undone, also what an agent does.</li>
      <li><Icon of="column" />Nothing is sent anywhere.</li>
    </ul>
  </section>
{/if}

<style>
  section { width: min(560px, 100%); margin: auto; padding: 48px 24px; }
  h1 { margin: 40px 0 14px; font: 900 54px/54px Head, "Arial Narrow", sans-serif; text-wrap: balance; }
  section > p { margin-bottom: 14px; font-size: 18px; line-height: 28px; }
  p { font-size: 16px; line-height: 25px; }
  .path { font-weight: 600; overflow-wrap: anywhere; }
  .found { margin-top: 14px; padding: 14px 16px; border-radius: 6px; background: var(--soft); }
  [role="alert"]:not(.why) { margin-top: 14px; padding: 12px 16px; border-radius: 6px; box-shadow: inset 0 0 0 1px var(--line); }
  .row2 { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  section .found { margin-top: 26px; }
  section .row2 { margin-top: 26px; }
  section .btn { height: 48px; font-size: 17px; }
  .link { margin-top: 22px; font-size: 16px; }
  ul { margin-top: 44px; padding-top: 18px; border-top: 1px solid var(--line); display: grid; gap: 8px; color: var(--sub); }
  li { display: flex; align-items: center; gap: 12px; }
</style>
