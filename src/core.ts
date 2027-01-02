import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { inLine } from "./line.ts";
import { who } from "./who.ts";

/**
 * The contract between Minna's core (Rust) and everything in the page. Two implementations: Tauri commands,
 * and one in memory with example notes. Nothing else in the page knows about files, SQLite or Tauri.
 *
 * ORDER
 *  1. Register `on` first, then call `start`. Events with `seq` <= `start().seq` are already in what start gave: skip them.
 *  2. Events come one at a time with growing `seq`. The page's copy of the notes is changed by events only,
 *     never by what a command returns.
 *  3. When a call that changes something resolves, its `changed` event has already been delivered. (The Tauri side
 *     gets `seq` back from the command and waits for that event before it resolves.)
 *  4. Changing calls run one at a time, in the order they were made. Reading calls may answer in any order,
 *     so a search box must drop an answer that is not for its latest question.
 *
 * ERRORS  Every promise may reject with a `CoreError`. Things a person can meet in normal use (somebody else changed
 *  the note, an undo is no longer possible) are ordinary results, not errors. After an error nothing is half done.
 *
 * BATCHES No call takes one note where many could be wanted. A page of days, news and questions for 5,000 notes is
 *  `start` + `questions` + one `read` of the notes in view.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * A file's path in the folder with "/" and without ".md": "The house/Boiler service". Files of Minna's own have ids too
 * (".minna/index", ".minna/data/atlas/places.json", which keeps its ending) but are never in `notes`. An id from the core
 * is always written as on disk, so ids can be compared with ===. In calls, capital letters do not matter.
 */
export type NoteId = string;
/** "2026-12-22", in the person's own time zone. */
export type Day = string;
/** Milliseconds since 1970. */
export type Time = number;
/** [from, to) in the string given by `read`, counted as JavaScript counts. */
export type Range = [from: number, to: number];

export type ErrorCode =
  | "missing"   // no such note, change, version or plugin
  | "taken"     // the name is used by another note
  | "name"      // not a name we accept: empty, too long, "..", "CON", a colon, outside the folder, through a link
  | "busy"      // another program holds the file. Tried for 2 seconds. The text is kept, see `unsaved`
  | "readonly"  // the file or folder cannot be written, or the note has a `problem`
  | "full"      // no room on the disk
  | "big"       // over a limit named in the comment of the call
  | "folder"    // the folder is away (drive unplugged, renamed) or may not be used. Nothing is reported as removed
  | "running"   // another Minna already has this folder open. It has been brought to the front
  | "newer"     // the database was made by a newer Minna. It is left alone
  | "changed"   // plugins: the code is no longer what the person was shown
  | "power"     // the plugin has not asked for this power, or nobody has said yes to it
  | "outside"   // something outside Minna did not answer, was cut off or could not be started
  | "late"      // it did not answer in the time that was given
  | "inside";   // a fault of ours. `message` is for the log
export interface CoreError { code: ErrorCode; message: string; id?: NoteId }

// ------------------------------------------------------------------ what is in the folder

export interface Note {
  id: NoteId;
  /** Earlier ids that no other note has taken since. Page layouts that hold an old id look here. */
  was: NoteId[];
  /** Grows with every change of the text or the name. Give it back as `base` when writing. 0: not read yet. */
  head: number;
  /** `title`, else the first "# " heading, else the first line (at most 200 letters), else the file name. */
  title: string;
  /** True when the title is only the beginning of the text, so the page must not show it twice. */
  untitled: boolean;
  /** "" at the top. "The house/Papers" for deeper ones. A folder is what v32 calls a topic. */
  folder: string;
  /** `date`, else a date first in the file name, else the oldest of the file's own dates when first seen. */
  date: Day;
  /** news: has a `source`. day: the file name begins with a date. "inbox/" is always note. */
  kind: "note" | "day" | "news";
  /** `from` and `to`: a landmark in the year. `to` is null while it goes on. */
  span: { from: Day; to: Day | null } | null;
  question: string;
  gist: string;
  /** News: where it is from, and why it was picked. */
  source: string;
  because: string;
  /** `near`, then links in the text. Resolved, each once, without those that lead nowhere. One way: the page turns them round. */
  near: NoteId[];
  /** All front matter as written, names in small letters, also what has a field of its own above. */
  meta: Record<string, string | string[]>;
  /** The first 200 letters after the title, without marks and questions. For rows that have no gist. */
  start: string;
  /** Number of words. Minutes to read = words / 200. */
  words: number;
  /** The first picture in the text: `link` for `pictures`, `text` is its description. */
  picture: { link: string; text: string } | null;
  /** Listed but not read: over 4 MB, refused by the disk, still in the cloud, or not text. It cannot be written. */
  problem: "" | "big" | "refused" | "cloud" | "binary";
}

/** A file that is no note and no picture, such as "The house/plan.canvas". Only with an ending that `showEndings` was given. */
export interface File {
  /** Its path, with its ending. */
  id: string;
  size: number;
  /** Another one when its bytes are others. */
  mark: string;
}

export interface Text {
  id: NoteId;
  head: number;
  /** The whole file with front matter, every character as on disk. Encoding is the core's business and is kept on saving. */
  text: string;
}

