import { type Snippet, tick, untrack } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import type { Json, NoteId } from "../core.ts";
import { files, place } from "../files/files.svelte.ts";
import { notes } from "../notes.svelte.ts";
import { run } from "../registry.svelte.ts";
import { app, changePage, choose, leaf, openPage, remember, say, uid } from "../state.svelte.ts";
import type { Leaf, Sheet } from "../types.ts";
import { least, nameOf, pageName } from "./sheets.ts";
import * as tree from "./tree.ts";
import type { Rect, Side } from "./tree.ts";

/**
 * What lies open on a page. Reading never rearranges the page itself: a note lies beside it, or one of its sheets fills it.
 * Kept in `app.remembered.open`, without undo.
 */
export interface Open {
  page: string;
  /** The sheet that fills the page. */
  fill?: string;
  /** The note beside the page. */
  beside?: Leaf;
  /** It covers all of the page. */
  wide?: boolean;
  /** The notes read before it, for Back. */
  trail?: NoteId[];
}
export function opened(): Open {
  const open = app.remembered.open as unknown as Open | undefined;
  const { id, root } = openPage();
  if (open?.page !== id) return { page: id };
  // It may have been undone, or taken away from elsewhere.
  return open.fill && !tree.find(root, open.fill) ? { ...open, fill: undefined } : open;
}
export function set(open: Partial<Open>) {
  stage.atOnce = true;
  void tick().then(() => (stage.atOnce = false));
  const next = { ...opened(), ...open };
  remember("open", next.beside ? (next as unknown as Json) : next.fill ? { page: next.page, fill: next.fill } : null);
}

class Stage {
  /** The room the tidy page has. */
  size = $state.raw<[w: number, h: number]>([1000, 700]);
  /** The leaf that has just been put down or asked for, which flashes. */
  flash = $state.raw<string | null>(null);
  /** The sheets with something in them that belongs to what is chosen, by leaf id. Told by the sheets themselves. */
  answering = $state.raw<string[]>([]);
  /** The place in the bar for the form and the menu of a page that is one sheet. A bar that has it also shows the `choices`. */
  bar = $state.raw<HTMLElement | null>(null);
  /** On a phone: what can be done with the sheet in view, for the menu in the bar. */
  choices = $state.raw<Snippet<[close: () => void]> | null>(null);
  /** The leaf that was put down while somebody reads something else: a wall does not go to it. */
  still = "";
  /** Where in a note one is to read, until it shows: "Heating" of "The house/Boiler#Heating". */
  place = $state.raw<{ note: NoteId; place: string } | null>(null);
  /** A note opens or closes, and every sheet is set anew in the same frame. */
  atOnce = false;
}
export const stage = new Stage();
export function answers(id: string, does: boolean) {
  const others = untrack(() => stage.answering).filter((x) => x !== id);
  if (does !== untrack(() => stage.answering).includes(id)) stage.answering = does ? [...others, id] : others;
}

/** A phone, where one sheet shows at a time. */
export const narrow = new MediaQuery("max-width: 760px");
export const calm = new MediaQuery("prefers-reduced-motion: reduce");
/** The sheet of a leaf. While one fades away in one place and comes in another there are two, and it is the one that comes. */
export function frame(id: string) {
  const all = [...document.querySelectorAll<HTMLElement>(`[data-leaf="${CSS.escape(id)}"]`)];
  return all.find((e) => !e.closest("[inert]")) ?? all[0] ?? null;
}
/** Goes to a sheet, which has to be seen: what fills or covers the page makes way, unless it is `rather`. */
export async function focus(id: string | undefined, rather?: string) {
  await tick();
  if (id && frame(id)?.closest("[inert]")) {
    if (rather) return void focus(rather);
    remember("open", null);
    await tick();
  }
  if (id) frame(id)?.querySelector<HTMLElement>("[data-drag]")?.focus({ preventScroll: true });
}
export function flash(id: string) {
  stage.flash = null;
  requestAnimationFrame(() => (stage.flash = id));
}

// ------------------------------------------------------------------ a note beside the page

/** How much of a page this wide a note beside it takes. */
export const besideWidth = (w: number) => (w < 660 ? w : Math.round(Math.max(340, Math.min(620, w * 0.42))));

/** Where the keyboard was before the note, so that it can go back there. */
let origin: { element: Element | null; note: NoteId } | undefined;

