import { questions } from "../notes.svelte.ts";
import { view } from "../registry.svelte.ts";
import type { Entry, Note } from "../types.ts";
import { least, sizes, type Name } from "./fit.ts";
import Index from "./Index.svelte";
import List from "./List.svelte";
import Newspaper from "./Newspaper.svelte";
import Phrasebook from "./Phrasebook.svelte";
import { month } from "./words.ts";
import Year from "./Year.svelte";

const several = (notes: Note[]) => notes.length > 3;
const measures = (form: Name, poster: string, brief: string, full: string) => ({
  // Asked anew each time, since they follow the size of text.
  get least() { return least(form); },
  get sizes() { return sizes(form, poster, brief, full); },
});
const form = (entry: Extract<Entry, ["form", unknown]>[1], also: ReturnType<typeof measures>, fits?: (notes: Note[]) => boolean): Entry =>
  ["form", Object.defineProperties({ ...entry, fits }, Object.getOwnPropertyDescriptors(also))];

export default [
  form(view("newspaper", "Newspaper", Newspaper), measures("newspaper", "Headline", "In short", "The whole paper"), several),
  form(view("phrasebook", "Phrasebook", Phrasebook), measures("phrasebook", "One line", "One at a time", "The whole book"), (notes) => {
    // While the questions are on their way nobody knows, and changing form twice would be worse.
    const [all, ids] = [questions.all, new Set(notes.map((n) => n.id))];
    return all.length ? all.filter((q) => ids.has(q.note)).length > 3 : notes.length > 0;
  }),
  form(view("year", "Year", Year), measures("year", "One day", "The year in short", "Every day"), (notes) => several(notes) && new Set(notes.map((n) => month(n.date))).size > 2),
  form(view("list", "List", List), measures("list", "One title", "The newest", "The whole list")),
  form(view("index", "Every word", Index), measures("index", "A to Z", "Some words", "Every word"), several),
] satisfies Entry[];