export interface Question {
  /** Stays the same when the note is renamed, and when the answer or, in the same place, the front is reworded. */
  id: string;
  note: NoteId;
  /** pair: `front :: back`. asked: `Q:` and `A:`. note: the note's own `question` and `gist`. */
  kind: "pair" | "asked" | "note";
  front: string;
  back: string;
  /** The nearest heading above, not counting the title: "At the café". "" for a plain word list. */
  when: string;
  /** asked: the paragraph above it, which is where the answer comes from. */
  from: string;
  /** Links on the line itself. */
  near: NoteId[];
  /** The line or lines in the text. null for kind note. */
  at: Range | null;
}

/** One word in `.minna/index.md`, in the file's order. Lines about the same word are joined. */
export interface Term {
  term: string;
  refs: { note: NoteId; label: string; /** Where the quoted words are. null: they are gone, open the note at its top. */ at: Range | null }[];
  /** Other words to look under. */
  see: string[];
}

/** From `.minna/parts.md`, in its order. Without the file: one part per top folder. */
export interface Part {
  /** `id:`, else the name in small letters. Never changed by a new name. */
  id: string;
  title: string;
  /** What belongs: these folders and all below them. ["*"]: every folder no other part names. */
  folders: string[];
  /** Or everything about these words. Ask `gather` what that is. Empty when folders decide. */
  about: string;
  /** A form's id. "": let the page choose. */
  form: string;
  why: string;
  /** "it": the language of the fronts of its questions. "" for the person's own. */
  lang: string;
}

// ------------------------------------------------------------------ starting

export interface Status {
  /** names: ids and file names only. reading: notes fill in, newest first. ready: all is read. away: the folder is gone for now. */
  phase: "names" | "reading" | "ready" | "away";
  done: number;
  total: number;
}

export interface Unsaved {
  /** Text that was typed but could not be saved, also after a crash. It stays until `write`, `create` or `forget`. */
  key: string;
  /** null: the note was new. */
  id: NoteId | null;
  text: string;
  at: Time;
}

export interface Start {
  /** null: no folder chosen yet. All lists are empty. */
  folder: string | null;
  seq: number;
  /** The number of this page, for what plugins do outside Minna. */
  page: number;
  status: Status;
  notes: Note[];
  parts: Parts;
  unsaved: Unsaved[];
  /** Start without plugins from the folder. failed: `started` was never called last time. asked: --safe or the key. */
  safe: "" | "failed" | "asked";
  /** The page before this one went down. */
  fell: boolean;
  /** Somebody was typing just then, so the last letters may be missing. */
  typing: boolean;
  /** What `draft` had been told and nobody has saved since. */
  drafts: Record<string, Draft>;
  /** backup: the database was damaged, and yesterday's copy is in use. empty: history and logs begin again, because it was damaged
   *  or because the last history from this path has too little in common with the folder. What was there is kept. */
  repaired: "" | "backup" | "empty";
}
export interface Parts { head: number; list: Part[]; /** Lines that could not be understood, from 1. */ bad: number[] }
export interface Look { path: string; notes: number; /** Counting stops at 20,000. */ more: boolean; cloud: boolean; /** Why it cannot be used, or "". */ refused: "" | "drive" | "home" | "readonly" | "missing" }

// ------------------------------------------------------------------ changing

/** What somebody has typed and is not saved. `base`: what the folder had when they began, with its `head`. */
export interface Draft { id: NoteId | null; base: string; text: string; folder: string; head: number }
/** Every changing call resolves with the `seq` of its event. */
export interface Done { seq: number }
export type Saved =
  /** `change`: give it to `undo`. The same as `on` when it went on with that. "" when the text was already the same. */
  | (Done & { ok: true; id: NoteId; head: number; change: string })
  /** Somebody else was first. Nothing was written. `text` is what the note is now (null: it was removed), also in the history,
   *  and the text you sent is in `unsaved`. Merge, then write again with this `head`. If it was removed: `create`. */
  | { ok: false; id: NoteId; head: number; text: string | null };
/** `left`: notes that refer to it but could not be changed just then. They still work, through `was`. */
export interface Renamed extends Done { id: NoteId; updated: NoteId[]; left: NoteId[]; /** Undoes the move and the references with it. */ change: string }

// ------------------------------------------------------------------ what others did

