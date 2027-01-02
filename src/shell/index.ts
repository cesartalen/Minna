import { tick } from "svelte";
import { add, get, view, watch } from "../registry.svelte.ts";
import { app, change, changePage, say, trouble } from "../state.svelte.ts";
import type { Entry } from "../types.ts";
import Agent from "./Agent.svelte";
import Bar from "./Bar.svelte";
import Column from "./Column.svelte";
import Find from "./Find.svelte";
import Help from "./Help.svelte";
import { looks } from "./looks.ts";
import Settings from "./Settings.svelte";
import Shell from "./Shell.svelte";
import { shell, toSpace, works } from "./shell.svelte.ts";
import Space from "./Space.svelte";
import Yours from "./Yours.svelte";

async function find(words: unknown) {
  shell.finding ||= shell.phone || !app.arrangement.column;
  await tick();
  // The column may be a plugin's, without a field of ours.
  if (!document.querySelector("#find")) {
    app.dialog = "find";
    await tick();
  }
  if (typeof words === "string") {
    shell.words = words;
    shell.finding ||= !!words;
  }
  await tick();
  const field = document.querySelector<HTMLInputElement>("#find");
  field?.focus();
  field?.select();
}

/** Every space has a key, by its place. */
export function start() {
  let ends: (() => void)[] = [];
  watch(() => app.arrangement.spaces, (spaces = []) => {
    ends.forEach((end) => end());
    ends = spaces.slice(0, 9).map(({ id, name }, i) => add("command", { id: `space-${i + 1}`, title: `Go to ${name}`, key: `Ctrl ${i + 1}`, run: () => void toSpace(id) }));
  });
}

export default [
  ["piece", view("shell", "The whole window", Shell)],
  ["piece", view("column", "The left column", Column)],
  ["piece", view("bar", "The bar at the top", Bar)],
  ["piece", view("yours", "The panel for looks", Yours)],
  ["piece", view("find", "Find", Find)],
  ["piece", view("settings", "Settings", Settings)],
  ["piece", view("new-space", "New space", Space)],
  ["piece", view("this-space", "This space", Space)],
  ["piece", view("help", "How this works", Help)],
  ["piece", view("agent", "Let an agent help", Agent)],
  ["command", { id: "find", title: "Find, or say what you want", key: "/ or Ctrl f", run: (words) => void find(words) }],
  ["command", { id: "copy-link", title: "Copy a link for other programs", at: "list", run: (note) => void navigator.clipboard.writeText(`minna://open?note=${encodeURIComponent(String(note))}`).then(() => say("The link is copied. It opens the note in Minna."), trouble) }],
  ["command", { id: "settings", title: "Settings", key: "Ctrl ,", run: (plugin = "") => {
    app.dialog = "settings";
    void tick().then(() => {
      const its = document.querySelector<HTMLDetailsElement>(`#plugin-${plugin} details`);
      if (its) its.open = true;
      its?.scrollIntoView({ block: "center" });
    });
  } }],
  ["command", { id: "help", title: "How this works", key: "?", run: () => void (app.dialog = "help") }],
  ["command", { id: "agent", title: "Let an agent help", run: (what = "tidy") => { shell.agent = what === "plugin" ? what : "tidy"; app.dialog = "agent"; } }],
  ["command", { id: "column", title: "Show or hide the left column", key: "Ctrl b", run: () => works(get("command", "column")!) && change("The left column", (draft) => void (draft.column = !draft.column)) }],
  ["command", { id: "space", title: "Go to another space", run: (id) => void toSpace(String(id)) }],
  ["command", { id: "new-space", title: "New space", run: (name = "") => { shell.space = typeof name === "string" ? name : ""; app.dialog = "new-space"; } }],
  ["command", { id: "this-space", title: "Change this space", run: (_) => void (app.arrangement.spaces && (app.dialog = "this-space")) }],
  ["command", { id: "add", title: "Put something on this page", run: (at = {}) => void (shell.adding = at as typeof shell.adding) }],
  ["command", { id: "yours", title: "Make it yours", run: () => { shell.over = false; shell.yours = !shell.yours; } }],
  ["command", { id: "layout", title: "Tidy or free", run: (id) => changePage(id === "tidy" ? "Making the page tidy" : "Making the page a wall", (p) => void (p.layout = String(id))) }],
  ...looks.map((look): Entry => ["look", look]),
] satisfies Entry[];
