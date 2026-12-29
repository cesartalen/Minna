import { core, type CoreError, type ErrorCode, type NoteId, type Text } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { run } from "../registry.svelte.ts";
import { app, atEnd, remember, say, uid, where } from "../state.svelte.ts";
import type { Json, Part } from "../types.ts";
import type { Editor } from "./editor.ts";
import { parse, source, type Block } from "./md.ts";
import { apart, lacking, merge, pairs, type Clash } from "./versions.ts";

/**
 * Keeps what somebody writes. The text is saved to the folder when they pause, and until that is done every letter is
 * also kept on this device, so neither a full disk, a folder that is away nor a closed window loses anything.
 */
const PAUSE = 900; // ms after the last letter
const LONGEST = 5000; // ms between saves while somebody never pauses
const TITLE = 4000; // ms: a file is named after its first line, so a new one waits for that to be finished
const PATIENCE = 30_000; // ms: the longest wait before trying again
const MOST = 1e6; // letters of earlier texts, which are looked through in about 50 ms

/** An editor that shows the text. */
type Field = Pick<Editor, "text" | "outside" | "composing" | "arriving"> & { editing(): boolean; /** The hand comes back, with what was typed meanwhile. */ resume(): void };
interface Kept { id: NoteId | null; base: string; text: string; folder: string; /** When it was kept. */ at?: number }

