// A view is what somebody has chosen to see. They are kept in .minna/data/table/views.json, for people and agents to write:
//
//   { "views": [{
//       "name": "Books to read",
//       "folder": "Reading",                                 with all folders in it. Left out: all notes
//       "search": "history",                                 only notes about these words
//       "columns": ["title", "author", "rating"],            names of properties, or title, folder, date, words
//       "sort": "-rating",                                   "-": the largest first
//       "group": "status",
//       "filter": ["status is not done", "rating > 3"]       all of them must be true
//   }] }
//
// A filter is a column, one of the words below, and a value.
export const TESTS = ["is", "is not", "contains", ">", "<", "is empty", "is not empty"];
const FILTER = /^(.+?) (is not empty|is empty|is not|is|contains|>|<)(?: (.*))?$/i;

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const same = (a, b) => order.compare(a, b) === 0;
const number = (text) => (/^-?\d+([.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : NaN);
const compare = (a, b) => (isNaN(number(a)) || isNaN(number(b)) ? order.compare(a, b) : number(a) - number(b));

const OWN = { title: (n) => n.title, folder: (n) => n.folder, date: (n) => n.date, words: (n) => `${n.words}` };
/** Those that are not properties, or not to be changed in a table. */
export const isFixed = (column) => /^(title|folder|words)$/i.test(column);
/** A text, or a list of them. */
export const valueOf = (note, column) => {
  const name = column.toLowerCase();
  return Object.hasOwn(OWN, name) ? OWN[name](note) : Object.hasOwn(note.meta, name) ? note.meta[name] : "";
};
export const shown = (value) => (Array.isArray(value) ? value.join(", ") : value);

const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" || typeof value === "boolean" ? `${value}` : "");
const texts = (value) => [value ?? []].flat().map(text).filter(Boolean);
/** What is usable in a view that anybody may have written. */
export const clean = (view, i) => ({
  name: text(view?.name) || `View ${i + 1}`,
  folder: text(view?.folder).replace(/^\/+|\/+$/g, ""),
  search: text(view?.search),
  columns: [...new Set(texts(view?.columns))].length ? [...new Set(texts(view?.columns))] : ["title"],
  sort: text(view?.sort),
  group: text(view?.group),
  filter: texts(view?.filter),
});

/** All of them, each with a name of its own. */
export function cleanAll(views) {
  const taken = new Set();
  return views.map((view, i) => {
    const one = clean(view, i);
    const { name } = one;
    for (let n = 2; taken.has(one.name); n++) one.name = `${name} (${n})`;
    taken.add(one.name);
    return one;
  });
}

/** A function that answers for a note, or undefined for words that are no filter. */
export function filterOf(words) {
  const [, column, how, value = ""] = FILTER.exec(words.trim()) ?? [];
  if (!column) return;
  const test = {
    "is": (all) => all.some((v) => same(v, value)),
    "is not": (all) => !all.some((v) => same(v, value)),
    "contains": (all) => all.join(", ").toLowerCase().includes(value.toLowerCase()),
    ">": (all) => all.some((v) => v && compare(v, value) > 0),
    "<": (all) => all.some((v) => v && compare(v, value) < 0),
    "is empty": (all) => !all.some(Boolean),
    "is not empty": (all) => all.some(Boolean),
  }[how.toLowerCase()];
  return (note) => test([valueOf(note, column)].flat());
}

/** The notes of a view, in groups: `[{ name, notes }]`. Without a group there is one, with no name. */
export function lay(notes, view) {
  const inside = view.folder.toLowerCase() + "/";
  const tests = view.filter.map(filterOf).filter(Boolean);
  const some = notes.filter((n) => (!view.folder || `${n.folder.toLowerCase()}/`.startsWith(inside)) && tests.every((t) => t(n)));
  if (view.sort) {
    const down = view.sort.startsWith("-");
    const column = view.sort.slice(down ? 1 : 0);
    const keyed = some.map((n) => [shown(valueOf(n, column)), n]);
    // What has no value is last, whichever way it goes.
    keyed.sort(([a], [b]) => (!a || !b ? !a - !b : down ? compare(b, a) : compare(a, b)));
    some.splice(0, some.length, ...keyed.map(([, n]) => n));
  }
  if (!view.group) return [{ name: "", notes: some }];
  const groups = new Map(); // "Done" and "done" are one, called what most have written
  for (const n of some) {
    const value = valueOf(n, view.group);
    for (const name of Array.isArray(value) ? (value.length ? value : [""]) : [value]) {
      const key = name.toLowerCase();
      if (!groups.has(key)) groups.set(key, { names: new Map(), notes: new Set() });
      const { names, notes } = groups.get(key);
      names.set(name, (names.get(name) ?? 0) + 1);
      notes.add(n);
    }
  }
  return [...groups.values()]
    .map(({ names, notes }) => ({ name: [...names].reduce((a, b) => (b[1] > a[1] ? b : a))[0], notes: [...notes] }))
    .sort(({ name: a }, { name: b }) => (!a || !b ? !a - !b : compare(a, b)))
    .map(({ name, notes }) => ({ name: name || `No ${view.group}`, notes }));
}

/** All properties that the notes have, the most common first. */
export function names(notes) {
  const count = new Map();
  for (const n of notes) for (const name of Object.keys(n.meta)) count.set(name, (count.get(name) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).map(([name]) => name).filter((name) => !isFixed(name) && name !== "date");
}
