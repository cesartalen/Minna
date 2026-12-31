import { core, type CoreError } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { say } from "../state.svelte.ts";
import { isPicture, seen } from "../ui.ts";
import type { Note, NoteId } from "../types.ts";

const last = (id: string) => id.slice(id.lastIndexOf("/") + 1).toLowerCase();
let known: Note[] | undefined;
let names = new Map<string, NoteId>();
/** The note that [[link]] leads to: by its place in the folder, its file name or its title. */
export function find(link: string): NoteId | undefined {
  const name = link.split(/[#|]/)[0]!.trim();
  if (known !== notes.all) {
    known = notes.all;
    // The newest wins, and a file name wins over a title.
    names = new Map([...known.map((n) => [n.title.toLowerCase(), n.id] as const).reverse(), ...known.map((n) => [last(n.id), n.id] as const).reverse()]);
  }
  return notes.get(name)?.id ?? names.get(last(name));
}

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
/** Notes whose title has all these words, or parts of words, those of the open space first, but not the one that is written in. An address is no title. */
export function titled(words: string, not?: NoteId | null) {
  if (/^\S+[.:/]\S+$/.test(words)) return [];
  const some = fold(words).split(/\s+/).filter(Boolean);
  const at = (n: Note) => ` ${fold(n.title)}`;
  const all = notes.all.filter((n) => n.id !== not && some.every((w) => at(n).includes(w)));
  const near = (n: Note) => { const part = notes.partOf(n); return notes.here === notes.parts || !part || notes.here.includes(part); };
  const first = (n: Note) => (near(n) ? 0 : 3) + (at(n).startsWith(` ${some.join(" ")}`) ? 0 : some.every((w) => at(n).includes(` ${w}`)) ? 1 : 2);
  return all.sort((a, b) => first(a) - first(b)).slice(0, 6);
}
/** How a link to a note is written: by the name of its file, or by its place if another has that name. Not by its title, which the core does
 *  not look for, and which may become another. */
export function nameOf({ id }: Note) {
  const name = id.split("/").pop()!;
  return find(name) === id && !notes.all.some((n) => n.id !== id && last(n.id) === last(id)) ? name : id;
}

/** Where ![[name]] or ![](name) leads. */
export const target = (written: string) =>
  (/^!\[\[([^\]|]+)/.exec(written)?.[1] ?? /\]\(\s*(?:<([^>]*)>|([^\s)]+))/.exec(written)?.slice(1).find(Boolean) ?? "")
    .replace(/(%[\da-f]{2})+/gi, (s) => { try { return decodeURIComponent(s); } catch { return s; } });

interface Wanted { note: NoteId; link: string; img: HTMLImageElement }
let wanted: Wanted[] = [];
const shown = new Set<Wanted>();
/** Shows a picture of the folder. Those asked for in the same moment are fetched together. */
export function picture(note: NoteId, written: string, img: HTMLImageElement) {
  const link = target(written);
  if (!link || /^[a-z]+:/i.test(link)) return; // nothing is fetched from the web
  if (wanted.push({ note, link, img }) === 1) queueMicrotask(show);
}
// A picture that is another now is drawn anew.
core.on("changed", ({ files }) => {
  if (files.some(isPicture) && shown.size && wanted.push(...shown) === shown.size) queueMicrotask(show);
});
async function show() {
  const some = wanted;
  wanted = [];
  const got = await core.pictures(some.map(({ note, link }) => ({ note, link }))).catch(() => null);
  if (!got) return; // its name is shown instead, or what was there
  for (const one of some) shown.add(one);
  for (const one of shown) if (!one.img.isConnected) shown.delete(one);
  some.forEach(({ img }, i) => {
    img.hidden = !got[i];
    if (!got[i]) return;
    img.onload = seen;
    img.src = got[i]!;
    img.classList.toggle("drawing", got[i]!.startsWith("data:image/svg"));
  });
}
/** Keeps a picture beside the note, and gives how it is written. */
export async function addPicture(note: NoteId, picture: File) {
  const kept = await keepPicture(note, picture);
  return kept && `![${kept.title}](${encodeURI(kept.picture)})`;
}
/** Without a note it is kept at the top of the folder. One at a time, since each is in memory several times meanwhile. */
export async function keepPicture(note: NoteId, picture: File) {
  try {
    // Before any of it is read: it may be a film.
    if (!/^image\/(png|jpeg|gif|webp)$/.test(picture.type)) throw { code: "name" };
    if (picture.size > 10 << 20) throw { code: "big" };
    const name = picture.name.replace(/\.\w+$/, "").replace(/[[\]\n]/g, " ");
    return { picture: await core.savePicture(note, new Uint8Array(await picture.arrayBuffer())), title: name === "image" ? "" : name };
  } catch (e) {
    const { code } = (e ?? {}) as Partial<CoreError>;
    say(code === "big" ? "That picture is too large. The most is 10 MB." : code === "name" ? "Only png, jpg, gif and webp pictures can be kept." : "That picture could not be saved. Try again in a moment.");
  }
}