/** One has its ending in its name, so it is not taken for a note. */
const reading = (note: NoteId, at?: string): Sheet => ({ id: uid(), form: notes.get(note) ? "note" : "file", note, ...(at && { data: { place: at } }) });
export function openNote(id: NoteId) {
  const [found, heading] = notes.at(id);
  const note = found ?? files.get(id);
  if (!note) return;
  stage.place = heading ? { note: note.id, place: heading } : null;
  const at = note.id === id || found ? undefined : place(id);
  const { beside, trail = [] } = opened();
  const before = beside && tree.shown(beside).note;
  const is = (s: Sheet) => s.note === note.id && /^(note|file)$/.test(s.form ?? "");
  const there = tree.leaves(openPage().root).find((l) => l.tabs.some(is));
  if (there && !(narrow.current && before)) {
    show(there, there.tabs.findIndex(is));
    void focus(there.id);
    return flash(there.id);
  }
  if (before === note.id && !at) return void focus(beside!.id);
  if (!beside) origin = { element: document.activeElement, note: note.id };
  // The same leaf, so that the sheet stays and only what is in it changes.
  const next: Leaf = { ...(beside ?? leaf()), tabs: [reading(note.id, at)] };
  set({ beside: next, trail: before && before !== note.id ? [...trail, before] : trail });
  void focus(next.id);
}
export function closeNote() {
  if (!opened().beside) return;
  set({ beside: undefined });
  void tick().then(() => {
    const { element, note } = origin ?? {};
    const back = element?.isConnected ? element : note && document.querySelector(`[data-note="${CSS.escape(note)}"]`);
    if (back) (back as HTMLElement).focus({ preventScroll: true });
    else void focus(tree.leaves(openPage().root)[0]?.id);
  });
}
/** One step back: to the note before, away from the note, from the sheet that fills the page, or from what is chosen. */
export function back() {
  // A menu that is open is what is nearest.
  const menu = document.querySelector<HTMLElement>("[popover=auto]:popover-open");
  if (menu) return menu.hidePopover();
  const { beside, trail, fill } = opened();
  const before = trail?.at(-1);
  if (beside && before) {
    set({ beside: { ...beside, tabs: [reading(before)] }, trail: trail!.slice(0, -1) });
    void focus(beside.id);
  } else if (beside) closeNote();
  else if (fill) unfill();
  else choose(null);
}
/** The note beside the page becomes part of it, just where it is. */
export function keepNote() {
  const { beside } = opened();
  if (!beside) return;
  const share = Math.max(0.25, Math.min(0.5, (frame(beside.id)?.offsetWidth ?? 420) / stage.size[0]));
  remember("open", null);
  changePage(`Keeping ${nameOf(tree.shown(beside))}`, (p) => void (p.root = p.root ? tree.neat({ t: "row", size: [1 - share, share], kids: [p.root, beside] }) : beside));
  say(`${nameOf(tree.shown(beside))} stays on ${pageName(openPage())}.`, undoing);
  void focus(beside.id);
}
export const undoing = { title: "Undo", run: () => run("undo") };

// ------------------------------------------------------------------ one sheet

/** The leaf the keyboard is in, for commands that come without one. */
export const here = () => document.activeElement?.closest<HTMLElement>("[data-leaf]")?.dataset.leaf;

export function fill(id = here()) {
  const open = opened();
  const { root } = openPage();
  if (id && id === open.beside?.id) return set({ wide: !open.wide });
  if (open.fill && (!id || id === open.fill)) return unfill();
  id ??= tree.leaves(root)[0]?.id;
  if (!id || (root?.t === "leaf" && openPage().layout === "tidy")) return;
  set({ fill: id });
  void focus(id);
}
function unfill() {
  const { fill } = opened();
  set({ fill: undefined });
  void focus(fill);
}
/** Which of several sheets in one place shows. */
export const show = (l: Leaf, on: number) => changePage("", (p) => tree.leaves(p.root).forEach((x) => x.id === l.id && (x.on = on)));

/** Takes the sheet that shows off the page. */
export function close(l: Leaf) {
  if (l.id === opened().beside?.id) return closeNote();
  const sheet = tree.shown(l);
  const beside = (["left", "right", "top", "bottom"] as const).map((side) => tree.next(places(), l.id, side)).find(Boolean);
  if (opened().fill === l.id && l.tabs.length < 2) unfill();
  changePage(`Taking away ${nameOf(sheet)}`, (p) => void (p.root = tree.drop(p.root, sheet.id)));
  say(`${nameOf(sheet)} is off this page.`, undoing);
  void focus(l.tabs.length > 1 ? l.id : beside, opened().beside?.id); // a note that is read beside the page stays
}
export const change = (what: string, sheet: Sheet, edit: (sheet: Sheet) => void) =>
  changePage(`${what} ${nameOf(sheet)}`, (p) => tree.leaves(p.root).flatMap((l) => l.tabs).forEach((s) => s.id === sheet.id && edit(s)));

// ------------------------------------------------------------------ putting things on the page

