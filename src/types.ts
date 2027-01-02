import type { Change, Core, File, Found, Json, LogEntry, Note, NoteId, Part, Question, Renamed, Saved, Term, Undone } from "./core.ts";
export type * from "./core.ts";
import type { Powers } from "./powers.ts";
export type * from "./powers.ts";

// ------------------------------------------------------------------ the arrangement

/** A page is a tree of rows and columns. Every leaf holds one or more sheets, `on` is the one that shows. */
export type Node = { t: "leaf"; id: string; on: number; tabs: Sheet[] } | { t: "row" | "col"; size: number[]; kids: Node[] };
export type Leaf = Extract<Node, { t: "leaf" }>;
/** Without a `form` a sheet takes the form of its part. A `title` in its `data` is its name. `from`: the sheet it came from, by its id. On a wall
 *  it gets free room beside that one, is as large, and there is a thin line between them. */
export interface Sheet { id: string; from?: string; form?: string; part?: string; note?: NoteId; query?: string; hue?: number | null; data?: Json }
/** `data` belongs to the layouts, by their id. */
export interface Page { id: string; name: string; layout: string; root: Node | null; data?: Record<string, Json> }
export interface LookValues {
  mode: "auto" | "light" | "dark";
  hue: number;
  /** No colour at all. */
  ink: boolean;
  face: "plain" | "book" | "narrow";
  /** The letters in notes. */
  read: "book" | "plain";
  /** A colour for every part. */
  paint: boolean;
  /** 0 to 3. */
  size: number;
  /** Room around things: 0 to 2, where 2 is airy. */
  dense: number;
}
export type Look = LookValues & { id: string };
/** One side of a life, such as work or a language. It chooses what is shown, and the notes are the same in all of them. */
export interface Space {
  id: string;
  name: string;
  /** The ids of its parts. Without it, all of them. */
  parts?: string[];
  /** Those of the open space are in the arrangement itself. */
  pages?: Page[];
  look?: Look;
}
export interface Arrangement {
  /** Those of the open space. */
  pages: Page[];
  look: Look;
  /** In their order, and which of them is open. Neither is there until somebody has made a second one. */
  spaces?: Space[];
  space?: string;
  /** Which plugin's entry a person has chosen, where several add the same one: { "piece:shell": "atlas" }. */
  use: Record<string, string>;
  /** What plugins keep and want to be undoable, by their id. A plugin has nothing here, undefined, until it has put it there with `change`:
   *    minna.change("Six glasses a day", (draft) => { draft.plugins.water = { goal: 6 }; });
   *    const { goal } = minna.state.arrangement.plugins.water ?? { goal: 8 }; */
  plugins: Record<string, Json>;
  column: boolean;
  /** What a person has said yes or no to of what an agent has suggested: see `offers`. */
  answered?: Record<string, string[]>;
}
/** What is chosen, and the notes that belong to it. `from` is the sheet it was chosen in. */
export interface Pick { label: string; notes: NoteId[]; /** If there are more than those. */ total?: number; word?: string; from?: string; only?: boolean }
/** At most two buttons. */
export interface Message { text: string; actions: { title: string; run(): void }[] }

// ------------------------------------------------------------------ what a plugin, and the app itself, can add

/**
 * What a plugin's views can count on in the page, apart from the app's code. Everything else may change.
 *   classes      .btn   .btn.alt   .link   .tool
 *   colours      --bg --ink --sub --line --hover   --blue --soft --pen --del   --panel --psub (on it)
 *   letters      --face (sheets)   --read (notes)   and  --p, the room at the sides
 *   data-note    the note an element stands for. It can be pulled, and gets data-lit when it belongs to what is chosen
 *   data-drag    anything else that can be pulled onto a page: "part:italian", "find:words", "form:quiz"
 *   data-panel   on a form's outermost element: the whole sheet is a strong colour with white text
 *
 * A form also has a page of its own, "form:<id>". The sheet on it has the page's id, and what `go` was given is in its `sheet.data`:
 *   export function start(minna) {
 *     minna.add("form", {
 *       id: "hello",
 *       mount(el, { sheet, opened }) {
 *         const input = el.appendChild(document.createElement("input"));
 *         input.value = sheet.data?.name ?? "";
 *         if (opened) input.focus();
 *       },
 *     });
 *     minna.add("command", { id: "hello", title: "Say hello", run: () => minna.go("form:hello", { name: "Ada" }) });
 *   }
 */
