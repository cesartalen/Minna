import { tick } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import { core } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { flash, stage } from "../page/open.svelte.ts";
import { fits, least } from "../page/sheets.ts";
import { bestSpot, copy, drop, leaves, neat, type Side } from "../page/tree.ts";
import { get, list, run } from "../registry.svelte.ts";
import { app, change, changePage, go, openPage, remember, say, together, trouble, uid } from "../state.svelte.ts";
import type { Node, Page, Part, Sheet } from "../types.ts";
import { cap, fold, named, newPage, newPart, plain, withoutPart, type Wish, type World } from "./wishes.ts";

class Shell {
  /** The panel "Make it yours". */
  yours = $state(false);
  /** On a phone: the column lies over the page. */
  over = $state(false);
  /** The column shows what was found instead of pages and parts. */
  finding = $state(false);
  /** Ends the search. The words go with it. */
  leave() {
    this.finding = false;
    this.words = "";
  }
  /** What is written in the search field. */
  words = $state("");
  /** The menu "Add", and beside what it adds. */
  adding = $state.raw<{ beside?: string; side?: Side } | null>(null);
  page = $derived(openPage());
  #phone = new MediaQuery("max-width: 760px");
  get phone() {
    return this.#phone.current;
  }
}
export const shell = new Shell();

const ASIDES = [
  { id: "quiz", title: "Five questions" },
  { id: "night", title: "Last night" },
  { id: "index", title: "Every word" },
];
/** What is neither a part nor a note. Those whose form is not there are left out. */
export const asides = () => ASIDES.filter((a) => get("form", a.id));

export const pages = () => app.arrangement.pages.filter((p) => !p.id.includes(":"));
export function nameOf(page: Page) {
  const [kind, id = ""] = page.id.split(":");
  if (kind === "part") return notes.part(id)?.title ?? "A part that is gone";
  return page.name || ASIDES.find((a) => a.id === id)?.title || get("form", id)?.title || "Page";
}

const titles = $derived(notes.all.map((note) => ({ plain: plain(note.title), note })));
export function world(): World {
  const page = openPage();
  return {
    page,
    name: nameOf(page),
    pages: pages(),
    parts: notes.parts,
    titles,
    look: app.arrangement.look,
    looks: list("look").map(({ id, title }) => ({ id, title })),
    asides: asides(),
    size: stage.size,
    least,
    gather: notes.gather,
    note: notes.get,
    partOf: notes.partOf,
    fits: (id, part) => {
      const form = get("form", id);
      return !!form && fits(form, part);
    },
  };
}
/** What a word is about, waiting for the core if need be. */
async function known(words: string) {
  const [about] = await core.gather([fold(words)]);
  return { ...world(), gather: () => about };
}

/** Goes to a page from the column. The open one shows itself again, without the note that lies on it. */
export function visit(page: string) {
  shell.over = false;
  if (shell.finding) shell.leave();
  if (page === app.page) remember("open", null);
  else go(page);
}

// ------------------------------------------------------------------ changing

async function setParts(what: string, parts: Part[]) {
  const saved = await notes.setParts(what, parts);
  if (!saved.ok) throw { code: "changed", message: "your parts were changed just now, so this was not done." };
}

/** Does what was wished for, as one undo step. */
export async function grant(wish: Wish) {
  shell.over = false;
  const { say: what, root, page, parts, edit, remove, run: command } = wish;
  if (command) return run(...command);
  try {
    await together(what, async () => {
      if (parts) await setParts(what, parts);
      if (edit) change(what, edit);
      else if (root) changePage(what, (p) => Object.assign(p, { root, layout: "tidy" }));
      if (page) change(what, (draft) => void draft.pages.push(page));
      if (remove) await notes.remove(remove);
    });
    const to = page?.id ?? wish.go;
    if (to) go(to);
    if (root || page) remember("open", null);
    if (wish.fresh) flash(wish.fresh[0]!);
  } catch (e) {
    trouble(e);
  }
}

/** Makes a part about any word, or goes to the one there is. */
export async function makePart(words: string) {
  const had = named(words, notes.parts);
  if (had) return go(`part:${had.id}`);
  const part = newPart(words, await known(words));
  await grant({ say: `Making the part ${part.title}`, parts: [...notes.parts, part], go: `part:${part.id}` });
  say(`${part.title} is a part now.`, { title: "Undo", run: () => run("undo") });
}
/** A page for a word, with what is known about it unless it should be `empty`. One without a name waits for it. */
export async function makePage(words: string, empty = !words) {
  const made = empty ? { page: { id: uid(), name: cap(words) || "New page", layout: "tidy", root: null } } : newPage(words, await known(words));
  await grant({ say: `Making the page ${made.page.name}`, ...made });
  await tick();
  if (!words) document.querySelector<HTMLInputElement>("#page-name")?.select();
}