export interface Piece {
  /** Whole paragraphs. before null: added. after null: taken away. */
  before: string | null;
  after: string | null;
  /** Where `after` is in the note now. null if it is not there any more. This is what marks words the person did not write. */
  at: Range | null;
  /** The same paragraph was taken from this note in the same run: moved, not written by the agent. */
  from: NoteId | null;
  /** For `undo`, when this one can be undone without the others. The id is the same as long as the change is. */
  id?: string;
  /** The change that undid this one alone. Undo that one to redo. */
  undone?: string;
}
/** What one run did to one note. A run is outside changes with less than 10 minutes between them. */
export interface Change {
  id: string;
  run: number;
  at: Time;
  /** app: made here, listed so that a removed note can be brought back. outside: an agent, another editor or another computer. */
  by: "app" | "outside";
  /** The note now. For a removed note the id it had. */
  note: NoteId;
  title: string;
  kind: "new" | "edited" | "moved" | "removed";
  /** moved: the id before. The text may have changed too. */
  from: NoteId | null;
  /** edited and moved. At most 20, each at most 4,000 letters; `cut` when there is more. Empty for new and removed. */
  pieces: Piece[];
  cut: boolean;
  /** new: its gist, or how it began, as it was then. Else "". */
  wrote: string;
  /** From `.minna/runs/`. Only with a reason may the page say "the agent"; otherwise "changed outside Minna". */
  why: string;
  /** The id of the plugin that did it by itself, in a hook. */
  plugin?: string;
  /** The change that undid this one. Undo that one to redo. */
  undone: string | null;
  /** From a terminal, such as by an agent. */
  terminal?: boolean;
  /** Only for a picture, or a file that a plugin shows, whose `note` and `from` are its path, "The house/pictures/tides.png". yes: undo gives the same bytes back.
   *  Otherwise why it cannot. big: it is, or was, over 10 MB. none: there is no copy, for want of room
   *  among the 500 MB that are kept, or because it was only in the cloud or could not be read. */
  picture?: "yes" | "big" | "none";
  /** When it began, if that was some seconds before `at`. */
  began?: Time;
  /** How it was in the middle of the change, oldest first, when that took more than some seconds. `undo` of an id goes back to
   *  it, and leaves the rest of the change as it is. null: one cannot, since it was not there then, or there is no copy. */
  steps?: { id: string | null; at: Time }[];
  /** What came after that time is undone, by that change, and is not in `pieces` or `steps`. Undo `by` to redo. */
  back?: { at: Time; by: string };
  /** When this is undone, or gone back from: the changes that took words from other notes into this one, when those are nowhere now.
   *  Undo them too to have the words back. */
  strays?: string[];
}
export interface Changes {
  list: Change[];
  more: boolean;
  /** Pictures that are there and have no copy, so that a change to them could not be undone: how many, and the first by name. */
  unkept?: { count: number; some: string[] };
}
/** Why a change was not undone. outside: its place leads out of the folder. lost: there is no copy of the picture. copy: none
 *  could be made of the one that is there now, which would then be gone.
 *  Nothing was done, but after full and failed the file may be put back before the history knows, which the next look tells. */
export type Why = "touched" | "words" | "gone" | "taken" | "busy" | "readonly" | "full" | "outside" | "failed" | "lost" | "copy";
export interface Undone extends Done {
  done: { change: string; /** The new change, for redo. */ by: string; note: NoteId }[];
  /** What was done since in other paragraphs stays as it is. In the same one it is `touched`, and all is left alone. Show both. words: a paragraph alone, whose words would then be gone, or there twice. gone: it was new, and is not there any more. `before`: what undo would have given, null if that is no note at all. */
  refused: { change: string; note: NoteId; why: Why; before: string | null; now: string | null }[];
}
export interface Version { version: number; at: Time; by: "app" | "outside" | "undo" | "found"; id: NoteId; gone: boolean; size: number }

// ------------------------------------------------------------------ finding

export interface Hit {
  note: NoteId;
  /** Set when the best place is a question, so a phrase can be shown as itself. */
  question: string | null;
  /** The sentence that matched, at most 300 letters, and the words in it to mark. When the words are not in the sentence, what
   *  they are in comes first: "Coffee: how it works. Adenosine builds up", or "2 July 2026: Took the ferry" for a time. */
  text: string;
  marks: Range[];
  at: Range | null;
}
export interface Found {
  /** Best first, and the newest first of those that are about as good. At most 50. */
  hits: Hit[];
  /** How many notes have the words, also those that are not among the hits. */
  total: number;
  /** Found only by way of the index: "Heating man" leads to ["Lena", "Boiler"]. */
  via: { term: string; see: string[] } | null;
  /** Nothing matched as written, so spelling was forgiven. */
  loose: boolean;
}
/** Everything about some words. core: they are in the title. rest: in the text, the index, or near one of the core (days and news). */
export interface Gathered { core: NoteId[]; rest: NoteId[]; questions: string[] }

// ------------------------------------------------------------------ plugins

export interface PluginInfo {
  /** The folder's name in `.minna/plugins/`: small letters, digits and "-". */
  id: string;
  name: string;
  api: number;
  bundled: boolean;
  /** new: never answered. changed: other code than the approved; the approved copy keeps running. broken: see `error`. */
  state: "new" | "on" | "off" | "changed" | "broken";
  error: string;
  /** Names the exact bytes the person is being asked about. "" when there is nothing to ask. */
  offer: string;
  /** Where the approved copy is served: "/plugins/lamp/3/". Holds main.js, and main.css if `css`. null: not approved. */
  url: string | null;
  css: boolean;
  /** Turned on in this order. */
  since: Time | null;
  /** What it asks for in plugin.json: the names in `powers.ts`. When it is on, it has them. */
  powers: string[];
  /** What the approved copy that runs has. With `state` changed it may differ from what the new one asks for. */
  had: string[];
  /** It comes with Minna and was turned on before it had to be asked about: off until the person has said what it may do. */
  waits: boolean;
  /** The endings in "files" in plugin.json, such as ".canvas", as `powers` and `had`. */
  files: string[];
  shows: string[];
  /** A person has said that it is being made: what is saved in its folder is to run at once. */
  making: boolean;
  /** When a picture of the window was asked for last, by saving `shot.txt` in its folder. Only while it is being made. */
  shot: Time | null;
}
export interface LogEntry { id: number; at: Time; data: Json }