export interface Handle<P> { update?(props: P): void; stop?(): void }
export interface View<P> { id: string; title?: string; mount(el: HTMLElement, props: P): Handle<P> | void }
export interface Entries {
  // Each piece has props of its own, so their type is left open.
  piece: View<any>;
  layout: View<{ page: Page }>;
  /** `opened`: a person has just gone to the page this sheet fills, or opened Minna there. True in the first props, or in an
   *  `update` when it was open already. Take the focus then, and not otherwise. It is told once: an `update` without it follows at once,
   *  as one does whenever the sheet or its size changes. So `update` must keep what somebody has written or begun. */
  form: View<{ sheet: Sheet; w: number; h: number; opened?: boolean }> & {
    fits?(notes: Note[]): boolean;
    /** A few words below its title under "Add", which also finds it by them. */
    more?: string;
    /** The smallest comfortable size, heading included. */
    least?: [w: number, h: number];
    /** What it shows at which size, smallest first, by the `w` and `h` it is given: [["Headline", 0, 0], ["Front page", 480, 458]].
     *  The page tells it while a border is pulled, and lets no sheet fall to a smaller one when a note opens beside it. */
    sizes?: [title: string, w: number, h: number][];
    /** Whether it will have `data-panel`, asked before it is drawn, so that the sheet has its colour from the first frame. */
    panel?(sheet: Sheet, w: number, h: number): boolean;
    /** The address of a picture of it, `data:` or a file of the plugin's, for a wall so far away that the form is not drawn. It lies under its
     *  name, whole in its width. `icon` is one too, small beside the name. */
    afar?(sheet: Sheet): string | { picture?: string; icon?: string } | undefined;
    /** For any form where something waits for the person: how much, told beside its name in the column. It is asked often, so it must be cheap. */
    waits?(): number;
  };
  /** `key`: "Ctrl z", "Alt Shift ArrowLeft", "/ or Ctrl f". `at`: where Minna shows a button or a line in a menu for it. */
  /** `more`: other words that "Find" knows it by. */
  command: { id: string; title: string; more?: string; key?: string; at?: Place | Place[]; run(arg?: unknown): void };
  look: { id: string; title: string; vars?: Record<string, string>; dark?: Record<string, string>; values?: Partial<LookValues> };
  /** Something small beside what is there: under the text of every note that is open, or in the bar at the top. `note` is
   *  missing in the bar, and in a note that is just being begun. */
  extra: View<{ note?: NoteId }> & { at: "note" | "bar" };
  /** Letters in the text that look different, and nothing else: CSS says how, with `::highlight(<id>)`. Asked for each paragraph,
   *  item and cell when it has changed, and for all when any state it read has. `text` is as it is read, without the signs of Markdown. */
  mark: { id: string; find(text: string, type: TextType, note?: NoteId): Iterable<readonly [from: number, to: number, beside?: string]> };
  /** A button, a field or anything else in a line, in the place of the letters that `find` gives, as for a mark. Those letters are in the file and
   *  show again while the caret is in their paragraph. `[at, at]` takes the place of nothing. A piece of a link or a picture stays as it is. */
  inline: View<Inline> & { find(text: string, type: TextType, note?: NoteId): Iterable<readonly [from: number, to: number]> };
  /** Draws a block in the text in its own way. The block's text shows again while the caret is in it: then it is `open`. */
  drawing: View<Block & { open: boolean }> & { fits(block: Block): boolean };
  /** Shows files that are no notes, such as ".canvas". `id` is the ending, in small letters. Of several with one ending the last wins, as with
   *  everything else, and the person can choose. ".md" and pictures are Minna's own. `update` comes when the size is another. */
  /** `at`: the link that opened it led to a place in it, `[[Manual.pdf#page=3]]`. Another object at each press, so compare with ===. */
  file: View<{ file: string; w: number; h: number; at?: { place: string } }>;
  /** Something done when something happens to a note, or now and then. Whatever it changes is told in "What changed", by the plugin's name, and
   *  so is all else that a plugin with a hook does to notes and files. None is asked about what its own plugin does.
   *  `before`: a note is about to be moved or removed, which waits for at most 300 ms, or was written. The words are in the file by then, and a
   *  text that is given back within a second is saved in their place, unless somebody has written on meanwhile. Then it is asked again.
   *  `after`: it is done, by anybody, also outside Minna. `tick`: every so many seconds, at least 10. */
  hook: Hook;
  /** Functions for other plugins, which find them with `minna.get("tool", id)`. There each gives a promise, whatever it gives here. It fails
   *  if the function throws, or when either of the two plugins stops before the answer is here. */
  tool: { id: string; title?: string; [name: string]: any };
  /** For other programs. `terminal`: `minna run <id> some words` in a terminal, by an agent or the person. What it gives is printed, and what
   *  is no text as JSON. If it throws, that is printed, and the program has failed. At most two minutes.
   *  `link`: minna://run/<id>?front=sol&back=sun gives { front: "sol", back: "sun" }. Any page on the web can have such a link, so the person is
   *  asked first, each time. What a plugin with one of these does to notes is told in "What changed", by its name. */
  outside: { id: string; title?: string; more?: string; terminal?(words: string[]): unknown; link?(given: Record<string, string>): void };
  /** What a person can choose about the plugin, drawn by Minna in Settings. `id` is the plugin's own. Read them with `minna.settings`.
   *  `more` is a line above them: how one begins, for whoever has just turned it on. */
  settings: { id: string; more?: string; fields: Field[] };
  /** What may come next while somebody writes. `before` is what stands before the caret in its paragraph. */
  suggest: { id: string; offer(before: string, note?: NoteId): Offer | null | undefined | Promise<Offer | null | undefined> };
}
export interface Field {
  id: string;
  title?: string;
  /** A sentence below the title. */
  more?: string;
  /** `switch` is true or false, `list` some texts, `note` the id of a note, and `folder` one such as "The house/Papers". The last two may be "". */
  type: "text" | "number" | "switch" | "choice" | "list" | "note" | "folder" | "secret";
  /** The standard value: until a person has chosen, and when what is kept does not fit. A `secret` has none. */
  value?: string | number | boolean | string[];
  /** For a choice: ["small", "large"], or with what a person sees [["s", "Small"], ["l", "Large"]]. */
  options?: (string | [value: string, title: string])[];
  /** For a number. */
  min?: number;
  max?: number;
  step?: number;
}
export interface Hook {
  id: string;
  before?(deed: Deed): string | void | Promise<string | void>;
  after?(deed: Deed): void | Promise<void>;
  every?: number;
  tick?(): void | Promise<void>;
}
export interface Deed {
  kind: "save" | "make" | "move" | "remove";
  /** For a move, where it was. */
  note: NoteId;
  /** Only for a move. */
  to?: NoteId;
  /** All of the file. Only before a save or for a new note. */
  text?: string;
  /** app: the person, here. outside: an agent or another program. Else the id of a plugin. */
  by: string;
}
export type Kind = keyof Entries;
export type ViewKind = "piece" | "layout" | "form" | "extra" | "drawing" | "inline" | "file";
/** Where a command can be offered, and what its `run` gets there.
 *    bar     a button at the top     nothing
 *    page    the page's menu         nothing
 *    sheet   the menu of a sheet     the sheet
 *    note    below a note            its id
 *    words   when words are chosen   the note's id
 *    line    "+" at an empty line    the note's id
 *    part    the menu of a part      the part, with its `folders`
 *  With the right button or the menu key:
 *    list    a note anywhere but in a text    its id
 *    link    a link in a text        { to, leads, note }: as it is written, the id it leads to if there is one, and the note it stands in
 *    tag     #word in a text         { tag, note }: without the #, and the note it stands in */
