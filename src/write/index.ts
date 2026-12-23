import { view } from "../registry.svelte.ts";
import { app, uid, changePage, leaf } from "../state.svelte.ts";
import { notes } from "../notes.svelte.ts";
import type { Entry } from "../types.ts";
import Editor from "./Editor.svelte";
import Note from "./Note.svelte";

export default [
  ["piece", view("editor", "Editor", Editor)],
  ["form", view("note", "Note", Note)],
  [
    "command",
    {
      id: "open",
      title: "Open a note",
      run(id) {
        const note = notes.get(String(id));
        if (!note) return;
        const sheet = { id: uid(), form: "note", note: note.id };
        changePage(`Opening ${note.title}`, (p) => void (p.root = p.root ? { t: "row", size: [0.6, 0.4], kids: [p.root, leaf(sheet)] } : leaf(sheet)));
        app.pick = null;
      },
    },
  ],
] satisfies Entry[];
