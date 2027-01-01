import { tick } from "svelte";
import { core } from "../core.ts";
import { notes, questions } from "../notes.svelte.ts";
import { calm, flash, narrow, stage, undoing } from "../page/open.svelte.ts";
import { fits, least, pageName, showsPages } from "../page/sheets.ts";
import { bestSpot, copy, drop, leaves, neat, type Side } from "../page/tree.ts";
import { answered } from "../plugins.svelte.ts";
import { extra, get, list, ownerOf, run } from "../registry.svelte.ts";
import { app, change, changePage, enter, first, FIRST, go, offers, openPage, remember, say, settled, spaceOf, together, trouble, turnTo, uid } from "../state.svelte.ts";
import type { Entries, Node, Page, Part, Sheet } from "../types.ts";
import { unlike } from "./looks.ts";
import { acts, cap, emptyPage, fold, named, newPage, newPart, plain, removePage, removePart, renamePart, type Wish, type World } from "./wishes.ts";

class Shell {
  /** The panel "Make it yours". */
  yours = $state(false);
  /** Minna's own column is there, also in the window of a plugin that shows it. */
  column = $state(false);
  /** On a phone: the column lies over the page. */
  over = $state(false);
  /** The column shows what was found instead of pages and parts. */
  finding = $state(false);
  /** Ends the search. The words go with it. */
  leave() {
    if (app.dialog === "find") app.dialog = null;
    this.finding = false;
    this.words = "";
  }
  /** What is written in the search field. */
  words = $state("");
  /** The menu "Add", and beside what it adds. */
  adding = $state.raw<{ beside?: string; side?: Side } | null>(null);
  /** The name that a new space begins with. */
  space = "";
  /** The column has the open space's name at its top. A plugin's may not. */
  tells = $state(false);
  /** Minna's own window is shown. In a plugin's, `App.svelte` shows what one must know. */
  here = $state(false);
  /** What is chosen in "Let an agent help", and what is written there: it stays when the dialog is closed. */
  agent = $state<"tidy" | "questions" | "page" | "plugin">("tidy");
  wish = $state("");
  get phone() {
    return narrow.current;
  }
}
export const shell = new Shell();

/** Those of Minna's own commands that work whoever draws the window. All others are about the page and the column. */
const ANYWHERE = /^(undo|redo|find|settings|help|agent|look|space.*|new-space|this-space)$/;
/** Does it do anything here? A plugin may have the whole window, and then Minna's column and pages are there only if it shows them. */
export const works = (c: Entries["command"]) =>
  ANYWHERE.test(c.id) || ownerOf(get("piece", "shell")) === "minna" || ownerOf(c) !== "minna" || (c.id === "column" ? shell.column : !!document.querySelector("[data-leaf]"));

/** Is there a question to ask? undefined: not known yet, since the notes are still being read. */
export const asks = () => !!questions.all.length || (questions.ready && notes.status.phase === "ready" ? false : undefined);

/** What is neither a part nor a note, then what plugins have, also pages on the web. Those whose form is not there, or has no name, are left out.
 *  So is "Five questions" while there are none. Until that is known it is as it was the last time. */
export const asides = () =>
  [...new Set(["quiz", "night", "index", ...extra("form"), ...(showsPages() ? ["web"] : [])])].flatMap((id) => {
    const form = get("form", id);
    return form?.title && (id !== "quiz" || (asks() ?? app.remembered.asks)) ? { id, title: form.title, more: form.more, waits: () => answered("form", form, () => form.waits?.()) } : [];
  });

export const pages = () => app.arrangement.pages.filter((p) => !p.id.includes(":"));

