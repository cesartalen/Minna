import { notes } from "../notes.svelte.ts";
import { openPart } from "../page/sheets.ts";
import { view, watch } from "../registry.svelte.ts";
import { go } from "../state.svelte.ts";
import type { Entry } from "../types.ts";
import Editor from "./Editor.svelte";
import Jot from "./Jot.svelte";
import Night from "./Night.svelte";
import Note, { edit } from "./Note.svelte";
import Write from "./Write.svelte";
import { between, drafts, recover } from "./writing.svelte.ts";

const PAGE = "form:write";

export default [
  ["piece", view("editor", "Editor", Editor)],
  ["piece", view("jot", "Quick note", Jot)],
  ["form", { ...view("note", "Note", Note), least: [270, 200], sizes: [["The title", 0, 0], ["In short", 190, 130], ["The whole note", 190, 280]] }],
  ["form", { ...view("write", "Write", Write), least: [280, 230] }],
  ["form", { ...view("night", "What changed", Night), least: [320, 260] }],
  ["command", { id: "edit", title: "Write in the note that is open", key: "e", run: (note) => void edit(note) }],
  [
    "command",
    {
      id: "write",
      title: "Write a note",
      key: "n",
      /** With the first line, or the id of a part to write in. Else in the part that is open. */
      async run(about) {
        const part = notes.part(String(about ?? openPart()?.id ?? ""));
        const folder = part?.folders.find((f) => f !== "*");
        await drafts.begin(part ? part.about : String(about ?? ""), folder, !!part);
        go(PAGE);
        between(drafts.current()); // what is typed before the page is there
      },
    },
  ],
] satisfies Entry[];

/** What was not saved when Minna was last closed is taken up as soon as there is a folder. */
export const start = () => void watch(() => notes.folder, (folder) => folder && void recover().catch(console.error));