// ------------------------------------------------------------------ events

export interface Changed {
  seq: number;
  /** app: a call from this page. outside: the folder. index: the first reading, or a note that was only filled in. */
  by: "app" | "outside" | "index";
  /** The plugin that made the call, when one did. */
  plugin?: string;
  /** Apply in this order: `renamed`, then `removed`, then `notes`. */
  renamed: { from: NoteId; to: NoteId }[];
  removed: NoteId[];
  /** New and changed ones, whole. Also those whose `near` or `was` changed because of another note. At most 500 per event. */
  notes: Note[];
  /** Ids of the core's own files that changed: ".minna/index", ".minna/data/atlas/places.json". And pictures, by their path. */
  files: NoteId[];
  /** Set when parts changed. */
  parts: Parts | null;
  /** Ask again if you show them. */
  stale: { questions: boolean; index: boolean; changes: boolean; plugins: boolean };
}
export interface Events {
  changed: Changed;
  /** At most five a second. */
  status: Status;
  /** Saving, reading or watching failed with nobody waiting for the answer. */
  trouble: CoreError;
  /** Something waits in `asked`. */
  asked: undefined;
}
/** A link that begins with minna://, or what came after `minna run` in a terminal. Then `link` is "", and it waits for `answered`. */
export interface Call { number: number; link: string; words: string[] }

// ------------------------------------------------------------------ the core

export interface Core {
  /** Synchronous: nothing sent after it returns is missed. Returns the way to stop listening. */
  on<K extends keyof Events>(event: K, run: (value: Events[K]) => void): () => void;

  /** Answers from the database at once, before the folder is looked at. Call again after a reload of the page. */
  start(): Promise<Start>;
  /** Three seconds have gone since the last plugin began or failed, or the window is closed as usual. Until then the next start is a safe one. */
  started(): Promise<void>;
  /** What other programs want, each given once. Ask when there is a folder and the plugins have started, and at each event `asked`. */
  asked(): Promise<Call[]>;
  /** For a terminal. The code is 0 when it was done, 1 when it was not, 2 when the command is wrong. */
  answered(number: number, code: number, text: string): Promise<void>;
  /** Shows the window. */
  painted(): Promise<void>;
  /** The answer to the window event `closing`: all is saved. Without it the window, hidden by then, goes after five seconds. */
  closed(): Promise<void>;
  /** The answer to the window event `ending`: all is saved. Windows waits for it three seconds before it ends. */
  saved(): Promise<void>;
  /** The title bar, and the window's colour at the next start. "#rrggbb". */
  colours(paper: string, ink: string): Promise<void>;

  /** The system's folder dialog. null: cancelled. */
  pickFolder(): Promise<string | null>;
  /** Looks and changes nothing, so the person can say yes to a folder they already have. */
  inspectFolder(path: string): Promise<Look>;
  /** Leaves the old folder, if any, and gives what `start` gives. Creates `.minna` and, if missing, AGENTS.md. Errors: folder, running, newer. */
  openFolder(path: string): Promise<Start>;
  /** Makes "Minna" among the person's documents and opens nothing: go on with `openFolder(path)`. `made` is false when it was
   *  there and has something in it, so ask first. Errors: folder (there is no place for documents), readonly, inside. */
  makeFolder(): Promise<{ path: string; made: boolean }>;
  /** In the system's file manager. The folder for plugins is made if it is missing. Errors: folder. */
  showFolder(which: "notes" | "plugins"): Promise<void>;

  /** Texts in the order asked for; null: missing or with a problem. At most 1,000 ids, else "big". A note not read yet is read now. */
  read(ids: NoteId[]): Promise<(Text | null)[]>;
  /** Pictures as data: addresses, in the order asked for, null if missing or over 10 MB. Only png, jpg, gif, webp, avif and svg in the folder. */
  pictures(of: { note: NoteId; link: string }[]): Promise<(string | null)[]>;
  /** Keeps a png, jpg, gif or webp of at most 10 MB in `pictures/` beside the note, or at the top of the folder for "". Gives the link to write in the text. Errors: big, name (another kind), missing. */
  savePicture(note: NoteId, bytes: Uint8Array): Promise<string>;
  /** Which other files to care for: ["canvas", "pdf"]. From then on they are in `others`, and what is done to them is told and can be
   *  undone, as with pictures. Those that are there already are met in a moment. Error `name`: "md" and pictures are Minna's own.
   *  Those that no plugin that is on names in its `plugin.json`, so that the person has not been told of them, are left out. */
  showEndings(): Promise<void>;
  /** All that have been met, by name. */
  others(): Promise<File[]>;
  /** Its mark, a line end, and then its bytes. Errors: missing, big (100 MB). */
  readOther(id: string): Promise<Uint8Array<ArrayBuffer>>;
  /** As `write`, for all of a file. `mark` is that of what it was made from, and "" for a new file. ok false: somebody else was first, nothing
   *  is written, and `mark` is of what is there. Errors: name (an ending that nobody shows, or a file that runs, such as .bat), big (10 MB before or after, since there must be a
   *  way back), busy, readonly, full. */
  writeOther(id: string, mark: string, bytes: Uint8Array): Promise<Done & { ok: boolean; mark: string; change: string }>;
  /** To another name or folder, which is made if needed, or without `to` to the system's bin. Also for pictures. Nothing that leads to it is
   *  changed. Errors: missing, taken, name (also another ending), big (10 MB, since there must be a way back), busy. */
  moveOther(id: string, to?: string): Promise<Done & { change: string }>;
  /** An empty folder. Nothing happens if it is there. Errors: name, taken (by a file). */
  newFolder(path: string): Promise<void>;
  /** All of them. About 1 MB for 5,000 questions: ask once, and again when `stale.questions`. */
  questions(): Promise<Question[]>;
  index(): Promise<{ list: Term[]; bad: number[] }>;
  /** Of at most 100 parts or words at once, in the same order. */
  gather(about: string[]): Promise<Gathered[]>;
  search(query: string): Promise<Found>;
  /** "This may belong with": at most `count` notes, never news. Takes unfinished text; `except` is the note being written. */
  related(text: string, count: number, except?: NoteId): Promise<NoteId[]>;

