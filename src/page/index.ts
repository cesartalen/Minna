import { view } from "../registry.svelte.ts";
import { changePage } from "../state.svelte.ts";
import type { Entry } from "../types.ts";
import Layouts from "./Layouts.svelte";
import { offers, start } from "./offers.svelte.ts";
import { back, closeNote, even, fill, here, keepNote, look, openNote, put, size, step, type Put } from "./open.svelte.ts";
import Tidy from "./Tidy.svelte";
import { layouts, leaves, type Side } from "./tree.ts";

const id = (arg: unknown) => (typeof arg === "string" ? arg : undefined);
const ways: [Side, key: string, where: string, change: string][] = [
  ["left", "ArrowLeft", "to the left", "narrower"],
  ["right", "ArrowRight", "to the right", "wider"],
  ["top", "ArrowUp", "above", "lower"],
  ["bottom", "ArrowDown", "below", "taller"],
];

export { start };
export default [
  ["layout", view("tidy", "Tidy", Tidy)],
  ["piece", view("layouts", "Ready-made layouts", Layouts)],
  ["command", { id: "open", title: "Open a note", run: (note) => openNote(String(note)) }],
  ["command", { id: "back", title: "Back", key: "Escape", run: back }],
  ["command", { id: "close-note", title: "Close the note beside the page", run: closeNote }],
  ["command", { id: "keep-note", title: "Keep the note on the page", run: keepNote }],
  ["command", { id: "keep-page", title: "Keep the suggested page", run: offers.keep }],
  ["command", { id: "decline-page", title: "No to the suggested page", run: offers.decline }],
  ["command", { id: "put", title: "Put something on the page", run: (arg) => put(arg as string | Put) }],
  ["command", { id: "fill", title: "Fill the page with a sheet", key: "f", run: (leaf) => fill(id(leaf)) }],
  ["command", {
    id: "lay",
    title: "Lay out the page",
    run: (name) => changePage(`The layout ${name}`, (p) => void (p.root && Object.assign(p, { root: layouts[String(name)]!(leaves(p.root)), layout: "tidy" }))),
  }],
  ["command", { id: "even", title: "Make all sheets the same size", run: even }],
  ...ways.flatMap(([side, key, where, change]): Entry[] => [
    ["command", { id: `look-${side}`, title: `Go to the sheet ${where}`, key: `Alt ${key}`, run: () => look(side) }],
    ["command", {
      id: `move-${side}`,
      title: `Move the sheet ${where}`,
      key: `Alt Shift ${key}`,
      run() {
        const leaf = here();
        if (leaf) step(leaf, side);
      },
    }],
    ["command", { id: `size-${side}`, title: `Make the sheet ${change}`, key: `Ctrl Alt ${key}`, run: () => size(side) }],
  ]),
] satisfies Entry[];
