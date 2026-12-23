import { notes } from "../notes.svelte.ts";
import { get } from "../registry.svelte.ts";
import type { Entries, Sheet } from "../types.ts";

const formNamed = (id?: string) => (id ? get("form", id) : undefined);

/** The form a sheet is shown in: its own, else its part's, else a list. One that is gone or has too little to show is passed over. */
export function formOf(sheet: Sheet): Entries["form"] | undefined {
  const some = sheet.part ? notes.of(sheet.part) : [];
  const fits = (form?: Entries["form"]) => !!form && (!sheet.part || (form.fits?.(some) ?? true));
  return [formNamed(sheet.form), formNamed(notes.part(sheet.part ?? "")?.form)].find(fits) ?? formNamed("list");
}

export const nameOf = (sheet: Sheet): string =>
  (sheet.part && notes.part(sheet.part)?.title) ||
  (sheet.note && notes.get(sheet.note)?.title) ||
  (sheet.query && `“${sheet.query}”`) ||
  (sheet.note ? "A note" : (formNamed(sheet.form)?.title ?? ""));