  /** The whole text. Same text: ok and no new version. All saves of one sitting become one version. Also for `.minna/data/`,
   *  where a missing file is made when `base` is 0. Errors: missing, busy, readonly, full, big (4 MB). */
  /** `on`: the change this may go on with, so that both are undone as one. Only the note's last change, and at most ten minutes of
   *  writing. Give it only while nothing else has been done since. Otherwise it is a change of its own. */
  /** `draft`: the key of what is kept of the same text, which from then on is only about what was typed after it. */
  write(id: NoteId, base: number, text: string, on?: string, draft?: string): Promise<Saved>;
  /** The name comes from the first line, with " 2" and so on if taken. The core adds `date:` unless the name begins with one. */
  /** `exact`: `folder` is the whole id, and the file gets these very letters. Errors: taken, name, big. */
  create(folder: string, text: string, draft?: string, exact?: boolean): Promise<Saved>;
  /** To another name or folder, which is made if needed. References in other notes, the index and parts follow, all as one change.
   *  Only capital letters may differ. Errors: taken, name, missing, busy. */
  rename(id: NoteId, to: NoteId): Promise<Renamed>;
  /** To the system's bin, and kept in the history. Bring back with `undo` of the change in the answer. */
  remove(id: NoteId, base: number): Promise<(Done & { ok: true; change: string }) | Extract<Saved, { ok: false }>>;
  /** Writes `.minna/parts.md`: known lines are replaced, everything else in the file stays. */
  setParts(base: number, list: Part[]): Promise<Saved>; // its `change` can be undone, though `changes` lists only notes
  /** The person does not want this unsaved text. */
  forget(key: string): Promise<void>;
  /** What is typed and not saved yet. `start` gives it back until it is told that it is saved, with null. */
  draft(key: string, draft: Draft | null): Promise<void>;

  /** Newest first, about 500, but a run from outside is always whole when `by` is "outside"; `more` if there are older ones. */
  changes(since: Time, by?: "app" | "outside"): Promise<Changes>;
  /** A picture before and after such a change, as data: addresses. null: it was not there, or has no copy. */
  pictureSides(change: string): Promise<(string | null)[]>;
  /** One, several, or a whole run. Newest first inside, each note by itself. A removed note comes back; a taken name gets " 2". */
  undo(changes: string[]): Promise<Undone>;
  /** All versions of a note, newest first, also of a removed one. */
  history(id: NoteId): Promise<Version[]>;
  versionText(version: number): Promise<string>;

  /** Kept on this device for this folder, apart from the notes. `owner`: "app" or a plugin's id. The page writes `arrangement` and `remembered` here. */
  settings(owner: string): Promise<Record<string, Json>>;
  /** null takes it away. At most 1 MB, and 20 for "app". The last call for a key wins. */
  setSetting(owner: string, key: string, value: Json): Promise<void>;
  /** Append only, on disk when it resolves. At most 64 kB an entry. There is no call that changes or removes entries. */
  logAppend(owner: string, data: Json[]): Promise<LogEntry[]>;
  /** Oldest first, at most 20,000. Ask again with the last `id` until fewer come. */
  logRead(owner: string, after?: number): Promise<LogEntry[]>;

  /** Bundled ones first. Reads the folder now, so the offers are what is there. */
  plugins(): Promise<PluginInfo[]>;
  /** A person has said yes to this offer. The core keeps those bytes and serves only them, and stops what the copy before had going.
   *  The core asks them itself first, in a window that no plugin can press. After three noes in a row to what a plugin asked for it asks
   *  nothing more for that one, and the person waits a minute. Not when it is being made and asks for no more than it has, nor for one that comes with Minna and has no power. Errors: changed (the folder differs now), power (they said no). */
  pluginAllow(id: string, offer: string): Promise<PluginInfo>;
  pluginDeny(id: string): Promise<PluginInfo>;
  /** Whether it is being made. `on`: the core asks the person, as for a new power. Its powers stay what they are. Errors: power (they said no),
   *  missing, changed (it is not on). */
  pluginMake(id: string, on: boolean): Promise<PluginInfo>;
  /** Puts a picture of the window in `.minna/shot.png`. Errors: power (it is not being made), outside (no picture could be taken). */
  pluginShot(id: string): Promise<void>;
  /** For agents to read. How the plugins are doing: `.minna/errors.txt`. "" when there are none. Or what has become of the pages they
   *  have suggested: `.minna/pages.txt`. "" when there are none, and then the core says so if it is because the file cannot be read. */
  pluginReport(text: string, which?: "pages"): Promise<void>;

