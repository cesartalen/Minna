import { notes } from "../notes.svelte.ts";
import { view, watch } from "../registry.svelte.ts";
import { app, go, remember } from "../state.svelte.ts";
import type { Entry } from "../types.ts";
import Editor from "./Editor.svelte";
import Jot from "./Jot.svelte";
import Night from "./Night.svelte";
import Note from "./Note.svelte";
import Write from "./Write.svelte";
import { drafts, recover } from "./writing.svelte.ts";

const PAGE = "form:write";

export default [
  ["piece", view("editor", "Editor", Editor)],
  ["piece", view("jot", "Quick note", Jot)],
  ["form", { ...view("note", "Note", Note), least: [270, 200], sizes: [["The title", 0, 0], ["In short", 190, 130], ["The whole note", 190, 280]] }],
  ["form", { ...view("write", "Write", Write), least: [280, 230] }],
  ["form", { ...view("night", "Last night", Night), least: [320, 260] }],
  [
    "command",
    {
      id: "write",
      title: "Write a note",
      key: "n",
      /** With the first line, or the id of a part to write in. */
      async run(about) {
        const part = notes.part(String(about ?? ""));
        const folder = part?.folders.find((f) => f !== "*");
        await drafts.begin(part ? part.about : String(about ?? ""), folder);
        if (app.page !== PAGE) remember("before", app.page);
        go(PAGE);
      },
    },
  ],
] satisfies Entry[];

/** What was not saved when Minna was last closed is taken up as soon as there is a folder. */
export const start = () => void watch(() => notes.folder, (folder) => folder && void recover().catch(console.error));
