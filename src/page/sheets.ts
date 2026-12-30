import { notes } from "../notes.svelte.ts";
import { answered } from "../plugins.svelte.ts";
import { get, ownerOf } from "../registry.svelte.ts";
import { app, openPage, zoom } from "../state.svelte.ts";
import type { Entries, Leaf, Page, Pick, Sheet } from "../types.ts";
import { web } from "../write/html.ts";
import { leaves, shown, type Least } from "./tree.ts";

type Form = Entries["form"];
const formNamed = (id?: string) => (id ? get("form", id) : undefined);
export const partOf = (sheet: Sheet) => (sheet.part ? notes.part(sheet.part) : undefined);
/** The part that a new note belongs in: the page's, if there is just one and it has a folder. */
export function openPart() {
  const [one, more] = leaves(openPage().root).flatMap((l) => l.tabs);
  const part = one && !more ? partOf(one) : undefined;
  return part?.folders[0] && !part.folders.includes("*") ? part : undefined;
}

/** Whether a form has enough of a part to be worth showing. */
export const fits = (form: Form, part: string) => answered("form", form, () => form.fits?.(notes.of(part)) ?? true) ?? false;
/** The form a sheet is shown in: its own, else its part's, else a list. One that is gone or has too little to show is passed over. */
export const formOf = (sheet: Sheet): Form | undefined =>
  [formNamed(sheet.form), formNamed(partOf(sheet)?.form)].find((form) => form && (!sheet.part || fits(form, sheet.part))) ?? formNamed("list");

/** A plugin shows pages on the web in Minna's own form for an address, which itself is only a card with a link. */
export const showsPages = () => ![undefined, "minna"].includes(ownerOf(formNamed("web")));
/** What to put on a page for an address that is written somewhere, if such a plugin is on, and what the site is called. */
export function pageAt(words: string) {
  const address = showsPages() && web(words.trim().replace(/^www\./i, "https://$&"));
  return address ? { what: JSON.stringify({ form: "web", data: { address } }), site: new URL(address).host.replace(/^www\./, "") } : undefined;
}

/** What it is called in its `data`. A page on the web without a title is its address. */
function own({ data }: Sheet) {
  const { title, address } = (data ?? {}) as { title?: string; address?: string };
  // Nor what stands before an @ in an address, which hides where it leads.
  return [title, address].find((x) => x && typeof x === "string")?.replace(/^https?:[\\/]+([^\\/?#]*@)?(www\.)?|\/$/gi, "");
}
export const nameOf = (sheet: Sheet): string =>
  own(sheet) ||
  partOf(sheet)?.title ||
  (sheet.note && notes.get(sheet.note)?.title) ||
  (sheet.form === "file" && sheet.note?.split("/").pop()) ||
  (sheet.query && `“${sheet.query}”`) ||
  (sheet.note ? "A note" : sheet.part ? "A part that is gone" : (formNamed(sheet.form)?.title ?? "A sheet"));
/** A part's own page has the part's name, whatever else has been put on it. */
export function pageName(page: Page): string {
  const [kind, id = ""] = page.id.split(":");
  if (kind === "part") return notes.part(id)?.title ?? "A part that is gone";
  return page.name || (formNamed(id)?.title ?? "This page");
}

/** How high a heading is: `--head` in `App.svelte`. */
export const head = () => [38, 42, 48][app.look.dense]!;
export const least: Least = (leaf) => {
  const [w, h] = formOf(shown(leaf))?.least ?? [260, 200];
  const { dense, size } = app.look;
  const by = [0.94, 1, 1.12][dense]! * [0.95, 1, 1.08, 1.16][size]!;
  return [w * by, h * by];
};
/** A note begun on the wall. */
export const NOTE: [w: number, h: number] = [400, 340];
/** How large a sheet is at first where it may have any size. */
export function roomy(leaf: Leaf): [w: number, h: number] {
  const [w, h] = least(leaf);
  return [Math.max(shown(leaf).note ? 460 : 400, Math.round(w)), Math.max(shown(leaf).note ? 520 : 320, Math.round(h))];
}
/** A note made from words in another sheet is as high as they need, from that of a note begun on the wall to that of any other. */
export function sized(leaf: Leaf): [w: number, h: number] {
  const [w, h] = roomy(leaf);
  const note = notes.get(shown(leaf).note ?? "");
  // About seven words in a line, below its name and above where they are from.
  return note ? [Math.min(w, NOTE[0]), Math.max(NOTE[1], Math.min(h, Math.round((230 + Math.ceil(note.words / 7) * 29) * zoom())))] : [w, h];
}
/** Which of its form's sizes a sheet has. -1: the form does not say. */
export const sizeOf = (sheet: Sheet, w: number, h: number) => (formOf(sheet)?.sizes ?? []).findLastIndex(([, x, y]) => w >= x && h - head() >= y);

/** A colour of its own for any sheet. White is the default, so a page stays calm until somebody wants otherwise. */
export const hues = { Sun: 92, Peach: 55, Rose: 12, Lilac: 312, Sky: 245, Sea: 195, Leaf: 140 };
/** The parts are neighbours of the hue that everything has, on both sides of it. */
const PAINT = [0, 40, -40, 80, -80, 20, -20];
export function hueOf(sheet: Sheet): number | null {
  if (sheet.hue !== undefined || !sheet.part || !app.look.paint) return sheet.hue ?? null;
  const i = notes.parts.findIndex((p) => p.id === sheet.part);
  return i < 0 ? null : (app.look.hue + 360 + PAINT[i % 7]!) % 360;
}

/** A part made from the chosen word is that word: marking everything in it would say nothing. */
export const itself = (sheet: Sheet, pick: Pick) => !!pick.word && partOf(sheet)?.about.toLowerCase() === pick.word.toLowerCase();
/** Which of the chosen notes belong to a sheet. undefined: only its form can know. */
export function belonging(sheet: Sheet, pick: Pick): string[] | undefined {
  if (sheet.note) return pick.notes.filter((id) => id === sheet.note);
  if (!sheet.part) return;
  const own = new Set(notes.of(sheet.part).map((n) => n.id));
  return pick.notes.filter((id) => own.has(id));
}