const titles = $derived(notes.all.map((note) => ({ plain: plain(note.title), note })));
export function world(): World {
  const page = openPage();
  return {
    page,
    name: pageName(page),
    pages: pages(),
    parts: notes.parts,
    spaces: app.arrangement.spaces?.filter((s) => s.id !== app.arrangement.space),
    titles,
    look: app.arrangement.look,
    looks: list("look").map(({ id, title }) => ({ id, title })),
    asides: asides(),
    unasked: !!get("form", "quiz") && asks() === false,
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
/** Makes something of a word, once the core has said what it is about. undefined: it could not, and that has been said. */
async function made<T>(words: string, make: (words: string, w: World) => T) {
  try {
    const [about] = await core.gather([fold(words)]);
    return make(words, { ...world(), gather: () => about });
  } catch (e) {
    trouble(e);
  }
}
/** To the page, when what had the keyboard is gone. */
export async function toPage() {
  await tick();
  if (document.activeElement === document.body || document.activeElement?.closest("[inert]")) document.querySelector<HTMLElement>(".place")?.focus({ preventScroll: true });
}

/** Goes to a page from the column. The open one shows itself again, without the note that lies on it. */
export function visit(page: string) {
  shell.over = false;
  if (shell.finding) shell.leave();
  if (page === app.page) remember("open", null);
  else go(page);
}

// ------------------------------------------------------------------ changing

async function saveParts(what: string, parts: Part[]) {
  const saved = await notes.setParts(what, parts);
  if (!saved.ok) throw { code: "changed", message: "your parts were changed just now, so this was not done." };
}
/** What is new belongs to the open space. */
async function setParts(what: string, parts: Part[]) {
  const fresh = parts.flatMap((p) => (notes.part(p.id) ? [] : p.id));
  await saveParts(what, parts);
  change(what, (draft) => void spaceOf(draft)?.parts?.push(...fresh));
}

/** Does what was wished for, as one undo step. Gives whether it was done. If not, that has been said. */
export async function grant(wish: Wish): Promise<boolean> {
  shell.over = false;
  if (!acts(wish)) {
    say(wish.say);
    return false;
  }
  const { say: what, root, page, parts, edit, remove, run: command } = wish;
  if (command) {
    run(...command);
    void toPage();
    return true;
  }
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
    return false;
  }
  await toPage();
  // One without a name waits for it.
  if (page?.name === "New page") document.querySelector<HTMLInputElement>("#page-name")?.select();
  return true;
}

/** Makes a part about any word, or one with a `folder` of its own, or goes to the one there is. */
export async function makePart(words: string, folder = false) {
  const had = named(words, notes.parts);
  if (had) return go(`part:${had.id}`);
  const part = await made(words, newPart);
  if (part && folder) Object.assign(part, { about: "", form: "", why: "", folders: [part.title.replace(/[<>:"/\\|?*.]/g, " ").trim() || part.id] });
  if (part && (await grant({ say: `Making the part ${part.title}`, parts: [...notes.parts, part], go: `part:${part.id}` }))) say(`${part.title} is a part now.`, undoing);
}
/** A page for a word, with what is known about it unless it should be `empty`. */
export async function makePage(words: string, empty = !words) {
  const fresh = empty ? { page: emptyPage(cap(words) || undefined) } : await made(words, newPage);
  if (fresh) await grant({ say: `Making the page ${fresh.page.name}`, ...fresh });
}

/** Puts something on the open page, where the menu "Add" was opened for. The page itself knows what is there already. */
export const put = (what: string) => run("put", { what, ...spot() });
/** Where that was. It closes the menu at once, so that a second click does not add a second time. */
function spot() {
  const at = shell.adding;
  shell.adding = null;
  shell.over = false;
  return at;
}
/** Everything about a word, as a part made for it. */
export async function putWord(words: string) {
  const at = spot();
  const part = await made(words, newPart);
  if (!part) return;
  await together(`Adding ${part.title}`, async () => {
    await setParts(`Making the part ${part.title}`, [...notes.parts, part]);
    run("put", { what: `part:${part.id}`, ...at });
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
  if (isPart(id)) {
    // The column shows only some of them, and those that no space has last. The others stay where they are.
    const seen = [...new Set([...notes.here, notes.part(id.slice(5))!])];
    const next = order(seen, id.slice(5), to);
    return setParts("Moving a part", notes.parts.map((p) => (seen.includes(p) ? next.shift()! : p))).catch(trouble);
  }
  change("Moving a page", (draft) => {
    const made = draft.pages.filter((p) => !p.id.includes(":"));
    draft.pages = [...order(made, id, to), ...draft.pages.filter((p) => p.id.includes(":"))];
  });
}
export function rename(id: string, name: string) {
  const title = name.trim();
  if (!title) return;
  if (isPart(id)) {
    const part = notes.part(id.slice(5));
    return part && grant(renamePart(part, title, world()));
  }
  change(`The name ${title}`, (draft) => draft.pages.forEach((p) => p.id === id && (p.name = title)));
}
export function duplicate(page: Page) {
  const id = uid();
  const name = page.id.includes(":") ? pageName(page) : `${page.name}, copy`;
  const root = page.root && copy(page.root, uid);
  // The layouts keep places by leaf id in `data`, so the ids are changed there too.
  const fresh = leaves(root).map((l) => l.id);
  const data = leaves(page.root).reduce((json, l, i) => json.replaceAll(`"${l.id}"`, `"${fresh[i]}"`), JSON.stringify(page.data ?? {}));
  change(`Copying ${pageName(page)}`, (draft) => void draft.pages.push({ id, name, layout: page.layout, root, data: JSON.parse(data) }));
  go(id);
}
/** Says so afterwards, when something was removed. */
export async function remove(what: Page | Part) {
  if (offers.get(what.id)) return run("decline-page");
  const page = "root" in what;
  const name = page ? what.name : what.title;
  const wish = page ? removePage(what, world()) : removePart(what, world());
  if (acts(wish)) wish.say = `Removing ${name}`;
  if (await grant(wish)) say(`${name} is removed${page ? "" : ", with its sheets"}. Your notes are untouched.`, undoing);
}

// ------------------------------------------------------------------ spaces

/** What is being written is saved from now on, and nobody waits for it: it knows where it was written. */
export async function toSpace(id: string) {
  void settled();
  shell.over = false;
  shell.adding = app.dialog = null;
  shell.leave();
  await fading(() => {
    enter(id);
    if (app.page.startsWith("part:") && !notes.part(app.page.slice(5))) go("today"); // removed since
  });
  await toPage();
}
/** One space fades into the other, with its colours and all. */
async function fading(run: () => void) {
  const both = () => (run(), tick());
  if (calm.current || !document.startViewTransition) return both();
  const { ready, updateCallbackDone } = document.startViewTransition(both);
  ready.catch(() => {}); // the next one came before it was done
  await updateCallbackDone;
}
/** With a page of its own, where its parts lie as on the first day. `own`: and a new part, about its name. */
export async function makeSpace(name: string, parts: Part[], own = false) {
  const [id, what] = [uid(), `Making the space ${name}`];
  await settled();
  const fresh = own && (await made(name, newPart));
  if (fresh) parts = [fresh, ...parts];
  const make = () =>
    change(what, (draft) => {
      draft.space ??= FIRST;
      const spaces = (draft.spaces ??= [{ id: FIRST, name: "My notes" }]);
      for (const s of spaces) s.parts ??= notes.parts.flatMap((p) => (p.id === (fresh && fresh.id) ? [] : p.id)); // the only one had them all
      const [page] = first(parts).pages as [Page];
      const look = { ...unlike([draft.look, ...spaces.flatMap((s) => s.look ?? [])]), size: draft.look.size };
      spaces.push({ id, name, parts: parts.map((p) => p.id), pages: [{ ...page, id: `today-${id}`, root: page.root && copy(page.root, uid) }], look });
      turnTo(draft, id);
    });
  try {
    await together(what, async () => {
      if (fresh) await saveParts(what, [...notes.parts, fresh]);
      await fading(make);
    });
  } catch (e) {
    return trouble(e);
  }
  shell.over = false;
  await toPage();
  say(`${name} is a space now.`, undoing);
}
export const nameSpace = (name: string) => name.trim() && change(`The name ${name.trim()}`, (draft) => void (spaceOf(draft)!.name = name.trim()));
export const moveSpace = (by: number) =>
  change("Moving a space", ({ spaces, space }) => {
    const at = spaces!.findIndex((s) => s.id === space);
    spaces!.splice(at + by, 0, ...spaces!.splice(at, 1));
  });
/** The open one. The last one stays. */
export async function removeSpace() {
  const { name, id } = spaceOf(app.arrangement)!;
  await settled();
  await fading(() =>
    change(`Removing the space ${name}`, (draft) => {
      const at = draft.spaces!.findIndex((s) => s.id === id);
      const next = draft.spaces![at - 1] ?? draft.spaces![1];
      if (!next) return;
      turnTo(draft, next.id);
      draft.spaces!.splice(at, 1);
      if (draft.spaces!.length < 2) delete next.parts; // and has them all again
    }),
  );
  await toPage();
  say(`${name} is removed. Your notes and parts are untouched.`, undoing);
}
/** Puts a part in the open space, or takes it out. */
export function hold({ id, title }: Part) {
  const { name, parts } = spaceOf(app.arrangement)!;
  const had = parts!.includes(id);
  change(had ? `Taking ${title} out of ${name}` : `Putting ${title} in ${name}`, (draft) => {
    const now = spaceOf(draft)!;
    now.parts = had ? now.parts!.filter((p) => p !== id) : [...now.parts!, id];
  });
  void toPage();
}
