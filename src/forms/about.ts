import { notes } from "../notes.svelte.ts";
import { run } from "../registry.svelte.ts";
import { app, choose } from "../state.svelte.ts";
import type { Note, Sheet } from "../types.ts";

/** The notes of a sheet, all of them if it has no part. With "Only these", those that belong to what is chosen. */
export function notesOf(sheet: Sheet): Note[] {
  const all = sheet.part ? notes.of(sheet.part) : notes.all;
  if (!app.pick?.only || app.pick.from === sheet.id) return all;
  const some = all.filter(picked);
  return some.length ? some : all;
}
export const picked = (note: Note) => !!app.pick?.notes.includes(note.id);
/** What belongs to the chosen thing comes first where there is no room for all. */
export const lift = (list: Note[]) => (app.pick ? [...list.filter(picked), ...list.filter((n) => !picked(n))] : list);

/** For a button about a note: `<button data-note={note.id} onclick={open}>`. */
export const open = (e: MouseEvent) => run("open", (e.currentTarget as HTMLElement).dataset.note);
export const ids = (list: { id: string }[]) => list.map((x) => x.id);
export const placed = (note: Note) => note.folder !== "inbox";
export const folderOf = (note: Note) => (placed(note) ? note.folder.split("/").pop() || "Notes" : "Not placed yet");

/** Everything from some days: what was written, what the days led to, and the news about that. */
export function chooseDays(label: string, from: string, till: string, sheet: Sheet) {
  const then = notes.all.filter((n) => placed(n) && n.date >= from && n.date <= till);
  const led = then.filter((n) => n.kind === "day").flatMap((n) => notes.links(n.id).filter((x) => x.kind !== "day"));
  const news = [...then, ...led].flatMap((n) => notes.links(n.id).filter((x) => x.kind === "news"));
  choose({ label, notes: [...new Set([...then, ...led, ...news].map((n) => n.id))], from: sheet.id });
}
export const chooseNote = (note: Note, sheet: Sheet) => choose({ label: note.title, notes: [note.id, ...notes.links(note.id).map((n) => n.id)], from: sheet.id });
