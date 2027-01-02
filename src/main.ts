import "./app.css";
import "./refuse.ts";
import { mount } from "svelte";
import App from "./App.svelte";
import * as calls from "./calls.ts";
import { core } from "./core.ts";
import * as folder from "./notes.svelte.ts";
import { start as follow } from "./making.svelte.ts";
import * as plugins from "./plugins.svelte.ts";
import * as registry from "./registry.svelte.ts";
import * as state from "./state.svelte.ts";
import type { Entry } from "./types.ts";

// The way back when a plugin has made a mess. Listened for before any plugin is loaded, and first of all.
addEventListener(
  "keydown",
  (e) => {
    if (e.key === "F12" && e.ctrlKey && e.shiftKey) location.search = "safe";
  },
  true,
);
// The browser's own menu has no place in an app. A plugin can still show one of its own.
addEventListener("contextmenu", (e) => e.preventDefault());
// Pressing the cross hides the window. It goes when this has answered.
// A page that still answers does not hang, also when a plugin is on its way.
addEventListener("closing", () => void Promise.allSettled([core.started(), state.end()]).then(core.closed));
// Windows is about to end, which it may still give up, so Minna goes on.
addEventListener("ending", () => void state.end().finally(core.saved));
// From a terminal, for whoever makes a plugin.
addEventListener("again", () => void plugins.rested().then(state.end).then(() => location.reload()));
const asked = new URLSearchParams(location.search).has("safe");

const { add } = registry;
add("command", { id: "undo", title: "Undo", key: "Ctrl z", run: state.undo });
add("command", { id: "redo", title: "Redo", key: "Ctrl y", run: state.redo });
add("command", {
  id: "look",
  title: "Choose a look",
  run(id) {
    const look = registry.get("look", String(id));
    if (look) state.change(`The look ${look.title}`, (draft) => void (draft.look = { ...state.look, ...look.values, id: look.id }));
  },
});
// Every area adds its own, so nobody has to edit a shared list.
// `start` runs when the notes and the arrangement are here, before the first frame.
const areas = Object.values(import.meta.glob<{ default: Entry[]; start?(): void }>("./*/index.ts", { eager: true }));
for (const area of areas) for (const [kind, entry] of area.default) add(kind, entry);

const start = await folder
  .open(() => void plugins.news().catch(state.trouble))
  .then(async (start) => {
    if (start.status.phase === "away") throw { code: "folder", message: "" };
    if (start.folder) await state.open(start.parts.list);
    state.renamed((id) => folder.notes.get(id)?.id ?? id); // while Minna was closed
    return start;
  })
  .catch(state.halt);
if (start) {
  try {
    for (const area of areas) area.start?.();
    registry.watch(() => folder.notes.parts, state.follow);
    const ready = plugins.open(asked || !!start.safe);
    follow(ready);
    await ready;
    if (start.folder) calls.start(); // another folder begins a new page
    if (start.repaired === "backup") state.say("Minna's own memory was damaged, so yesterday's copy of it is used. Your notes are untouched.");
    if (start.repaired === "empty") state.say("Minna begins with an empty history for this folder, so undo and your answers start again. Your notes are untouched.");
    if (start.fell) state.say(`Minna's window went down and was started again${start.safe ? ", without your plugins in case one of them did it" : ""}.${start.typing ? " The very last letters you typed may be missing." : ""}`);
    else if (start.safe === "failed") state.say("Minna did not start properly last time, so your plugins are off for now.");
  } catch (e) {
    state.trouble(e);
  }
}
mount(App, { target: document.getElementById("app")! });

// The window stays hidden until the page has a first frame to show.
requestAnimationFrame(() => setTimeout(() => core.painted().catch(state.trouble)));
setTimeout(() => folder.notes.ahead(), 1000);
plugins.trial();

// For tests, and for looking around in the browser's console.
if (import.meta.env.MODE !== "production") Object.assign(window, { minna: { core, ...folder, ...plugins, ...registry, ...state } });