/** Puts something on the open page, where the menu "Add" was opened for. The page itself knows what is there already. */
export function put(what: string) {
  const at = shell.adding;
  shell.adding = null;
  shell.over = false;
  run("put", { what, ...at });
}
/** Everything about a word, as a part made for it. */
export async function putWord(words: string) {
  const part = newPart(words, await known(words));
  await together(`Adding ${part.title}`, async () => {
    await setParts(`Making the part ${part.title}`, [...notes.parts, part]);
    put(`part:${part.id}`);
  }).catch(trouble);
}

/** Copies sheets to a page in the column. What came from the open page, `moved`, is taken from there. */
export function send(to: string, root: Node, moved: boolean) {
  const page = app.arrangement.pages.find((p) => p.id === to)!;
  const without = (n: Node | null, sheets: Sheet[]) => sheets.reduce((n, s) => drop(n, s.id), n);
  const sheets = leaves(root).flatMap((l) => l.tabs);
  const had = new Set(leaves(page.root).flatMap((l) => l.tabs.flatMap((s) => s.part ?? [])));
  const block = without(root, sheets.filter((s) => s.part && had.has(s.part)));
  if (!block) return say(`Everything is on ${page.name} already.`);
  const fresh = copy(block, uid);
  change(`Putting something on ${page.name}`, (draft) => {
    if (moved) for (const p of draft.pages) if (p.id === app.page) p.root = without(p.root, sheets);
    const target = draft.pages.find((p) => p.id === to)!;
    target.root = !target.root || fresh.t === "leaf" ? bestSpot(target.root, fresh, stage.size, undefined, least) : neat({ t: "row", size: [0.6, 0.4], kids: [target.root, fresh] });
  });
  say(`It is on ${page.name} now.`, { title: "Go there", run: () => go(to) });
}

// ------------------------------------------------------------------ pages and parts themselves

const isPart = (id: string) => id.startsWith("part:");
const order = <T extends { id: string }>(all: T[], id: string, to: number) => {
  const from = all.findIndex((x) => x.id === id);
  const rest = all.filter((x) => x.id !== id);
  rest.splice(to > from ? to - 1 : to, 0, all[from]!);
  return rest;
};
/** `to` is counted among all of its kind as they lie now. */
export function move(id: string, to: number) {
  if (isPart(id)) return setParts("Moving a part", order(notes.parts, id.slice(5), to)).catch(trouble);
  change("Moving a page", (draft) => {
    const made = draft.pages.filter((p) => !p.id.includes(":"));
    draft.pages = [...order(made, id, to), ...draft.pages.filter((p) => p.id.includes(":"))];
  });
}
export function rename(id: string, name: string) {
  const title = name.trim();
  if (!title) return;
  const what = `The name ${title}`;
  if (isPart(id)) return setParts(what, notes.parts.map((p) => (p.id === id.slice(5) ? { ...p, title } : p))).catch(trouble);
  change(what, (draft) => draft.pages.forEach((p) => p.id === id && (p.name = title)));
}
export function duplicate(page: Page) {
  const id = uid();
  const name = page.id.includes(":") ? nameOf(page) : `${page.name}, copy`;
  const root = page.root && copy(page.root, uid);
  // The layouts keep places by leaf id in `data`, so the ids are changed there too.
  const fresh = leaves(root).map((l) => l.id);
  const data = leaves(page.root).reduce((json, l, i) => json.replaceAll(`"${l.id}"`, `"${fresh[i]}"`), JSON.stringify(page.data ?? {}));
  change(`Copying ${nameOf(page)}`, (draft) => void draft.pages.push({ id, name, layout: page.layout, root, data: JSON.parse(data) }));
  go(id);
}
export function removePage(page: Page) {
  change(`Removing ${page.name}`, (draft) => void (draft.pages = draft.pages.filter((p) => p.id !== page.id)));
  if (app.page === page.id) go(pages()[0]!.id);
  say(`${page.name} is removed. Your notes are untouched.`, { title: "Undo", run: () => run("undo") });
}
/** Off every page too. */
export async function removePart(part: Part) {
  await grant({ say: `Removing ${part.title}`, parts: notes.parts.filter((p) => p !== part), edit: (draft) => withoutPart(draft, part.id), go: app.page === `part:${part.id}` ? pages()[0]?.id : undefined });
  say(`${part.title} is removed, with its sheets. Your notes are untouched.`, { title: "Undo", run: () => run("undo") });
}