  // What `powers.ts` makes into something to use. Each beginning is refused with "power" unless the approved copy of `plugin` has it. `id` is
  // chosen by the page, so that it can be stopped before it has begun: "<this run of the plugin>/<number>". All is stopped by `start`,
  // which means that the page is new, and by `pluginDeny`. At most 1,000 go on at once, 250 for one plugin, and of them 100 and 50 programs.
  /** Answers when the head of the answer is here. `headers` as they are, also several with one name. `timeout`: the longest silence, 0 for any. */
  http(ask: Outside & { method: string; follow: boolean }, body: Uint8Array): Promise<{ status: number; text: string; url: string; headers: [string, string][] }>;
  /** Gives the protocol that was chosen, or "". */
  socket(ask: Outside): Promise<string>;
  /** `size`: columns and rows, in a terminal. Then `powerWrite(id, "size", "[80,24]")` changes it. `folder`: whole, or from the notes folder, and "" is an empty one outside it. Gives its number in the system. Errors: missing (the program or the folder), outside. */
  program(plugin: string, id: string, what: { file: string; args: string[]; folder: string; env: Record<string, string | null>; size?: [number, number] }): Promise<number>;
  /** Other programs on this computer can ask, at 127.0.0.1 and the port, with the key that this gives. `powerRead(id, "", 0)` gives each question:
   *  four bytes with the length of { number, method, path, headers } as JSON, that, and what came with it. `powerWrite(id, "bytes", …)` takes the
   *  answer in the same way, { number, status, headers }. `fresh`: a new key. Errors: taken (the port), name, outside. */
  listen(plugin: string, id: string, port: number, fresh: boolean): Promise<string>;
  // Files outside the notes, for plugins with the power "disk". A path is whole: "C:/Users/me/list.txt". What is in the notes folder or in Minna's own
  // data is refused with "name".
  /** At most 100 MB. */
  fileRead(plugin: string, path: string): Promise<Uint8Array<ArrayBuffer>>;
  /** All of it or nothing, also if the computer stops. Makes the folders that are missing. */
  fileWrite(plugin: string, path: string, bytes: Uint8Array): Promise<void>;
  fileList(plugin: string, path: string): Promise<Listed[]>;
  /** To the system's bin. */
  fileBin(plugin: string, path: string): Promise<void>;
  /** `powerRead` then gives the paths that have changed, as JSON, and waits when there are none. */
  fileWatch(plugin: string, id: string, path: string, deep: boolean): Promise<void>;
  /** In the system's own dialog. "save" only gives a path. null: they chose nothing. */
  fileChoose(plugin: string, what: "file" | "folder" | "save", name: string): Promise<string | null>;
  // For plugins with "desktop".
  /** Made hidden. `file`: a page of the plugin's own. `powerWrite` with "show", "hide" or "toggle". */
  desktopWindow(plugin: string, id: string, file: string, how: Shape): Promise<void>;
  /** `powerRead` gives ["pressed"] each time. Error "taken" if another program has the key. */
  desktopKey(plugin: string, id: string, key: string): Promise<void>;
  /** `powerRead` gives ["pressed"], and Minna comes forward, or ["gone"]. */
  desktopNotify(plugin: string, id: string, title: string, text: string): Promise<void>;
  desktopCopy(plugin: string, text: string): Promise<void>;
  desktopCopied(plugin: string): Promise<string>;
  desktopOpen(plugin: string, what: string): Promise<void>;
  // For plugins with "web". What a page does comes from `powerRead`, as a list of [what, more].
  /** Not seen yet. `keys`: those that Minna takes before the page gets them. */
  webOpen(plugin: string, id: string, url: string, keys: string[]): Promise<void>;
  /** All at once. */
  webPlace(spots: [id: string, Spot][]): Promise<void>;
  /** What there is to do is in `View`. */
  webAct(id: string, what: string, arg: string): Promise<unknown>;
  /** Something of Minna's own is over the page, or not any more. */
  webCover(on: boolean): Promise<void>;
  /** The logins and all else that sites keep in the pages of a plugin, also when it is off. */
  webForget(plugin: string): Promise<void>;
  /** In Windows' own store of secrets, for each plugin its own. null: there is none. */
  secretGet(plugin: string, name: string): Promise<string | null>;
  /** At most 2,560 bytes. null takes it away. */
  secretSet(plugin: string, name: string, value: string | null): Promise<void>;
  /** The next piece, empty at the end. `which`: "out" or "err" of a program. A socket's begins with 1 for text, 2 for bytes and 0 for its end.
   *  `timeout`: the longest silence, 0 for any. For a program it counts only after its end, and then it is no error. */
  powerRead(id: string, which: string, timeout: number): Promise<Uint8Array<ArrayBuffer>>;
  powerWrite(id: string, how: string, bytes: Uint8Array): Promise<void>;
  /** The number a program ended with. null: it was stopped. */
  powerWait(id: string): Promise<number | null>;
  /** One thing, or a whole run. */
  powerStop(id: string): Promise<void>;
}
export interface Rect { x: number; y: number; width: number; height: number }
/** In the units of CSS, as `getBoundingClientRect` gives them. */
export interface Spot extends Rect { /** The size of what is in it, 1 unless it was changed. From 0.25 to 5. */ zoom?: number; /** What is outside this is not seen. */ cut?: Rect }
export interface Shape {
  /** In the units of CSS. 400 and 300 unless you say. */
  width?: number;
  height?: number;
  title?: string;
  /** With the system's bar and border, so that the person can move it, make it larger and close it. */
  frame?: boolean;
  /** Over all other windows, unless you say false. */
  top?: boolean;
  /** It stays when the person goes on with something else. */
  stay?: boolean;
}
export interface Listed { name: string; path: string; folder: boolean; size: number; changed: Time }
export interface Outside { plugin: string; id: string; url: string; headers: [string, string][]; timeout: number }

