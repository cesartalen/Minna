import { core, type Call } from "./core.ts";
import { files } from "./files/files.svelte.ts";
import { notes } from "./notes.svelte.ts";
import { lasting, plugins } from "./plugins.svelte.ts";
import * as registry from "./registry.svelte.ts";
import { shell } from "./shell/shell.svelte.ts";
import { app, say, trouble } from "./state.svelte.ts";

// What other programs ask of Minna: links that begin with minna://, and `minna run` in a terminal.
// A link can come from any page on the web, so Minna's own only show something, and a plugin's waits for a press.

const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}…` : text);
const outside = (id: string) => registry.get("outside", id);
const words = (error: unknown) => `${(error as Error)?.message ?? error}`;

async function show(note: string) {
  // Whoever has just written it may ask before the folder has been looked at.
  for (let i = 0; i < 15; i++) {
    if (notes.at(note)[0] || files.get(note)) {
      // On a phone the search and the column lie over the page.
      if (shell.phone) shell.leave();
      shell.over = false;
      app.dialog = null;
      return registry.run("open", note);
    }
    await new Promise((go) => setTimeout(go, 200));
  }
  say(`A link leads to “${cut(note, 80)}”, which is not in this folder.`);
}

async function follow(link: string) {
  const { host, pathname, searchParams } = new URL(link);
  const [what, ...rest] = decodeURIComponent(host + pathname).split("/").filter(Boolean);
  const given = Object.fromEntries(searchParams);
  if (what === "open" && given.note) return show(given.note);
  if (what === "find") {
    app.dialog = null;
    return registry.run("find", given.words ?? "");
  }
  const entry = what === "run" ? outside(rest.join("/")) : undefined;
  if (!entry?.link) return say(`Nothing in Minna answers the link ${cut(link, 80)}`);
  const by = plugins.list.find((p) => p.id === registry.ownerOf(entry))?.name;
  const all = Object.entries(given).map(([key, value]) => `${key}: ${value}`).join(", ");
  say(`A link asks for “${entry.title ?? entry.id}”${by ? ` in ${by}` : ""}${all ? `, with ${cut(all, 160)}` : ""}.`, { title: "Do it", run: () => void entry.link!(given) });
}

async function run([name, ...rest]: string[]): Promise<[code: number, text: string]> {
  const all = registry.list("outside").filter((o) => o.terminal);
  if (!name || name === "--json") {
    if (name) return [0, `${JSON.stringify(all.map(({ id, title, more }) => ({ id, title, more })))}\n`];
    return [0, all.map((o) => `minna run ${o.id}  ${[o.title, o.more].filter(Boolean).join(". ")}`.trim() + "\n").join("") || "No plugin that is on has a command for a terminal.\n"];
  }
  const entry = outside(name);
  if (!entry?.terminal) return [2, `There is no command “${cut(name, 80)}”. See: minna run\n`];
  const told = await lasting(entry, () => entry.terminal!(rest));
  const text = typeof told === "string" ? told : told === undefined ? "Done." : JSON.stringify(told);
  return [0, `${text}`.replace(/\n?$/, "\n")];
}

async function one({ number, link, words: given }: Call) {
  if (link) return follow(link).catch(() => say(`Minna does not understand the link ${cut(link, 80)}`));
  const [code, text] = await run(given).catch((e): [number, string] => [1, `${words(e)}\n`]);
  await core.answered(number, code, text);
}
const take = async () => (await core.asked()).forEach((call) => void one(call).catch(trouble));

/** When there is a folder, and the plugins that were on have started. */
export function start() {
  core.on("asked", () => void take().catch(trouble));
  take().catch(trouble);
}
