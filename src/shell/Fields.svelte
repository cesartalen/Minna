<script lang="ts">
  import { notes } from "../notes.svelte.ts";
  import { fits, optionsOf, read, takes, write } from "../settings.svelte.ts";
  import { say, trouble } from "../state.svelte.ts";
  import type { Field, Json } from "../types.ts";

  /** The settings of a plugin. It says what there is, and Minna draws it, so that they all look and work the same. */
  let { plugin, fields }: { plugin: string; fields: Field[] } = $props();
  let words = $state("");

  /** What it leads to, for a note or a folder. */
  const places = (f: Field) => (f.type === "note" ? notes.all.map((n) => [n.id, n.title]) : [...new Set(notes.all.map((n) => n.folder))].map((x) => [x, ""])) as [string, string][];
  function set(f: Field, el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: Json | undefined) {
    const found = (f.type === "note" || f.type === "folder") && value ? places(f).find((p) => p.some((x) => x && x.toLowerCase() === String(value).toLowerCase()))?.[0] : value;
    // An empty number is the standard one again, but not what the browser gives as empty since it is none.
    if ((value !== undefined && (found === undefined || !fits(f, found))) || (el as HTMLInputElement).validity.badInput) {
      say(`“${f.title ?? f.id}” takes ${takes(f)}, so it is as it was.`);
      return show(f, el);
    }
    write(plugin, f, found).then(() => show(f, el), (e) => (show(f, el), trouble(e)));
  }
  const shown = (f: Field) => [read(plugin, f)].flat().join("\n");
  const show = (f: Field, el: HTMLElement) => (f.type === "switch" ? ((el as HTMLInputElement).checked = !!read(plugin, f)) : ((el as HTMLInputElement).value = shown(f)));
</script>

<details>
  <summary>Settings</summary>
  {#each fields as f (f.id)}
    {const id = $derived(`set-${plugin}-${f.id}`)}
    {const all = $derived({ id, "aria-describedby": f.more ? `${id}-more` : undefined })}
    <div>
      <label for={id}>{f.title ?? f.id}{#if f.more}<small id="{id}-more">{f.more}</small>{/if}</label>
      {#if f.type === "switch"}<input {...all} type="checkbox" role="switch" checked={!!read(plugin, f)} onchange={(e) => set(f, e.currentTarget, e.currentTarget.checked)} />
      {:else if f.type === "choice"}<select {...all} value={shown(f)} onchange={(e) => set(f, e.currentTarget, e.currentTarget.value)}>{#each optionsOf(f) as [value, title = value] (value)}<option {value}>{title}</option>{/each}</select>
      {:else if f.type === "list"}<textarea {...all} rows="3" placeholder="One on each line" value={shown(f)} onchange={(e) => set(f, e.currentTarget, e.currentTarget.value.split("\n").map((x) => x.trim()).filter(Boolean))}></textarea>
      {:else if f.type === "number"}<input {...all} type="number" min={f.min} max={f.max} step={f.step ?? "any"} value={shown(f)} onchange={(e) => set(f, e.currentTarget, e.currentTarget.value ? e.currentTarget.valueAsNumber : undefined)} />
      {:else}<input {...all} list={f.type === "text" ? undefined : `${id}-all`} value={shown(f)} oninput={(e) => (words = e.currentTarget.value.toLowerCase())} onfocus={() => (words = "")} onchange={(e) => set(f, e.currentTarget, e.currentTarget.value.trim())} />
        {#if f.type !== "text"}<datalist id="{id}-all">{#each places(f).filter((p) => p.join(" ").toLowerCase().includes(words)).slice(0, 30) as [value, title] (value)}<option {value}>{title}</option>{/each}</datalist>{/if}
      {/if}
    </div>
  {/each}
</details>

<style>
  summary { width: max-content; padding: 6px 0; font-weight: 550; color: var(--blue); cursor: pointer; }
  div { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; padding: 7px 0; }
  label { flex: 1 1 200px; }
  small { display: block; font-size: 14px; line-height: 20px; color: var(--sub); }
  input, select, textarea { width: 260px; min-height: 36px; padding: 5px 10px; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; }
  textarea { resize: vertical; }
  [role] { width: 20px; min-height: 20px; accent-color: var(--blue); }
  @media (max-width: 760px) {
    summary { padding: 11px 0; }
    input:not([role]), select, textarea { width: 100%; min-height: 44px; }
    [role] { width: 26px; height: 26px; }
  }
</style>