// ------------------------------------------------------------------ the real one, over Tauri

type Told = { [K in keyof Events]: { event: K; value: Events[K] } }[keyof Events];
const listeners: { [K in keyof Events]: Set<(value: Events[K]) => void> } = { changed: new Set(), status: new Set(), trouble: new Set(), asked: new Set() };

const by = () => (who()?.listed ? who()!.id : undefined);

/** The highest `seq` heard, and the answers that wait for theirs. */
let heard = 0;
let waiting: { seq: number; go: () => void }[] = [];
function hear(seq: number) {
  heard = Math.max(heard, seq);
  const ready = waiting.filter((w) => w.seq <= heard);
  waiting = waiting.filter((w) => w.seq > heard);
  for (const w of ready) w.go();
}

function tell({ event, value }: Told) {
  if (event === "changed" && value.by === "app") value.plugin = doing;
  for (const run of listeners[event]) (run as (value: Told["value"]) => void)(value);
  if (event === "changed") hear(value.seq);
}

/** Half an emoji, as a cut in the middle of one leaves it, cannot be sent at all. */
function whole<T>(value: T): T;
function whole(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed();
  if (Array.isArray(value)) return value.map(whole);
  if (value === null || typeof value !== "object" || value instanceof Channel || value instanceof Uint8Array) return value;
  if ("toJSON" in value) return whole((value.toJSON as () => unknown)()); // a rectangle of the browser has nothing of its own to copy
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, whole(v)]));
}

/** Past the line, for what must come through whatever else is asked for. What fails before it reaches our own code answers with a plain text. */
async function first<T>(command: string, args = {}, headers?: Record<string, string>): Promise<T> {
  try {
    return await invoke<T>(command, whole(args), headers && { headers });
  } catch (e) {
    throw typeof e === "object" && e && "code" in e ? e : ({ code: "inside", message: String(e) } satisfies CoreError);
  }
}
function call<T>(command: string, args = {}, headers?: Record<string, string>): Promise<T> {
  // What goes on by itself for long has a limit in the core.
  const long = /^(power|http|socket|program|file|desktop|secret)/.test(command);
  // Minna's own too: a plugin that goes round for ever can make her ask without end, and a save would come after all of it.
  return inLine(long ? 1000 : 128, () => first<T>(command, args, headers), !long);
}

/** Which page this is. The core refuses what one that has gone still asks for. */
let page = 0;
/** The core sends its events here. A channel keeps their order and needs no permission of its own. */
async function begin(command: string, args = {}) {
  const events = new Channel<Told>();
  events.onmessage = tell;
  const start = await call<Start>(command, { ...args, events });
  // One that asks more than once at a time may hear the first answer last.
  page = Math.max(page, start.page);
  hear(start.seq);
  return start;
}

/** Calls that change something go one at a time, and answer after their event. */
let last: Promise<unknown> = Promise.resolve();
let doing: string | undefined;
function change<T>(command: string, args: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  const plugin = who()?.id;
  // Few, since they go one at a time anyway, and the person's comes after those that are let in.
  return inLine(2, () => inTurn<T>(plugin, command, args, headers));
}
function inTurn<T>(plugin: string | undefined, command: string, args: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  const next = last.then(async () => {
    doing = plugin;
    try {
      const done = await first<T & { seq?: number }>(command, args, headers);
      if (done?.seq && done.seq > heard) await new Promise<void>((go) => waiting.push({ seq: done.seq!, go }));
      return done;
    } finally {
      doing = undefined;
    }
  });
  last = next.catch(() => {});
  return next;
}

