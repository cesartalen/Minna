<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { fits, hide, optionsOf, read, takes, typing, write } from "../settings.svelte.ts";
  import { say, trouble } from "../state.svelte.ts";
  import type { Field, Json } from "../types.ts";

  /** The settings of a plugin. It says what there is, and Minna draws it, so that they all look and work the same. */
  let { plugin, name, fields }: { plugin: string; name: string; fields: Field[] } = $props();
  let words = $state("");
  type El = HTMLInputElement & HTMLTextAreaElement & HTMLSelectElement;

  /** What it leads to, for a note or a folder. */
  const places = (f: Field) => (f.type === "note" ? notes.all.map((n) => [n.id, n.title]) : [...new Set(notes.all.map((n) => n.folder))].map((x) => [x])) as [string, string?][];
  const leads = (f: Field) => f.type === "note" || f.type === "folder";
  /** What is typed is not kept yet, but would be if the window closed now. */
  const type = (el: El, f: Field) => Object.assign(typing, { at: el, keep: () => keep(el, f) });
  const typed = (el: El) => typing.at === el && Object.assign(typing, { at: undefined, keep: undefined });
  function keep(el: El, f: Field) {
    typed(el);
    const text = el.value.trim();
    if (f.type === "secret") {
      el.value = "";
      return void (text && hide(plugin, f.id, text).catch(trouble));
    }
    let value: Json | undefined = text;
    if (f.type === "switch") value = el.checked;
    // An empty number is the standard one again, but not what the browser gives as empty since it is none.
    if (f.type === "number") value = text ? Number(text) : el.validity.badInput ? NaN : undefined;
    if (f.type === "list") value = text.split(/\s*\n\s*/).filter(Boolean);
    if (leads(f) && text) value = places(f).find((p) => p.some((x) => x?.toLowerCase() === text.toLowerCase()))?.[0] ?? null;
    if (value === undefined || fits(f, value)) return void write(plugin, f, value).catch(trouble).then(() => put(f)(el));
    say(`“${f.title ?? f.id}” takes ${takes(f)}, so it is as it was.`);
    put(f)(el);
  }
  const kept = (f: Field) => JSON.stringify(read(plugin, f) ?? "");
  /** Shows what is kept, but not in place of what somebody is typing. As a text, so that nothing happens when only another one has changed. */
  const put = (f: Field, now = kept(f)) => (el: Element) => {
    if (typing.at === el || f.type === "secret") return;
    const value: unknown = JSON.parse(now);
    if (f.type === "switch") (el as El).checked = value as boolean;
    else (el as El).value = [value].flat().join("\n");
  };
</script>

<details>
  <summary aria-label="Settings for {name}">Settings</summary>
  {#each fields as f (f.id)}
    {const id = $derived(`set-${plugin}-${f.id}`)}
    {const now = $derived(kept(f))}
    <div>
      <span><label for={id}>{f.title ?? f.id}</label><small id="{id}-more">{f.more}</small></span>
      {#if f.type === "choice"}<select {id} aria-describedby="{id}-more" onchange={(e) => keep(e.currentTarget as El, f)} {@attach put(f, now)}>{#each optionsOf(f) as [value, title = value] (value)}<option {value}>{title}</option>{/each}</select>
      {:else if f.type === "list"}<textarea {id} aria-describedby="{id}-more" rows="3" placeholder="One on each line" oninput={(e) => type(e.currentTarget as El, f)} onchange={(e) => keep(e.currentTarget as El, f)} onblur={(e) => typed(e.currentTarget as El) && put(f)(e.currentTarget)} {@attach put(f, now)}></textarea>
      {:else if f.type === "secret"}<input {id} aria-describedby="{id}-more" type="password" autocomplete="off" placeholder={now === '""' ? "Nothing is kept" : "Kept, and not shown"} oninput={(e) => type(e.currentTarget as El, f)} onchange={(e) => keep(e.currentTarget as El, f)}
          onkeydown={(e) => e.key === "Escape" && ((e.currentTarget.value = ""), typed(e.currentTarget as El))} />
        {#if now !== '""'}<button class="link" onclick={(e) => ((e.currentTarget.previousElementSibling as El).focus(), hide(plugin, f.id, null).catch(trouble))} aria-label="Take away {f.title ?? f.id}">Take away</button>{/if}
      {:else}<input {id} aria-describedby="{id}-more" type={f.type === "switch" ? "checkbox" : f.type} role={f.type === "switch" ? "switch" : null} min={f.min} max={f.max} step={f.step ?? "any"} list="{id}-all"
          onfocus={() => (words = "")} oninput={(e) => { words = e.currentTarget.value.toLowerCase(); type(e.currentTarget as El, f); }} onchange={(e) => keep(e.currentTarget as El, f)} onblur={(e) => typed(e.currentTarget as El) && put(f)(e.currentTarget)} {@attach put(f, now)} />
        {#if leads(f)}<datalist id="{id}-all">{#each places(f).filter((p) => p.join(" ").toLowerCase().includes(words)).slice(0, 30) as [value, title] (value)}<option {value}>{title}</option>{/each}</datalist>{/if}
      {/if}
    </div>
  {/each}
</details>

<style>
  summary { width: max-content; padding: 6px 0; font-weight: 550; color: var(--blue); cursor: pointer; }
  div { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; padding: 7px 0; }
  span { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
  small { display: block; font-size: 14px; line-height: 20px; color: var(--sub); }
  input, select, textarea { width: 240px; font: inherit; min-height: 36px; padding: 5px 10px; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; }
  [role] { appearance: none; position: relative; width: 40px; min-height: 24px; padding: 0; border: 1.5px solid var(--sub); border-radius: 12px; cursor: pointer; }
  [role]::before { content: ""; position: absolute; left: 3px; top: 3px; width: 15px; height: 15px; border-radius: 50%; background: var(--sub); transition: translate .15s; }
  [role]:checked { background: var(--blue); border-color: var(--blue); }
  [role]:checked::before { background: var(--bg); translate: 16px; }
  button { margin-left: auto; }
  @media (max-width: 760px) {
    summary { padding: 11px 0; }
    input:not([role]), select, textarea { width: 100%; min-height: 44px; }
  }
</style>
