import type { Component } from "svelte";
import { questions } from "../notes.svelte.ts";
import { view } from "../registry.svelte.ts";
import type { Entry, Note, Sheet } from "../types.ts";
import { notesOf } from "./about.ts";
import { least, level, sizes, type Name } from "./fit.ts";
import Index from "./Index.svelte";
import List from "./List.svelte";
import Newspaper from "./Newspaper.svelte";
import Phrasebook from "./Phrasebook.svelte";
import { month } from "./words.ts";
import Year from "./Year.svelte";

const several = (notes: Note[]) => notes.length > 3;
/** `says`: what it shows at which size, smallest first. */
const form = (id: Name, title: string, C: Component<any>, says: [string, string, string], fits?: (notes: Note[]) => boolean, panel?: (sheet: Sheet, w: number, h: number) => boolean): Entry => [
  "form",
  {
    ...view(id, title, C),
    fits,
    panel,
    // Asked anew each time, since they follow the size of text.
    get least() { return least(id); },
    get sizes() { return sizes(id, ...says); },
  },
];

export default [
  form("newspaper", "Newspaper", Newspaper, ["Headline", "In short", "The whole paper"], several),
  form("phrasebook", "Phrasebook", Phrasebook, ["One line", "One at a time", "The whole book"], (notes) => {
    // While the questions are on their way nobody knows, and changing form twice would be worse.
    const [all, ids] = [questions.all, new Set(notes.map((n) => n.id))];
    return all.length ? all.filter((q) => ids.has(q.note)).length > 3 : notes.length > 0;
  }, (sheet, w, h) => {
    const ids = new Set(notesOf(sheet).map((n) => n.id));
    return level("phrasebook", w, h) !== "full" && questions.all.some((q) => ids.has(q.note));
  }),
  form("year", "Year", Year, ["One day", "The year in short", "Every day"], (notes) => several(notes) && new Set(notes.map((n) => month(n.date))).size > 2),
  form("list", "List", List, ["One title", "The newest", "The whole list"]),
  form("index", "Every word", Index, ["A to Z", "Some words", "Every word"], several),
] satisfies Entry[];
