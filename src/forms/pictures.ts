import { core } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { trouble } from "../state.svelte.ts";
import type { Note } from "../types.ts";

const kept = new Map<string, Promise<string | null>>();
let wanted: { note: string; link: string; key: string; answer: (address: string | null) => void }[] = [];

async function fetch() {
  const some = wanted;
  wanted = [];
  const got = await core.pictures(some.map(({ note, link }) => ({ note, link }))).catch((e) => (trouble(e), []));
  some.forEach((w, i) => {
    if (!got[i]) kept.delete(w.key); // asked for again the next time it is shown
    w.answer(got[i] ?? null);
  });
}

/** The first picture of a note as an address, or null. Those asked for in the same moment are fetched together. */
export function picture(note: Note): Promise<string | null> {
  const link = note.picture!.link;
  const key = `${note.id} ${note.head} ${notes.redrawn} ${link}`; // a changed note may have drawn it anew
  let address = kept.get(key);
  if (!address) {
    address = new Promise((answer) => {
      if (wanted.push({ note: note.id, link, key, answer }) === 1) queueMicrotask(fetch);
    });
    kept.set(key, address);
    if (kept.size > 100) kept.delete(kept.keys().next().value!);
  }
  return address;
}
/** Drawings take the colour of the look. Photographs keep their own. */
export const drawn = (address: string) => address.startsWith("data:image/svg");