export type Place = "bar" | "page" | "sheet" | "note" | "words" | "line" | "part" | "list" | "link" | "tag";
export type TextType = "p" | "h" | "li" | "quote" | "code" | "raw" | "cell";
/** `embed` is a paragraph that is only ![[name]] or ![](name). `raw` is such as $$ and HTML. */
export interface Block {
  type: "code" | "embed" | "quote" | "table" | "raw";
  /** The language of code, and what an embed leads to. Otherwise "". */
  name: string;
  /** What is in the code. For others the Markdown, signs and all. */
  text: string;
  note?: NoteId;
}
export interface Inline {
  /** The letters it stands for. Another text comes in an `update`. */
  text: string;
  type: TextType;
  note?: NoteId;
  /** Writes Markdown in the place of those letters, as one step to undo, also when the note is only read. Throws if it is called from `mount` or `update`. */
  put(markdown: string): void;
}
export interface Offer {
  /** The end of `before` that the choice takes the place of, such as ":smi". */
  instead: string;
  /** `text` is Markdown, and nothing if it is missing. `run` comes after it. */
  options: { title: string; more?: string; text?: string; run?(): void }[];
}
/** A place in a text: which of `lines`, from 0, and how many letters into its `text`. */
export interface Where {
  line: number;
  at: number;
}
/** A paragraph, heading, item or cell, or all of a piece of code. */
export interface Line {
  readonly type: TextType;
  /** Without the signs of Markdown. A picture is one letter. */
  readonly text: string;
  /** Of a heading, 1 to 6. */
  readonly level?: number;
  /** Of an item, from 0. */
  readonly depth?: number;
  /** Of an item with a box. */
  readonly done?: boolean;
}
/** The text somebody writes in now. */
export interface Hand {
  /** Missing until a new note is kept. */
  readonly note?: NoteId;
  /** What stands before the caret in its paragraph. */
  readonly before: string;
  /** What is chosen, as Markdown, or as it stands in code. "" if nothing is. */
  readonly chosen: string;
  /** Writes Markdown at the place this was read at, instead of just what was chosen there, wherever the caret is now and
   *  whatever has changed around it. The next one goes on after it. One undo step each, or one for all that is written inside `minna.together`. Throws, and writes nothing, if those
   *  words are gone or changed, if the person has undone what it wrote, if only a part of a table or of code was chosen with more, if the note is not open for writing any more, or if it is called from `find`, `fits`, `offer`,
   *  `mount` or `update`. */
  put(markdown: string): void;
  /** All of the text as it is now. */
  readonly lines: Line[];
  /** Where the caret was, or what was chosen begins and ends, by now. null when it is gone. */
  readonly from: Where | null;
  readonly to: Where | null;
  /** The same in the window, in pixels, for something shown there. Without width if nothing is chosen. */
  readonly box: { x: number; y: number; width: number; height: number } | null;
  /** The same for another place, or for what stands between two, to read, write at or go to. The caret stays. Throws if there is no such line. */
  at(from: Where, to?: Where): Hand;
  /** The caret goes there, or chooses what is there, and the page follows. Throws as `put` does. */
  go(): void;
}
/** What an area's `index.ts` exports a list of. */
export type Entry = { [K in Kind]: [kind: K, entry: Entries[K]] }[Kind];