const store = globalThis.localStorage as Storage | undefined; // not in Node
const place = () => `minna writing ${notes.folder} `;
const open = new Map<NoteId, Writing>();
/** Those with something to save that are no note yet, wherever they are written: on the page for it or on a wall. */
const begun = new Set<Writing>();
export const isBlank = (text: string) => !text.replace(/^---\n[^]*?\n---\n/, "").replace(/^#+ */, "").trim();
const folderOf = (id: NoteId) => id.slice(0, Math.max(0, id.lastIndexOf("/")));

/** One note while it is open, however many sheets show it. */
export class Writing {
  /** null: the note is not in the folder yet. */
  id = $state.raw<NoteId | null>(null);
  /** As it is on the screen. undefined while it is fetched. */
  text = $state.raw<string>();
  /** Why it could not be saved just now. It is tried again until it can. */
  trouble = $state.raw<ErrorCode | "">("");
  /** Paragraphs that were changed here and somewhere else. Shown until the person has chosen. */
  clashes = $state.raw<Clash[]>([]);
  /** Removed from the folder, with nothing here that was not saved. */
  gone = $state.raw(false);
  /** Removed from the folder while somebody has it open to write in. It is a note again with the next letter. */
  adrift = $state.raw(false);
  /** Its first line is a name it was given, so one writes below that. */
  named = false;
  /** A note even without a word, for what is to lie beside it. */
  wanted = false;
  fields = new Set<Field>();
  /** Where the hand is in the text, for another sheet that goes on with it. None when the person is done. */
  caret?: Editor["caret"];

  /** The text both sides had last, and its head in the core. */
  #base = "";
  #head = 0;
  /** What was saved here before that, oldest first. Another program may have read any of it, and write it back. */
  #earlier: string[] = [];
  /** The change of this sitting. What is written next may go on with it. */
  #change = "";
  /** Where the last letter was written. */
  #at = where();
  /** Something was done while reading, such as a tick in a box: a step of its own. */
  #apart = false;
  #folder: string;
  #key: string;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #telling: ReturnType<typeof setTimeout> | undefined;
  #untold = false;
  #told = false;
  #kept = 0;
  #since: number | undefined;
  #tries = 0;
  /** Tells whether it must be done again at once. */
  #saving: Promise<boolean> | undefined;
  /** The head of what a plugin did by itself. Where the person has written on, that is what counts, and nobody is asked. */
  #tool = 0;
  /** The head of what was last done outside Minna. */
  #outside = 0;
  /** Others wrote during a composition, which must not be disturbed. It is read when that is done. */
  #held = false;
  /** It has become another note than the one that was opened, which the person should know. */
  #moved = false;

  constructor(id: NoteId | null, { base = "", text, folder = "inbox" }: Partial<Kept> = {}, key = uid()) {
    this.#folder = folder;
    this.#key = key;
    this.id = id;
    if (text !== undefined) [this.#base, this.text] = [base, text];
    if (!id) return;
    open.set(id, this);
    this.clashes = (app.remembered[`clash ${id}`] as unknown as Clash[] | undefined) ?? [];
    void this.#look();
  }

  get folder() {
    return this.id ? folderOf(this.id) : this.#folder;
  }
  get dirty() {
    return this.text !== undefined && (this.id || (this.named && !this.wanted) ? this.text !== this.#base : this.wanted || !isBlank(this.text));
  }

  get #writing() {
    return [...this.fields].some((f) => f.editing());
  }

  enter(field: Field) {
    this.fields.add(field);
  }
  /** Saves also the pictures that are on their way into the text. */
  async rest() {
    await this.save();
    for (const field of this.fields) while (field.arriving()) await field.arriving();
    await this.save();
  }
  async leave(field: Field) {
    if (field.arriving()) await this.rest();
    this.fields.delete(field);
    await this.done();
    this.close();
  }
  close() {
    if (!this.fields.size && !this.dirty && this.id && gap?.w !== this && open.get(this.id) === this) open.delete(this.id);
  }

  /** The person has stopped writing here, so what comes next is another step. */
  async done() {
    await this.save();
    // Another sheet may have gone on with it.
    if (gap?.w !== this && !this.#writing) this.#change = "";
  }

  /** Something was typed in `from`. */
  typed(from: Field) {
    const text = from.text();
    if (text !== this.text) {
      this.#apart ||= !from.editing();
      this.#show(text, from);
      this.#keep();
      this.#soon();
    }
    if (this.#held && !from.composing()) {
      this.#held = false;
      void this.#look();
    }
  }
  /** Puts another text in place of this one, such as the other version of a paragraph. */
  put(text: string) {
    this.#show(text);
    this.#keep();
    return this.save();
  }
  /** `tool`: a plugin did it by itself. */
  #show(text: string, from?: Field, tool = false) {
    if (this.clashes.length) this.#follow(text);
    this.text = text;
    if (from) this.#at = where();
    for (const field of this.fields) if (field !== from) field.outside(text, tool);
  }

  /** Saves what is here now. Resolves when that is done, or cannot be done yet. */
  async save() {
    for (let i = 0; i < 5 && this.dirty; i++) {
      const older = this.#saving; // may be about less text than there is now
      const again = await (this.#saving ??= this.#write().finally(() => (this.#saving = undefined)));
      if (this.trouble || (!older && !again)) return;
    }
  }
  /** It is somebody else's file, or cannot be written: what is here becomes a note of its own. */
  asNew(folder = "inbox") {
    if (this.id) {
      open.delete(this.id);
      this.#clashed([]);
    }
    this.id = null;
    this.adrift = false;
    this.trouble = "";
    this.#folder = folder;
    this.#moved = true;
    [this.#base, this.#head] = ["", 0];
    this.#keep();
    return this.save();
  }

  // ---------------------------------------------------------------- between here and the folder

  /** Kept on this device until the folder has it. */
  #keep() {
    if (this.dirty && !this.id) begun.add(this);
    const key = place() + this.#key;
    this.#kept = Date.now();
    const now = () => (this.dirty ? JSON.stringify({ id: this.id, base: this.#base, text: this.text!, folder: this.#folder, at: this.#kept } satisfies Kept) : null);
    // The browser writes its store down only every few seconds, so the core is told too: at once, then five times a second.
    const tell = () => {
      this.#untold = false;
      this.#told = this.dirty;
      core.draft(key, now()).catch(() => {});
      this.#telling = setTimeout(() => {
        this.#telling = undefined;
        if (this.#untold) tell();
      }, 200 + this.text!.length / 1000);
    };
    this.#untold = this.dirty || this.#told;
    if (this.#untold && !this.#telling) tell();
    try {
      if (this.dirty) store?.setItem(key, now()!);
      else store?.removeItem(key);
    } catch {
      // Too much for the browser's store. The folder has it in a moment.
    }
  }
  #soon(wait = PAUSE) {
    clearTimeout(this.#timer);
    if (!this.dirty) return;
    this.#since ??= Date.now();
    if (this.trouble) wait = Math.min(PATIENCE, 1000 * 2 ** this.#tries);
    else if (this.id || /\n/.test(this.text!)) wait = Math.min(wait, Math.max(0, this.#since + LONGEST - Date.now()));
    else wait = TITLE;
    this.#timer = setTimeout(() => void this.save(), wait);
  }
  async #write(): Promise<boolean> {
    clearTimeout(this.#timer);
    this.#since = undefined;
    const text = this.text!;
    const fresh = !this.id;
    const id = this.id && (notes.get(this.id)?.id ?? this.id);
    let again = false;
    // It may have been renamed while it was on its way.
    const missing = () => (this.id === id ? this.#removed() : true);
    try {
      const apart = this.#apart;
      const saved = id ? await notes.save(id, text, this.#head, apart ? "" : this.#change, this.#at) : await notes.create(text, this.#folder, this.#at);
      this.trouble = "";
      this.#tries = 0;
      if (saved.ok) {
        if (text !== this.#base) this.#earlier.push(this.#base);
        // The first one is never too old: with that nothing is lost, only asked about.
        if (this.#earlier.length * text.length > MOST) this.#earlier.splice(1, 1);
        [this.#base, this.#head] = [text, saved.head];
        this.#change = apart ? "" : saved.change || this.#change;
        if (this.text === text) this.#apart = false;
        if (fresh) this.#named(saved.id);
      } else if (saved.text === null) return missing();
      else again = this.#take(saved.text, saved.head);
    } catch (e) {
      const { code = "inside" } = (e ?? {}) as Partial<CoreError>;
      if (code === "missing" && id) return missing();
      if (code === "inside") console.error(e);
      this.trouble = code;
      this.#tries++;
    }
    this.#keep();
    this.#soon();
    // A new note has been given a date, and others may have written while we did.
    if (!this.trouble && this.id && (fresh || (notes.get(this.id)?.head ?? 0) > this.#head)) await this.#look(fresh, fresh);
    return again;
  }
  #named(id: NoteId) {
    this.id = id;
    begun.delete(this);
    open.set(id, this);
    if (drafts.now === this) remember("draft", id);
    if (this.#moved) say("What you wrote is kept as a new note.", { title: "Open", run: () => run("open", id) });
    this.#moved = false;
  }
  /** Gone from the folder in the middle of writing, so it is written there again. */
  #removed() {
    void this.asNew(folderOf(this.id!));
    return true;
  }

  /** Reads what the folder has now. `own`: it was changed in Minna, such as by an undo. */
  async #look(always = false, own = false) {
    try {
      const [now] = await core.read([this.id!]);
      if (now && (always || this.text === undefined || now.head > this.#head)) this.#take(now.text, now.head, own);
      else if (!now) this.lost();
      this.#keep();
      this.#soon(0);
    } catch (e) {
      // Not even read. The next event, or the folder coming back, tries again.
      this.trouble = ((e ?? {}) as Partial<CoreError>).code ?? "inside";
    }
  }
  /** Not now, if somebody is in the middle of a composed word. */
  #take(theirs: string, head: number, own = false) {
    if ([...this.fields].some((field) => field.composing())) return !(this.#held = true);
    const alone = head === this.#tool && this.#outside <= this.#head; // and nobody else's words came with it
    this.#head = head;
    this.adrift = false;
    this.trouble = "";
    if (this.text === undefined) {
      this.#base = this.text = theirs;
      return true;
    }
    // Words written here are not taken away because somebody had not seen them: they began from the text most like theirs.
    let base = this.#base;
    let least = apart(base, theirs);
    if (!own)
      for (const text of this.#earlier.toReversed()) {
        const n = apart(text, theirs);
        if (n <= least) [base, least] = [text, n];
      }
    let { text, clashes } = merge(base, this.text, theirs);
    // Or they had, and took them away. Whoever is writing goes on, and else it is asked.
    if (base !== this.#base && !this.#writing) clashes = lacking(text, theirs);
    if (alone) clashes = [];
    this.#earlier = this.#earlier.map((text) => merge(base, text, theirs).text);
    this.#base = theirs;
    if (text !== this.text) this.#show(text, undefined, head === this.#tool);
    if (clashes.length) this.#clashed([...this.clashes.filter((c) => !c.mine || !clashes.some((n) => n.mine === c.mine)), ...clashes]);
    return true;
  }

  // ---------------------------------------------------------------- the same paragraph changed twice

  #clashed(all: Clash[]) {
    this.clashes = all;
    if (this.id) remember(`clash ${this.id}`, all.length ? (all as unknown as Json) : null);
  }
  /** The paragraph that waits for an answer may be moved, and be written in. */
  #follow(text: string) {
    const [was, now] = [this.text!, text].map((t) => parse(t).blocks.map(source)) as [string[], string[]];
    const after = new Map(pairs(was, now));
    const all = this.clashes.map((c) => {
      const at = after.get(was[c.at] === c.mine ? c.at : was.indexOf(c.mine));
      return at === undefined ? c : { ...c, at, mine: now[at]! };
    });
    if (all.some((c, i) => c.mine !== this.clashes[i]!.mine || c.at !== this.clashes[i]!.at)) this.#clashed(all);
  }
  settle(clash: Clash, choice: "mine" | "theirs" | "both") {
    this.#clashed(this.clashes.filter((c) => c !== clash));
    const { mine, theirs } = clash;
    if (choice === "mine") return;
    const file = parse(this.text!);
    const is = (b: Block | undefined) => !!b && source(b) === mine;
    const i = !mine ? -1 : is(file.blocks[clash.at]) ? clash.at : file.blocks.findIndex(is);
    const text = this.text!;
    if (i < 0) return void this.put(`${text.trimEnd()}\n\n${theirs}\n`); // mine is not there any more, so nothing can be replaced
    const at = file.front.length + file.blocks.slice(0, i).reduce((n, b) => n + source(b).length + b.sep.length, 0);
    // A second answer needs its question too.
    const above = /^A: /.test(theirs) && file.blocks[i - 1] ? source(file.blocks[i - 1]!) : "";
    const some = choice === "both" ? `${mine}\n\n${/^Q: .*$/.test(above) ? `${above}\n` : ""}${theirs}` : theirs;
    void this.put(text.slice(0, at) + some + text.slice(at + mine.length));
  }

  // ---------------------------------------------------------------- what the core tells

  moved(to: NoteId) {
    open.delete(this.id!);
    open.set(to, this);
    const waits = this.clashes;
    this.#clashed([]);
    this.id = to;
    if (waits.length) this.#clashed(waits);
    this.#keep();
  }
  /** It is not in the folder any more. */
  lost() {
    if (this.dirty) return void this.save();
    if (this.#writing) return void (this.adrift = true);
    if (this.id) open.delete(this.id);
    this.gone = true;
  }
  changed(head: number, own: boolean, tool = false) {
    if (tool) this.#tool = head;
    else if (!own) this.#outside = head;
    if (!this.#saving && head !== this.#head) void this.#look(false, own);
  }
  /** The folder is back. */
  again() {
    if (this.text === undefined) void this.#look();
    else if (this.trouble) void this.save();
  }
}

core.on("changed", (c) => {
  for (const { from, to } of c.renamed) open.get(from)?.moved(to);
  for (const id of c.removed) open.get(id)?.lost();
  for (const n of c.notes) open.get(n.id)?.changed(n.head, c.by === "app", !!c.plugin);
});
core.on("status", ({ phase }) => phase !== "away" && all().forEach((w) => w.again()));
const all = () => [...open.values(), ...begun];
globalThis.addEventListener?.("pagehide", () => open.forEach((w) => void w.save()));
atEnd(() => Promise.all(all().map((w) => w.rest())));

// ------------------------------------------------------------------ between two sheets

/** What somebody writes in while the sheet for it is made anew, and what was typed since. */
let gap: { w: Writing; page: string; keys: string } | undefined;
/** Letters are kept until a sheet goes on with them. */
export function between(w: Writing) {
  if (gap?.w === w) return;
  const now = (gap = { w, page: app.page, keys: "" });
  // If no sheet goes on with it, it lies open beside the page.
  setTimeout(() => gap === now && app.page === now.page && w.id && run("open", w.id), 1000);
  setTimeout(() => {
    if (gap === now) {
      const field = [...w.fields].findLast((f) => f.editing());
      if (field && app.page === now.page) field.resume();
      else leave();
    }
    if (!w.fields.size) void w.done().then(() => w.close());
  }, 4000);
}
/** The hand is in the text again. Gives what was typed before that. */
export function arrived(w: Writing) {
  if (gap?.w !== w) return "";
  const { keys } = gap;
  gap = undefined;
  return keys;
}
export const waits = (id: NoteId) => gap?.w === open.get(id) && !!gap;
export function catches(e: KeyboardEvent) {
  if (!gap) return;
  const command = (e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState("AltGraph");
  // Whoever goes on to something else is let go at once, and nothing opens or takes the focus after that.
  if (gap.page !== app.page || (command && e.key.length === 1) || /^(Escape|Tab|F\d+)$/.test(e.key)) return leave();
  if (command || !/^(.|Enter)$/u.test(e.key) || (e.target as Element).closest("input, textarea, select, [contenteditable], [popover], dialog")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  gap.keys += e.key.length > 1 ? "\n" : e.key;
}
const leave = () => void (gap = undefined);
globalThis.addEventListener?.("keydown", catches, true);
globalThis.addEventListener?.("pointerdown", leave, true);

/** Is this still what is here of a note, as far as it is open? */
export const still = (id: NoteId, text: string) => (open.get(id)?.text ?? text) === text;
export const writing = (id: NoteId) => open.get(id) ?? new Writing(id);

// ------------------------------------------------------------------ the note that is being begun

class Drafts {
  /** What the writing page shows. */
  now = $state.raw<Writing | null>(null);

  /** The one that was being written, or a new one. */
  current(): Writing {
    if (this.now && !this.now.gone) return this.now;
    const id = notes.get(String(app.remembered.draft ?? ""))?.id;
    return (this.now = id ? writing(id) : new Writing(null, { text: "" }));
  }
  /** A new one, with the first line if there is one, or with a name. */
  async begin(line = "", folder?: string, named = false) {
    const before = this.now;
    const text = line ? `# ${line}` : "";
    this.now = new Writing(null, { base: text, text, folder });
    this.now.named = named && !!line;
    remember("draft", null);
    if (before) await tidy(before);
  }
  /** Gives what was written, if anything. Without an `id` it could not be saved yet. */
  async done() {
    const w = this.now;
    this.now = null;
    remember("draft", null);
    if (w) await tidy(w);
    return w && !w.gone && (w.id || w.dirty) ? w : null;
  }
}
export const drafts = new Drafts();
/** `part`: the page's own part, where the note already shows. */
export const kept = (w: Writing, part?: Part) =>
  !w.id
    ? say("Kept on this device, and saved to your folder as soon as it can be.")
    : say(
        w.folder === "inbox" ? "Kept in your inbox." : `Kept in ${part?.title ?? w.folder}.`,
        ...(part ? [{ title: "Undo", run: () => run("undo") }] : app.page.startsWith("form:") ? [] : [{ title: "Put it here", run: () => run("put", `note:${w.id}`) }]),
        { title: "Open", run: () => run("open", w.id) },
      );
/** One thought, kept as it is. */
export async function jot(text: string, part?: Part) {
  const w = new Writing(null, { text: "", folder: part?.folders[0] });
  await w.put(text);
  await w.done();
  kept(w, part);
}
/** A note that was begun and then emptied again is no note. */
async function tidy(w: Writing) {
  await w.done();
  if (!w.id || w.trouble || !isBlank(w.text ?? "x") || [...w.fields].some((f) => f.arriving())) return;
  await notes.remove(w.id);
  w.gone = true;
}

const found = new Map<string, Promise<Writing>>();
/** What was taken up of a `Writing` that was made with this key, for whoever wants to go on with it. */
export const recovered = (key: string) => found.get(key);

/** Takes up what was typed but not saved when Minna was last closed. */
export function recover() {
  const keys = [...new Set([...Object.keys(store ?? {}), ...Object.keys(notes.drafts)])].filter((key) => key.startsWith(place()));
  return Promise.all(
    keys.map((key) => {
      const own = key.slice(place().length);
      const one = take(key, own);
      found.set(own, one);
      return one;
    }),
  );
}
/** Has the second all the letters of the first, in that order? */
const within = (some: string, all: string) => {
  let i = 0;
  for (const c of all) if (c === some[i]) i++;
  return i >= some.length;
};
const LATE = 2000; // ms: letters typed while a save was on its way
/** The browser may give back a text from long before the fall, or before the power went. What was saved here after that is newer
 *  in all of it, also where words were taken away. undefined: this one has nothing more. */
async function newest(kept: Kept): Promise<Kept | undefined> {
  if (!kept.at) return kept; // by a Minna that did not write when
  const last = (await core.history(kept.id!)).find((v) => v.by === "app");
  const text = last && (await core.versionText(last.version));
  if (!last || text === kept.base) return kept;
  const late = last.at - kept.at;
  if (late <= LATE && within(text!, kept.text)) return { ...kept, base: text! };
  return late > 0 ? undefined : kept;
}
async function take(key: string, own: string): Promise<Writing> {
  const both = [notes.drafts[key], store?.getItem(key)].flatMap((text) => (text ? [JSON.parse(text) as Kept] : []));
  const kept = both.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0]!;
  const drop = () => {
    store?.removeItem(key);
    void core.draft(key, null).catch(() => {});
  };
  // The core may have kept the same text, which then needs no asking about.
  notes.unsaved = notes.unsaved.filter((u) => u.id !== kept.id || u.text !== kept.text);
  if (kept.id) {
    const now = await newest(kept).catch(() => kept);
    if (!now) {
      drop();
      return writing(kept.id);
    }
    return new Writing(kept.id, now, own);
  }
  const w = new Writing(null, kept, own);
  if (!app.remembered.draft) drafts.now = w;
  // The window may have closed just after the note was made.
  const first = kept.text.replace(/^[#\s]+/, "").split("\n")[0]!.trim();
  const some = notes.all.filter((n) => n.folder === kept.folder && (kept.text.includes(n.title) || (kept.at && first && n.title.startsWith(first))));
  let twin: Text | undefined;
  for (const t of await core.read(some.map((n) => n.id))) {
    if (!t || twin) continue;
    // Or it was made, and written on, since this was kept.
    const since = () => core.history(t.id).then((all) => all.at(-1)!.at >= kept.at! - LATE, () => false);
    if (t.text.endsWith(kept.text) || (kept.at && within(kept.text, t.text) && (await since()))) twin = t;
  }
  if (!twin) {
    await w.save();
    return w;
  }
  drop();
  const now = writing(twin.id);
  if (drafts.now === w) {
    drafts.now = now;
    remember("draft", twin.id);
  }
  return now;
}