const tauri: Core = {
  on(event, run) {
    listeners[event].add(run);
    return () => void listeners[event].delete(run);
  },
  start: () => begin("start"),
  started: () => first("started"),
  asked: () => first("asked"),
  answered: (number, code, text) => first("answered", { number, code, text }),
  painted: () => call("painted"),
  closed: () => first("closed"),
  saved: () => first("saved"),
  colours: (paper, ink) => call("colours", { paper, ink }),
  pickFolder: () => call("pick_folder"),
  inspectFolder: (path) => call("inspect_folder", { path }),
  makeFolder: () => call("make_folder"),
  showFolder: (which) => call("show_folder", { which }),
  openFolder: (path) => begin("open_folder", { path }),
  read: (ids) => call("read", { ids }),
  pictures: (of) => call("pictures", { of }),
  // The bytes go as they are, since a list of numbers would take seconds.
  savePicture: (note, bytes) => call("save_picture", bytes, { note: encodeURIComponent(note) }),
  showEndings: () => call("show_endings"),
  others: () => call("others"),
  readOther: (id) => call("read_other", { id }).then((all) => new Uint8Array(all as ArrayBuffer)),
  writeOther: (id, base, bytes) => change("write_other", bytes, { id: encodeURIComponent(id), base, by: by() ?? "" }),
  moveOther: (id, to) => change("move_other", { id, to, by: by() }),
  newFolder: (path) => call("new_folder", { path }),
  questions: () => call("questions"),
  index: () => call("index"),
  gather: (about) => call("gather", { about }),
  search: (query) => call("search", { query }),
  related: (text, count, except) => call("related", { text, count, except }),
  write: (id, base, text, on, draft) => change("write", { id, base, text, on, draft, by: by() }),
  create: (folder, text, draft, exact) => change("create", { folder, text, draft, exact, by: by() }),
  rename: (id, to) => change("rename", { id, to, by: by() }),
  remove: (id, base) => change("remove", { id, base, by: by() }),
  setParts: (base, list) => change("set_parts", { base, list }),
  forget: (key) => change("forget", { key }),
  draft: (key, draft) => (who() ? call("draft", { key, draft }) : first("draft", { key, draft })),
  changes: (since, by) => call("changes", { since, by }),
  pictureSides: (change) => call("picture_sides", { change }),
  undo: (changes) => change("undo", { changes }),
  history: (id) => call("history", { id }),
  versionText: (version) => call("version_text", { version }),
  settings: (owner) => call("settings", { owner }),
  setSetting: (owner, key, value) => change("set_setting", { owner, key, value }),
  logAppend: (owner, data) => change("log_append", { owner, data }),
  logRead: (owner, after) => call("log_read", { owner, after }),
  plugins: () => call("plugins"),
  pluginAllow: (id, offer) => call("plugin_allow", { id, offer, by: who()?.id }),
  pluginDeny: (id) => change("plugin_deny", { id }),
  pluginMake: (id, on) => call("plugin_make", { id, on, by: who()?.id }),
  pluginShot: (id) => call("plugin_shot", { id }),
  pluginReport: (text, which) => call("plugin_report", { text, which }),
  http: (ask, body) => call("http", body, { ask: encodeURIComponent(JSON.stringify({ ...ask, page }).toWellFormed()) }),
  socket: (ask) => call("socket", { ask, page }),
  program: (plugin, id, what) => call("program", { page, plugin, id, what }),
  listen: (plugin, id, port, fresh) => call("listen", { page, plugin, id, port, fresh }),
  fileRead: async (plugin, path) => new Uint8Array((await call("file_read", { plugin, path })) as ArrayBuffer),
  fileWrite: (plugin, path, bytes) => call("file_write", bytes, { plugin, path: encodeURIComponent(path.toWellFormed()) }),
  fileList: (plugin, path) => call("file_list", { plugin, path }),
  fileBin: (plugin, path) => call("file_bin", { plugin, path }),
  fileWatch: (plugin, id, path, deep) => call("file_watch", { page, plugin, id, path, deep }),
  fileChoose: (plugin, what, name) => call("file_choose", { plugin, what, name }),
  desktopWindow: (plugin, id, file, how) => call("desktop_window", { page, plugin, id, file, how }),
  desktopKey: (plugin, id, key) => call("desktop_key", { page, plugin, id, key }),
  desktopNotify: (plugin, id, title, text) => call("desktop_notify", { page, plugin, id, title, text }),
  desktopCopy: (plugin, text) => call("desktop_copy", { plugin, text }),
  desktopCopied: (plugin) => call("desktop_copied", { plugin }),
  desktopOpen: (plugin, what) => call("desktop_open", { plugin, what }),
  webOpen: (plugin, id, url, keys) => call("web_open", { page, plugin, id, url, keys }),
  webPlace: (spots) => call("web_place", { spots }),
  webAct: (id, what, arg) => call("web_act", { id, what, arg }),
  webCover: (on) => call("web_cover", { on }),
  webForget: (plugin) => call("web_forget", { plugin }),
  secretGet: (plugin, name) => call("secret_get", { plugin, name }),
  secretSet: (plugin, name, value) => call("secret_set", { plugin, name, value }),
  powerRead: async (id, which, timeout) => new Uint8Array((await call("power_read", { id, which, timeout })) as ArrayBuffer),
  powerWrite: (id, how, bytes) => call("power_write", bytes, { id, how }),
  powerWait: (id) => call("power_wait", { id }),
  powerStop: (id) => call("power_stop", { id }),
};

/** An ordinary browser gets the example notes. They are left out of the real app. */
export const core: Core = import.meta.env.MODE === "production" || isTauri() ? tauri : (await import("./core-demo.ts")).demo;