/** "part:italian", "note:<id>", "file:<path>", "find:<words>", "form:night", or a sheet of any kind as JSON. undefined: nothing that can be put on a page. */
export function sheetOf(what: string): Sheet | undefined {
  if (what.startsWith("{")) return { ...JSON.parse(what), id: uid() };
  const [, kind, ref = ""] = /^(\w+):(.*)$/s.exec(what) ?? [];
  if (kind === "part") return { id: uid(), part: ref };
  if (kind === "note" || kind === "file") return { id: uid(), form: kind, note: ref };
  if (kind === "find") return { id: uid(), form: "find", query: ref };
  if (kind === "form") return { id: uid(), form: ref };
}
/** Where the page has the same thing already. It is never put twice by accident: asking for it again moves it. */
export function already(sheet: Sheet) {
  const key = (s: Sheet) => JSON.stringify([s.part ?? s.form, s.note, s.query, s.data]);
  for (const l of tree.leaves(openPage().root)) for (const s of l.tabs) if (key(s) === key(sheet)) return { leaf: l, sheet: s };
}
/** `still`: whoever reads something goes on with that, and neither the wall nor the focus moves to the new sheet. */
export interface Put { what: string; beside?: string; side?: Side; still?: boolean }
export function put(arg: string | Put) {
  const { what, beside, side, still } = typeof arg === "string" ? ({ what: arg } as Put) : arg;
  const sheet = sheetOf(what);
  if (!sheet) return;
  const had = already(sheet);
  if (opened().fill && !still) unfill();
  if (had && (!side || had.leaf.id === beside)) {
    stage.still = "";
    show(had.leaf, had.leaf.tabs.indexOf(had.sheet));
    void focus(had.leaf.id);
    return flash(had.leaf.id);
  }
  const alone = had?.leaf.tabs.length === 1;
  const goes = alone ? had!.leaf : leaf(had?.sheet ?? sheet);
  if (still) stage.still = goes.id;
  changePage(`${had ? "Moving" : "Adding"} ${nameOf(sheet)}`, (p) => {
    const load = { root: goes, from: had?.leaf.id ?? null, sheet: had && !alone ? had.sheet.id : null };
    p.root = side ? tree.land(p.root, load, { id: beside, at: side }) : tree.bestSpot(p.root, goes, stage.size, beside, least);
  });
  flash(goes.id);
  if (!still) void focus(goes.id);
}

// ------------------------------------------------------------------ the keyboard

/** Where every sheet lies now, in any layout. */
export const places = (): Record<string, Rect> =>
  Object.fromEntries(
    tree.leaves(openPage().root).flatMap(({ id }) => {
      const r = frame(id)?.getBoundingClientRect();
      return r ? [[id, { x: r.x, y: r.y, w: r.width, h: r.height }]] : [];
    }),
  );
/** Rows and columns are changed only where they are seen: a wall keeps its own places, and must not lose the tidy page behind it. */
const tidy = () => openPage().layout === "tidy";
/** The place a step takes a sheet to, or null when it is there already. */
export const stepped = (id: string, side: Side) => {
  const { root } = openPage();
  if (!root || !tidy()) return null;
  // Where they lie in the page itself: one of them may fill it now, or some be only their headings.
  return tree.step(root, narrow.current ? places() : tree.layout(root, ...stage.size, least).at, id, side);
};
export function step(id: string, side: Side) {
  const to = stepped(id, side);
  const l = tree.find(openPage().root, id);
  if (!to || !l) return;
  changePage(`Moving ${nameOf(tree.shown(l))}`, (p) => void (p.root = to));
  void focus(id);
}
export function look(side: Side) {
  const id = here();
  const first = tree.leaves(openPage().root)[0]?.id;
  const beside = opened().beside?.id;
  if (!id) return void focus(first);
  if (id === beside) return void (side === "left" && focus(first));
  const seen = Object.fromEntries(Object.entries(places()).filter(([id]) => !frame(id)!.closest("[inert]")));
  void focus(tree.next(seen, id, side) ?? (side === "right" && beside ? beside : id));
}
export const even = () => tidy() && changePage("Making all the same size", (p) => void (p.root = tree.even(p.root)));
/** Wider, narrower, taller or lower. */
export function size(side: Side) {
  const id = here();
  const { root } = openPage();
  if (!id || !root || !tidy() || opened().fill || app.pick?.only) return;
  const found = tree.borderOf(root, tree.layout(root, ...stage.size, least).borders, id, side === "left" || side === "right" ? "x" : "y");
  if (!found) return;
  const by = (side === "right" || side === "bottom" ? 32 : -32) * found.way;
  changePage("Changing a size", (p) => void (p.root = tree.setBorder(root, found.b, found.b.px[0] + by)));
}
