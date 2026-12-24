import { core, type Found, type Note } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { trouble } from "../state.svelte.ts";

export interface Answer extends Found {
  /** What was asked. */
  words: string;
  /** Notes that a longer text, or one that nothing matched, may belong with. */
  may: Note[];
}
/** Searches while somebody writes. The last answer stays until the next one comes, and a late one is dropped. */
export function finder(words: () => string) {
  let answer = $state.raw<Answer | null>(null);
  let failed = $state("");
  $effect(() => {
    const asked = words().trim();
    void notes.all; // what is new may belong here too
    if (!asked) {
      answer = null;
      return;
    }
    let late = false;
    const timer = setTimeout(async () => {
      try {
        const found = await core.search(asked);
        const long = !found.hits.length || asked.split(/\s+/).length > 3;
        const may = long && !late ? await core.related(asked, 3) : [];
        const had = new Set(found.hits.slice(0, 8).map((h) => h.note));
        if (late) return;
        failed = "";
        answer = { ...found, words: asked, may: may.flatMap((id) => (had.has(id) ? [] : (notes.get(id) ?? []))) };
      } catch (e) {
        if (late) return;
        failed = asked;
        trouble(e);
      }
    }, 30);
    return () => {
      late = true;
      clearTimeout(timer);
    };
  });
  return {
    get answer() {
      return answer;
    },
    /** The words of a search that did not work. */
    get failed() {
      return failed;
    },
  };
}
