import { core, type File, type NoteId } from "../core.ts";
import { Fetched, listed, notes } from "../notes.svelte.ts";
import { get, list, watch } from "../registry.svelte.ts";
import { inTurn, trouble, where } from "../state.svelte.ts";
import { ending, shown } from "../ui.ts";
import { as, who } from "../who.ts";

/** Files that are neither notes nor pictures. A plugin that is on shows them, by their ending. */
const met = new Fetched<File[]>(async () => [await core.others()]);
/** What is after the "#", which the one that shows the file understands. */
export const place = (link: string) => /#([^#/]+)$/.exec(link)?.[1];
const last = (id: string) => id.slice(id.lastIndexOf("/") + 1).toLowerCase();

export const files = {
  /** By name. Only those that something shows now. */
  get all(): File[] {
    return list("file").length ? (met.get("") ?? []).filter((f) => get("file", ending(f.id))) : [];
  },
  /** False while they are fetched the first time. */
  get ready() {
    return !!met.get("");
  },
  /** By its path, or its name alone, also with a place in it: "Manual.pdf#page=3". Signs that end a link are written as "%5D" in one. */
  get(link: string): File | undefined {
    const id = link.toLowerCase();
    const found = files.all.find((f) => f.id.toLowerCase() === id) ?? files.all.find((f) => last(f.id) === last(id));
    const other = place(id) ? link.slice(0, link.lastIndexOf("#")) : link.replace(/%(?:25|23|7c|5b|5d)/gi, decodeURIComponent);
    return found || other === link ? found : files.get(other);
  },
  async read(id: NoteId) {
    const all = await core.readOther(id);
    const end = all.indexOf(10);
    return { mark: new TextDecoder().decode(all.subarray(0, end)), bytes: all.slice(end + 1) };
  },
  /** `mark`: of what it was made from. */
  save(id: NoteId, data: string | Uint8Array, mark = "") {
    const [by, at] = [who(), where()];
    return inTurn(async () => {
      const saved = await as(by, () => core.writeOther(id, mark, typeof data === "string" ? new TextEncoder().encode(data) : data));
      if (saved.ok) {
        listed(`Changing “${id.split("/").pop()}”`, saved.change, at, by);
        // Known at once, so that a new one can be opened. The core is asked again all the same, since others may have written too.
        const { length } = typeof data === "string" ? new TextEncoder().encode(data) : data;
        met.put("", [...(met.get("") ?? []).filter((f) => f.id !== id), { id, size: length, mark: saved.mark }]);
        met.stale();
      }
      return saved;
    });
  },
  /** To another name or folder, with the same ending. */
  async move(id: string, to: string) {
    await moved(id, to);
  },
  remove: (id: string) => moved(id),
  /** An empty one. */
  folder: (path: string) => core.newFolder(path),
};

function moved(id: string, to?: string) {
  const [by, at] = [who(), where()];
  return inTurn(async () => {
    const { change } = await as(by, () => core.moveOther(id, to));
    if (!change) return;
    listed(`${to === undefined ? "Removing" : last(id) === last(to) ? "Moving" : "Renaming"} “${id.split("/").pop()}”`, change, at, by);
    const low = id.toLowerCase();
    met.put("", (met.get("") ?? []).flatMap((f) => (f.id.toLowerCase() !== low ? f : to === undefined ? [] : { ...f, id: to })));
    met.stale();
  });
}

export function start() {
  const again = () => {
    met.stale();
    void files.all; // before somebody asks: who asks first gets what was known, and a link looks as if it led nowhere
  };
  core.on("changed", (c) => c.files.some((id) => shown.has(ending(id))) && again());
  watch(
    () => [notes.folder, ...list("file").map((f) => f.id)].join("\n"),
    () => {
      shown.clear();
      for (const { id } of list("file")) shown.add(id);
      if (notes.folder) core.showEndings().then(again, trouble);
    },
  );
}
