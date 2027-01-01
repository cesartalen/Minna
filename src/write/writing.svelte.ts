import { core, type CoreError, type Draft, type ErrorCode, type NoteId } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { run } from "../registry.svelte.ts";
import { app, atEnd, remember, say, uid, where } from "../state.svelte.ts";
import type { Json, Part } from "../types.ts";
import type { Editor } from "./editor.ts";
import { parse, source, type Block } from "./md.ts";
import { apart, lacking, merge, pairs, type Clash } from "./versions.ts";

/**
 * Keeps what somebody writes. The text is saved to the folder when they pause, and until that is done the core keeps
 * every letter on this device, so neither a full disk, a folder that is away nor a page that goes down loses anything.
 */
const PAUSE = 900; // ms after the last letter
const LONGEST = 5000; // ms between saves while somebody never pauses
const TITLE = 4000; // ms: a file is named after its first line, so a new one waits for that to be finished
const PATIENCE = 30_000; // ms: the longest wait before trying again
const MOST = 1e6; // letters of earlier texts, which are looked through in about 50 ms

/** An editor that shows the text. */
type Field = Pick<Editor, "text" | "outside" | "composing" | "arriving"> & { editing(): boolean; /** The hand comes back, with what was typed meanwhile. */ resume(): void };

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
  /** What is not saved yet is kept on this device. */
  kept = $state.raw(true);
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
  /** What the core keeps it under until it is saved. */
  key: string;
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
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** What the core keeps of this, as JSON. "": nobody knows. */
  #told = "null";
  /** One at a time, so that the last is the one that counts. */
  #telling: Promise<void> | undefined;
  #rest: ReturnType<typeof setTimeout> | undefined;
  #untold = false;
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

  constructor(id: NoteId | null, { base = "", text, folder = "inbox", head = 0 }: Partial<Draft> = {}, key = uid(), kept = false) {
    this.#folder = folder;
    this.key = key;
    this.id = id;
    if (text !== undefined) [this.#base, this.text, this.#head] = [base, text, head];
    if (kept) {
      this.#told = "";
      this.#keep();
    }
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
  /** Words that were typed before the page went down, for a note that is open already. */
  also({ base, text }: Draft) {
    const now = this.text;
    if (now === undefined) {
      [this.#base, this.text] = [base, text];
      for (const field of this.fields) field.outside(text);
      this.#keep();
      return;
    }
    const all = merge(base, text, now);
    if (all.clashes.length) this.#clashed([...this.clashes, ...all.clashes]);
    if (all.text !== now) void this.put(all.text);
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
    // What is kept of the old one goes when this is kept.
    const old = place() + this.key;
    this.key = uid();
    this.#told = "";
    this.id = null;
    this.adrift = false;
    this.trouble = "";
    this.#folder = folder;
    this.#moved = true;
    [this.#base, this.#head] = ["", 0];
    void this.#tell().then(() => core.draft(old, null)).catch(() => {});
    this.#keep();
    return this.save();
  }

  // ---------------------------------------------------------------- between here and the folder

  /** Kept on this device until the folder has it: told at once, then a few times a second. */
  #keep() {
    if (this.dirty && !this.id) begun.add(this);
    this.#untold = this.dirty;
    if (!this.dirty) void this.#tell();
    else if (!this.#rest) this.#beat();
  }
  #beat() {
    this.#untold = false;
    void this.#tell();
    this.#rest = setTimeout(() => {
      this.#rest = undefined;
      if (this.#untold) this.#beat();
    }, 200 + (this.text?.length ?? 0) / 1000);
  }
  #tell(first = () => {}) {
    const tell = async () => (first(), this.tell());
    const telling = (this.#telling = this.#telling ? this.#telling.then(tell) : tell());
    return telling.finally(() => this.#telling === telling && (this.#telling = undefined));
  }
  tell() {
    const now: Draft | null = this.dirty ? { id: this.id, base: this.#base, text: this.text!, folder: this.#folder, head: this.#head } : null;
    const told = JSON.stringify(now);
    if (told === this.#told) return;
    this.#told = told;
    return core.draft(place() + this.key, now).then(
      () => void (this.kept = true),
      () => {
        this.kept = false;
        if (this.#told === told) this.#told = ""; // it is told again with the next
      },
    );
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
    // First it is kept. When the core has saved it, it knows that only what was typed after this is not.
    let text = this.text!;
    await this.#tell(() => (text = this.text!));
    const key = this.#told ? place() + this.key : undefined;
    const fresh = !this.id;
    const id = this.id && (notes.get(this.id)?.id ?? this.id);
    let again = false;
    // It may have been renamed while it was on its way.
    const missing = () => (this.id === id ? this.#removed() : true);
    try {
      const apart = this.#apart;
      const saved = id ? await notes.save(id, text, this.#head, apart ? "" : this.#change, this.#at, undefined, key) : await notes.create(text, this.#folder, this.#at, key);
      this.trouble = "";
      this.#tries = 0;
      if (saved.ok) {
        if (text !== this.#base) this.#earlier.push(this.#base);
        // The first one is never too old: with that nothing is lost, only asked about.
        if (this.#earlier.length * text.length > MOST) this.#earlier.splice(1, 1);
        [this.#base, this.#head] = [text, fresh ? 0 : saved.head]; // a new one has a date too, which is read below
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

  /** Whether what could not be read was changed in Minna. */
  #unread = false;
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
      this.#unread = own;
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
  /** The folder is back, or somebody asks for it. Without anything to save it was reading that failed. */
  again() {
    if (this.text === undefined) void this.#look();
    else if (this.trouble) void (this.dirty ? this.save() : this.#look(true, this.#unread));
  }
}

core.on("changed", (c) => {
  for (const { from, to } of c.renamed) open.get(from)?.moved(to);
  for (const id of c.removed) open.get(id)?.lost();
  for (const n of c.notes) open.get(n.id)?.changed(n.head, c.by === "app", !!c.plugin);
});
core.on("status", ({ phase }) => phase !== "away" && all().forEach((w) => w.again()));
const all = () => [...open.values(), ...begun];
globalThis.addEventListener?.("pagehide", () => all().forEach((w) => w.tell()));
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
export function writing(id: NoteId) {
  if (notes.drafts !== taken) recover().catch(console.error); // before anybody has another one of the same note
  return open.get(id) ?? new Writing(id);
}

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

/** What of `notes.drafts` has been taken up. */
let taken: unknown;
const found = new Map<string, Promise<Writing>>();
/** What was taken up of a `Writing` that was made with this key, for whoever wants to go on with it. */
export function recovered(key: string) {
  if (notes.drafts !== taken) recover().catch(console.error);
  return found.get(key);
}

/** Takes up what was typed but not saved when the last page ended. A note that is there has its words before anybody shows it. */
export function recover() {
  if (!notes.folder) return Promise.resolve([]);
  taken = notes.drafts;
  const all = { ...notes.drafts };
  // An earlier Minna kept them in the browser.
  for (const key of Object.keys(store ?? {}).filter((key) => key.startsWith(place()))) {
    try {
      all[key] ??= { head: 0, ...JSON.parse(store!.getItem(key)!) };
    } catch {} // never whole
    store!.removeItem(key);
  }
  return Promise.all(
    Object.entries(all).filter(([key]) => key.startsWith(place())).map(([key, draft]) => {
      const own = key.slice(place().length);
      const one = take(key, own, draft);
      found.set(own, one);
      return one;
    }),
  );
}
const inside = (text: string) => text.replace(/^---\n[^]*?\n---\n/, "").trim();
/** All before the first `await` is done at once, perhaps while something is drawn, when no state may be changed. */
async function take(key: string, own: string, kept: Draft): Promise<Writing> {
  const id = kept.id && (notes.get(kept.id)?.id ?? kept.id);
  const here = id && open.get(id);
  const made = id && !here && new Writing(id, kept, own, true);
  // Minna may have ended just after a new note was made. Only the very same text is that note.
  const some = id ? [] : notes.all.filter((n) => n.folder === kept.folder && kept.text.includes(n.title));
  const texts = await core.read(some.map((n) => n.id)).catch(() => []);
  // The core may have kept the same text, which then needs no asking about.
  notes.unsaved = notes.unsaved.filter((u) => u.id !== kept.id || u.text !== kept.text);
  if (made) return made;
  if (here) here.also(kept);
  const twin = here || texts.find((t) => t && inside(t.text) === inside(kept.text));
  const w = here || (twin ? writing(twin.id!) : new Writing(null, kept, own, true));
  if (twin && w.key !== own) {
    await w.tell();
    await core.draft(key, null).catch(() => {});
  }
  if (!id && !app.remembered.draft && isBlank(drafts.now?.text ?? "")) drafts.now = w;
  if (!twin) await w.save();
  return w;
}