/** All data is plain: read it, never edit it. */
export interface State {
  readonly arrangement: Arrangement;
  readonly remembered: Record<string, Json>;
  /** The open page's id. */
  readonly page: string;
  /** Whether the window is dark now, also when it follows the computer. */
  readonly dark: boolean;
  readonly pick: Pick | null;
}

export interface Minna extends Powers {
  readonly api: 1;
  readonly id: string;
  /** The fields that it has added with the kind `settings`. */
  readonly settings: {
    /** Always a value of the right type. `watch` follows it.
     *  For a `secret` never what it is, only a mark that is another each time it is changed: "" when there is none, undefined until that is
     *  known. `await minna.secrets.get(id)` gives what it is. */
    get(id: string): any;
    /** One undo step. undefined: the standard value again. A function gets what is there just when it is written, which
     *  another may have changed since you read it. Not for a `secret`: `minna.secrets.set(id, text)`, which has no undo. */
    set(id: string, value: Json | undefined | ((now: any) => Json | undefined)): Promise<void>;
  };
  /** Aborted when the plugin has stopped. From then on it can still read, and everything else below does nothing and gives a promise that fails. */
  readonly signal: AbortSignal;
  /** The address of a file in the plugin's own folder. */
  url(file: string): string;
  /** The same id replaces, a new id adds. */
  add<K extends Kind>(kind: K, entry: Entries[K]): () => void;
  get<K extends Kind>(kind: K, id: string): Entries[K] | undefined;
  list<K extends Kind>(kind: K): Entries[K][];
  show(kind: ViewKind, id: string, el: HTMLElement, props?: object): Required<Handle<any>>;
  run(command: string, arg?: unknown): void;
  /** Runs again whenever any state read inside `read` changes. The app's state, that is: signals of a plugin's own are not followed. */
  watch<T>(read: () => T, run: (value: T) => void): () => void;
  /** `run` is called before the plugin stops: when the window closes, when another folder is opened, when it is turned off or gets new files.
   *  What it does or promises is waited for, at most two seconds, and until then everything here works. */
  leaving(run: () => unknown): () => void;
  readonly state: State;
  /** The text somebody writes in, or did last if it is still open for writing. Ask when it is needed: `watch` does not follow it. */
  readonly writing: Hand | null;
  /** One undo step. What a person chooses is best kept with `settings`. A plugin has three more places to keep things:
   *    change     what a person has decided and may want to undo, such as a goal: in `draft.plugins[id]`
   *    remember   where they were, such as what is open or half written. The latest is all there is
   *    log        what has happened and is never changed, such as every answer. Counted together when needed */
  change(say: string, edit: (draft: Arrangement) => void): void;
  /** Makes one undo step of all that `run` does, such as a new note and the sheet it is put in. */
  together(say: string, run: () => Promise<void>): Promise<void>;
  undo(): void;
  redo(): void;
  /** `data` is given to the sheet that a page such as "form:quiz" is made of. null goes back to the page before, with its data.
   *  Going to a page that one has come through is walking back to it too: null then leads to the page before that one. */
  go(page: string | null, data?: Json): void;
  choose(pick: Pick | null): void;
  /** Kept on this device, without undo. Begin the key with the plugin's id. null takes it away. */
  remember(key: string, value: Json): void;
  /** A message at the foot of the window. */
  say(text: string, ...actions: Message["actions"]): void;
  /** What is dragged can be let go of on `el`. `over` is asked in each frame what that would do: `what` is "note:<id>", "part:<id>" and so on.
   *  It shows `says` after the name, and a frame around `at` (or `el`). Nothing: it is the page's. */
  drop(el: HTMLElement, over: (what: string, x: number, y: number) => { says: string; at?: Element; drop(): void } | null | undefined): () => void;
  readonly notes: {
    /** Newest first. */
    readonly all: Note[];
    readonly parts: Part[];
    /** Those of the open space, and last those that no space has. Go to another with `minna.run("space", id)`: `state.arrangement.spaces`. */
    readonly here: Part[];
    /** Also finds a note by an earlier id. */
    get(id: NoteId): Note | undefined;
    /** undefined while it is fetched, "" if there is none. Also for ".minna/data/<plugin id>/places.json". */
    text(id: NoteId): string | undefined;
    /** All front matter as it is meant: numbers, true and false, null, lists and objects in several levels. undefined while it is fetched, {} if
     *  there is none. The names at the top are in small letters. What cannot be understood is a text, as written. */
    properties(id: NoteId): { [name: string]: any } | undefined;
    /** The notes of a part. */
    of(part: string): Note[];
    /** The part a note lies in. */
    partOf(note: Note): Part | undefined;
    /** The notes it leads to, and those that lead to it. */
    links(id: NoteId): Note[];
    readonly index: Term[];
    search(query: string): Promise<Found>;
    /** `head` is that of the text it was made from: without it, the one `text` gave last. */
    save(id: NoteId, text: string, head?: number): Promise<Saved>;
    /** One thing in the front matter, such as "read", and nothing else: `null` takes it away. For a note that somebody writes in too. Lists and
     *  objects may have several levels. A function gets what is there as `properties` gives it, just when it is written. */
    set(id: NoteId, key: string, value: Json | undefined | ((now: any) => Json | undefined)): Promise<Saved>;
    /** Without a folder it goes to the inbox. */
    create(text: string, folder?: string): Promise<Saved>;
    /** With this very name, "Diary/2027-01-02", and not a letter more in the file, as `create` does. Error: taken. */
    make(id: NoteId, text: string): Promise<Saved>;
    /** To another name or folder. What leads to it follows. */
    rename(id: NoteId, to: NoteId): Promise<Renamed>;
    remove(id: NoteId): Promise<void>;
  };
  /** Files with the endings that plugins show. */
  readonly files: {
    /** By name. `mark` is another one when somebody has changed the file, so `watch` it. */
    readonly all: File[];
    /** By its path, or its name alone. */
    get(link: string): File | undefined;
    /** At most 100 MB. */
    read(id: string): Promise<{ mark: string; bytes: Uint8Array<ArrayBuffer> }>;
    /** Whole or not at all, at most 10 MB. `mark` is that of what it was made from, and is left out for a new file. If the answer has
     *  ok false, somebody else was first and nothing is saved: read again. One undo step. */
    save(id: string, data: string | Uint8Array, mark?: string): Promise<{ ok: boolean; mark: string }>;
    /** To another name or folder, which is made if needed, with the same ending. Links to it are not changed. Also for pictures, as
     *  `remove`. At most 10 MB. One undo step. Errors: missing, taken, name, big, busy. */
    move(id: string, to: string): Promise<void>;
    /** To the bin. One undo step. */
    remove(id: string): Promise<void>;
    /** An empty folder, and those it lies in. */
    folder(path: string): Promise<void>;
  };
  readonly questions: {
    /** False while they are fetched the first time, so that "none" is not said too early. */
    readonly ready: boolean;
    readonly all: Question[];
    /** How well each is known, from 0 to 1, by the question's id. */
    readonly known: Record<string, number>;
    /** Adds to what this plugin has told. It is gone when the plugin stops. */
    know(known: Record<string, number>): void;
  };
  readonly changes: {
    /** What was done outside Minna, newest first. */
    readonly all: Change[];
    undo(ids: string[]): Promise<Undone>;
  };
  readonly log: {
    /** Gives the entry as it was stored, with its id and time. */
    append(data: Json): Promise<LogEntry>;
    read(): Promise<LogEntry[]>;
  };
  /** Everything the app itself can call. */
  readonly core: Core;
}
/** Not async: a plugin's entries must exist before the first frame. */
export interface Plugin { start(minna: Minna): (() => void) | void }
