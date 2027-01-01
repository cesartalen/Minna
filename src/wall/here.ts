import { tick } from "svelte";
import { watch } from "../registry.svelte.ts";
import { allPages, app, change, openPage, say, settled } from "../state.svelte.ts";
import type { Arrangement, Json, Sheet } from "../types.ts";
import { recovered, Writing } from "../write/writing.svelte.ts";
import { narrow } from "../page/open.svelte.ts";
import { leaves } from "../page/tree.ts";

/** What is being written straight on the wall, by its sheet's id. It is still there after a look at another page. */
export const here = new Map<string, Writing>();
/** The step that made room for it. */
export const WRITING = "Writing on the wall";
/** The one begun last since Minna was opened. It takes the focus, and what is only found again does not. */
let begun = "";
export const isNew = (id: string) => begun === id;
const sheets = (a: Arrangement): Sheet[] => allPages(a).flatMap((p) => leaves(p.root)).flatMap((l) => l.tabs).filter((s) => s.form === "here");

/** Goes on with a text in a sheet, and writes down there which note it has become, whatever page is open then. */
export function take(id: string, w: Writing) {
  here.set(id, w);
  const stop = watch(() => w.id, (note) => {
    if (!note) return;
    queueMicrotask(() => stop());
    change("", (draft) => sheets(draft).forEach((s) => s.id === id && (s.data = { note } as Json)));
  });
  return w;
}
/** Ends the writing in a sheet, by the sheet's id. */
export const dones = new Map<string, () => void>();
/** Those that are being ended just now. */
export const ends = new Set<Promise<void>>();
/** When what was typed is a step, and what was begun on the wall is a note there, so that what is done next is the last step. */
export async function ready() {
  await settled();
  await Promise.all(ends);
  await tick();
}
export const begin = (id: string) => take((begun = id), new Writing(null, { text: "" }, id));
/** What was being written when Minna was closed finds its sheet also when another page is open. */
export async function start() {
  // A phone shows such a page one sheet at a time, and there is nowhere to put something.
  addEventListener("paste", (e) => {
    const on = e.target as HTMLElement;
    if (narrow.current && openPage().layout === "free" && !e.defaultPrevented && !on.isContentEditable && !on.closest("input, textarea")) say("Nothing can be pasted here in a narrow window.");
  });
  await new Promise((ok) => setTimeout(ok)); // the texts are taken up first
  for (const { id } of sheets(app.arrangement)) void recovered(id)?.then((w) => !w.gone && !here.has(id) && take(id, w));
}
