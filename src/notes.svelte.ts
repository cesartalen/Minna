import { core, type Change, type Changed, type Gathered, type Note, type NoteId, type Part, type Parts, type Question, type Saved, type Start, type Term, type Text } from "./core.ts";
import { app, backInTurn, inTurn, keep, renamed, spaceOf, step, trouble, where } from "./state.svelte.ts";
import { read, set } from "./front.ts";
import type { Deed } from "./types.ts";
import { isPicture } from "./ui.ts";
import { as, who, type Who } from "./who.ts";

/**
 * What is fetched when somebody first reads it. `get` gives undefined until it is here, and then all that read it run again.
 * Everything asked for in the same moment is fetched together. After `stale` the old value stays until the new one comes.
 */
export class Fetched<T> {
  #have = $state.raw(new Map<string, T>());
  #asked = new Map<string, symbol>();
  #wanted: string[] = [];
  #wait = 1000;
  #fetch: (keys: string[]) => Promise<T[]>;
  constructor(fetch: (keys: string[]) => Promise<T[]>) {
    this.#fetch = fetch;
  }
  get(key: string): T | undefined {
    if (!this.#asked.has(key)) {
      this.#asked.set(key, Symbol());
      if (this.#wanted.push(key) === 1) queueMicrotask(() => this.#ask());
    }
    return this.#have.get(key);
  }
  put(key: string, value: T) {
    this.#asked.set(key, Symbol());
    this.#have = new Map(this.#have).set(key, value);
  }
  stale(keys: string[] = [...this.#asked.keys()]) {
    for (const key of keys) this.#asked.delete(key);
    this.#have = new Map(this.#have);
  }
  async #ask() {
    const wanted = [...new Set(this.#wanted)]; // one that went stale in the same moment is there twice
    this.#wanted = [];
    for (let i = 0; i < wanted.length; i += 100) {
      const keys = wanted.slice(i, i + 100);
      const asked = keys.map((key) => this.#asked.get(key));
      try {
        const got = await this.#fetch(keys);
        // An answer that something newer has overtaken is dropped.
        const have = new Map(this.#have);
        keys.forEach((key, j) => asked[j] && this.#asked.get(key) === asked[j] && have.set(key, got[j]!));
        this.#have = have;
        this.#wait = 1000;
      } catch (e) {
        if (this.#wait === 1000) trouble(e); // said once, until it works again
        // Asked again, more and more seldom, by whatever still shows it.
        setTimeout(() => this.stale(keys.filter((key, j) => asked[j] && this.#asked.get(key) === asked[j])), (this.#wait *= 2) / 2);
      }
    }
  }
}
const one = <T>(fetch: () => Promise<T>) => new Fetched<T>(async () => [await fetch()]);

const texts = new Fetched<Text>(async (ids) => (await core.read(ids)).map((text, i) => text ?? { id: ids[i]!, head: 0, text: "" }));
const gathered = new Fetched<Gathered>((words) => core.gather(words));
const terms = one(async () => (await core.index()).list);
const asked = one(() => core.questions());
const outside = one(() => core.changes(0, "outside"));

/** A change in the core is one undo step. No id: nothing was new. `at`: where it was done, since one may have gone on before the disk was done. */
function changed(say: string, id: string, at: Place) {
  if (id && !app.steps.some((s) => s.changes?.includes(id))) step({ say, ...at, changes: [id] });
}
/** The same, but what a plugin does by itself is undone where it is listed. */
export const listed = (say: string, id: string, at: Place, by?: Who) => by?.listed || changed(say, id, at);
/** Set by `hooks`. `by`: the plugin that does it. */
export const hooked: {
  /** Nothing, or what to wait for. */
  before?(deed: Omit<Deed, "by">, by?: string): Promise<unknown> | undefined;
  saved?(kind: "save" | "make", id: NoteId, text: string, head: number, by?: string): void;
  /** `had`: the notes before it. */
  heard?(c: Changed, had: Map<NoteId, Note>): void;
} = {};
/** Is this change the last step, and all of it? Then it may be written on. */
function goesOn(id: string) {
  const { was, changes } = app.steps.at(-1) ?? {};
  return !app.undone.length && !was && changes?.length === 1 && changes[0] === id;
}

type Place = ReturnType<typeof where>;
const last = (id: NoteId) => id.split("/").pop();

/** The head after our own last save. */
const written = new Map<NoteId, number>();

/** What the page knows about the folder. The lists change by the core's events only. */
class Notes {
  #byId = $state.raw(new Map<NoteId, Note>());
  #parts = $state.raw<Parts>({ head: 0, list: [], bad: [] });
  /** Newest first. */
  all = $derived([...this.#byId.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)));
  #earlier = $derived(new Map(this.all.flatMap((n) => n.was.map((id) => [id, n]))));
  #into = $derived.by(() => {
    const into = new Map<NoteId, NoteId[]>();
    for (const n of this.all) for (const id of n.near) (into.get(id) ?? into.set(id, []).get(id)!).push(n.id);
    return into;
  });
  // Asked for many times in each frame while something is moved, so what a part has is worked out once.
  #within = $derived.by(() => {
    const within = new Map<Part, Note[]>(this.parts.map((p) => [p, []]));
    for (const n of this.all) within.get(this.partOf(n)!)?.push(n);
    return within;
  });
  #about = $derived.by(() => (void this.all, new WeakMap<Gathered, Note[]>()));
  /** null: none chosen yet. */
  folder = $state.raw<string | null>(null);
  status = $state.raw<Start["status"]>({ phase: "names", done: 0, total: 0 });
  unsaved = $state.raw<Start["unsaved"]>([]);
  /** What was being typed when the browser went down. `recover` takes it up. */
  drafts: Start["drafts"] = {};
  /** Notes that last from one day to another, oldest first. */
  landmarks = $derived(this.all.filter((n) => n.span).sort((a, b) => (a.span!.from < b.span!.from ? -1 : 1)));

  get parts() {
    return this.#parts.list;
  }
  #spaces = $derived(app.arrangement.spaces);
  #own = $derived(spaceOf(app.arrangement)?.parts);
  /** The parts of the open space, then those that no space has, such as one an agent has just made. */
  here = $derived.by(() => {
    const own = this.#own;
    if (!own) return this.parts;
    const kept = this.#spaces!.flatMap((s) => s.parts ?? []);
    return [...this.parts.filter((p) => own.includes(p.id)), ...this.parts.filter((p) => !kept.includes(p.id))];
  });
  get index(): Term[] {
    return terms.get("") ?? [];
  }
  /** False while the index is fetched the first time. */
  get indexed() {
    return terms.get("") !== undefined;
  }
  /** Also finds a note by an earlier id. */
  get = (id: NoteId): Note | undefined => this.#byId.get(id) ?? this.#earlier.get(id);
  /** The same, with a place in it: "The house/Boiler#Heating". There can be a "#" in both. */
  at(link: string): [note?: Note, place?: string] {
    const note = this.get(link);
    if (note) return [note];
    for (let i = link.lastIndexOf("#"); i > 0; i = link.lastIndexOf("#", i - 1)) {
      const note = this.get(link.slice(0, i));
      if (note) return [note, link.slice(i + 1)];
    }
    return [];
  }
  /** undefined while it is fetched, "" if there is none. */
  text = (id: NoteId): string | undefined => texts.get(id)?.text;
  /** It was read in another way. What has been heard of since is newer. */
  met = (id: NoteId, now: Text | null | undefined) => void (texts.get(id) ?? texts.put(id, now ?? { id, head: 0, text: "" }));
  gather = (about: string): Gathered | undefined => gathered.get(about);
  search = (query: string) => core.search(query);

  part = (id: string): Part | undefined => this.parts.find((p) => p.id === id);
  /** The part a note lies in: the one that names its folder, or the nearest folder above. */
  partOf = (note: Pick<Note, "folder">): Part | undefined => {
    for (let folder = note.folder; folder; folder = folder.slice(0, Math.max(0, folder.lastIndexOf("/")))) {
      const part = this.parts.find((p) => p.folders.includes(folder));
      if (part) return part;
    }
    return this.parts.find((p) => p.folders.includes("*"));
  };
  /** The notes of a part: by folder, newest first, or about its words, those with the words in the title first. */
  of = (id: string): Note[] => {
    const part = this.part(id);
    if (!part) return [];
    if (!part.about) return this.#within.get(part) ?? [];
    const about = gathered.get(part.about);
    if (!about) return [];
    if (!this.#about.has(about)) this.#about.set(about, [...about.core, ...about.rest].flatMap((id) => this.get(id) ?? []));
    return this.#about.get(about)!;
  };
  /** The notes it leads to, and those that lead to it. */
  links = (id: NoteId): Note[] => {
    const note = this.get(id);
    // Two of them may be one note, by its name now and by the one it had.
    return note ? [...new Set([...note.near, ...(this.#into.get(note.id) ?? [])].flatMap((x) => this.get(x) ?? []))] : [];
  };

  /**
   * `base` is the head of the text it was made from: by default the one `text` gave last. A conflict writes nothing.
   * `on` is the change of the sitting it belongs to, and `draft` as in the core.
   */
  save = (id: NoteId, text: string, base?: number, on = "", at = where(), say = `Writing in “${this.get(id)?.title ?? id}”`, draft?: string): Promise<Saved> => {
    const mine = written.get(id);
    const seen = texts.get(id)?.head;
    const by = who();
    return inTurn(async () => {
      // Our own save that was still on its way is no conflict, unless somebody says exactly what they had seen.
      base ??= written.get(id) !== mine ? written.get(id) : seen;
      base ??= (await core.read([id]))[0]?.head ?? 0;
      const saved = await as(by, () => core.write(id, base!, text, goesOn(on) ? on : undefined, draft));
      if (saved.ok) {
        written.set(id, saved.head);
        texts.put(id, { id, head: saved.head, text });
        listed(say, saved.change, at, by);
        if (saved.change) hooked.saved?.("save", id, text, saved.head, by?.id);
      }
      return saved;
    });
  };
  /**
   * `edit` gets the whole text and gives the new one, again if somebody else was first. Nothing, or the same: no change.
   * Whoever writes in the note keeps what they have written. A file of Minna's or a plugin's begins as "".
   */
  change = async (id: NoteId, edit: (text: string) => string | null | undefined, say?: string, at = where()): Promise<Saved> => {
    const by = who();
    for (let i = 0; i < 9; i++) {
      const to = this.get(id)?.id ?? id;
      const now = (await core.read([to]))[0] ?? (to.startsWith(".minna/") ? { id: to, head: 0, text: "" } : undefined);
      if (!now) throw { code: "missing", message: `there is no note “${id}”` };
      const text = edit(now.text);
      if (text == null || text === now.text) return { ...now, ok: true, change: "", seq: 0 };
      const saved = await as(by, () => this.save(now.id, text, now.head, "", at, say));
      if (saved.ok) return saved;
    }
    throw { code: "changed", message: `“${this.get(id)?.title ?? id}” is changed all the time, so this was not done. Try again.` };
  };
  /** All front matter with types and levels. undefined while the text is fetched. */
  properties = (id: NoteId) => {
    const text = this.text(this.get(id)?.id ?? id);
    return text === undefined ? undefined : read(text);
  };
  /** Changes one thing in the front matter. */
  set = (id: NoteId, key: string, value: Parameters<typeof set>[2], say?: string) => this.change(id, (text) => set(text, key, value), say);
  /** Not placed yet, so it goes to the inbox. */
  create = (text: string, folder = "inbox", at = where(), draft?: string) => this.#make(() => core.create(folder, text, draft), at);
  /** With this very name, and not a letter more than `text`. */
  make = (id: NoteId, text: string) => this.#make(() => core.create(id.replace(/\.md$/i, ""), text, undefined, true), where());
  #make(ask: () => Promise<Saved>, at: ReturnType<typeof where>) {
    const by = who();
    return inTurn(async () => {
      const saved = await as(by, ask);
      if (!saved.ok) return saved;
      listed(`Writing “${this.get(saved.id)?.title}”`, saved.change, at, by);
      if (hooked.saved) void core.read([saved.id]).then(([now]) => now && hooked.saved!("make", now.id, now.text, now.head, by?.id));
      return saved;
    });
  }
  remove = async (id: NoteId, at = where()) => {
    const by = who();
    const wait = hooked.before?.({ kind: "remove", note: id }, by?.id);
    if (wait) await wait;
    return inTurn(async () => {
      const note = this.get(id);
      if (!note) return;
      const gone = await as(by, () => core.remove(note.id, note.head));
      if (gone.ok) listed(`Removing “${note.title}”`, gone.change, at, by);
      else throw { code: "changed", message: `“${note.title}” was changed just now, so it was not removed.` };
    });
  };
  rename = async (id: NoteId, to: NoteId, at = where()) => {
    const by = who();
    const wait = hooked.before?.({ kind: "move", note: id, to }, by?.id);
    if (wait) await wait;
    return inTurn(async () => {
      const renamed = await as(by, () => core.rename(id, to));
      listed(`${last(id) === last(to) ? "Moving" : "Renaming"} “${this.get(renamed.id)?.title}”`, renamed.change, at, by);
      return renamed;
    });
  };
  setParts = (say: string, list: Part[], at = where()) =>
    inTurn(async () => {
      const saved = await core.setParts(this.#parts.head, list);
      if (saved.ok) changed(say, saved.change, at);
      return saved;
    });

  /** What takes the core long is asked for before anybody goes there, one at a time so that nothing else has to wait. */
  ahead() {
    const about = this.parts.flatMap((p) => p.about || []);
    [() => this.index, ...about.map((words) => () => this.gather(words))].forEach((ask, i) => setTimeout(ask, 300 * i));
  }
  open(start: Start) {
    this.folder = start.folder;
    this.status = start.status;
    this.unsaved = start.unsaved;
    this.drafts = start.drafts;
    this.#byId = new Map(start.notes.map((n) => [n.id, n]));
    this.#parts = start.parts;
  }
  /** How many times pictures in the folder have become others. */
  redrawn = $state(0);
  apply(c: Changed) {
    hooked.heard?.(c, this.#byId);
    const byId = new Map(this.#byId);
    for (const { from } of c.renamed) byId.delete(from);
    for (const id of c.removed) byId.delete(id);
    for (const n of c.notes) byId.set(n.id, n);
    this.#byId = byId;
    if (c.renamed.length) {
      const names = new Map(c.renamed.map((r) => [r.from, r.to]));
      // Twice, if it was renamed twice. But a name that a note has now is where it ends: two may have changed names with each other.
      renamed((id) => {
        for (let i = 0; names.has(id) && (!i || !byId.has(id)) && i < names.size; i++) id = names.get(id)!;
        return id;
      });
    }
    if (c.parts) this.#parts = c.parts;
    texts.stale([...c.renamed.flatMap((r) => [r.from, r.to]), ...c.removed, ...c.notes.map((n) => n.id), ...c.files]);
    gathered.stale();
    if (c.stale.questions) asked.stale();
    if (c.stale.index) terms.stale();
    if (c.stale.changes) outside.stale();
    if (c.files.some(isPicture)) this.redrawn++;
  }
}
export const notes = new Notes();

class Questions {
  #told = $state.raw<Record<string, Record<string, number>>>({});
  /** From 0 to 1, by the question's id. Told by whoever asks the questions. */
  known = $derived<Record<string, number>>(Object.assign({}, ...Object.values(this.#told)));
  get ready() {
    return asked.get("") !== undefined;
  }
  get all(): Question[] {
    return asked.get("") ?? [];
  }
  /** null: whoever told it is gone, and so is what it knew. */
  know = (known: Record<string, number> | null, by = "minna") => {
    const { [by]: before, ...others } = this.#told;
    this.#told = known ? { ...others, [by]: { ...before, ...known } } : others;
  };
}
export const questions = new Questions();

export const changes = {
  /** What was done outside Minna, newest first. */
  get all(): Change[] {
    return outside.get("")?.list ?? [];
  },
  /** There are older ones, which are not in `all`. */
  get more() {
    return !!outside.get("")?.more;
  },
  get unkept() {
    return outside.get("")?.unkept;
  },
  undo: (ids: string[]) =>
    backInTurn(ids.length, async () => {
      const undone = await core.undo(ids);
      if (undone.done.length) step({ say: undone.done.length > 1 ? "Undoing several changes" : "Undoing a change", page: app.page, changes: undone.done.map((d) => d.by) });
      return undone;
    }),
};

/** Fills `notes` and follows the folder from then on. */
export async function open(plugins: () => void) {
  let seq = -1;
  let back = false;
  let status: Start["status"] | undefined;
  const early: Changed[] = [];
  const apply = (c: Changed) => {
    if (c.seq <= seq) return;
    seq = c.seq;
    notes.apply(c);
    if (c.stale.plugins) plugins();
  };
  core.on("changed", (c) => (seq < 0 ? early.push(c) : apply(c)));
  core.on("status", (s) => {
    back = s.phase !== "away";
    if (back && app.halted?.code === "folder") location.reload(); // nothing of it was read
    else if (back && notes.status.phase === "away") void keep();
    notes.status = status = s;
  });
  core.on("trouble", trouble);
  const start = await core.start();
  if (back && start.status.phase === "away") location.reload(); // it came back while that was on its way
  notes.open(start);
  notes.status = status ?? start.status; // what was told while the answer was on its way is newer
  seq = start.seq;
  early.forEach(apply);
  return start;
}
