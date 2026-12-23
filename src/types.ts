import type { Change, Core, Found, Json, LogEntry, Note, NoteId, Part, Question, Saved, Term, Undone } from "./core.ts";
export type * from "./core.ts";

// ------------------------------------------------------------------ the arrangement

/** A page is a tree of rows and columns. Every leaf holds one or more sheets, `on` is the one that shows. */
export type Node = { t: "leaf"; id: string; on: number; tabs: Sheet[] } | { t: "row" | "col"; size: number[]; kids: Node[] };
export type Leaf = Extract<Node, { t: "leaf" }>;
/** Without a `form` a sheet takes the form of its part. */
export interface Sheet { id: string; form?: string; part?: string; note?: NoteId; query?: string; hue?: number | null; data?: Json }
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
export interface Arrangement {
  pages: Page[];
  look: LookValues & { id: string };
  /** Which plugin's entry a person has chosen, where several add the same one: { "piece:shell": "atlas" }. */
  use: Record<string, string>;
  /** What plugins keep and want to be undoable, by their id. */
  plugins: Record<string, Json>;
  column: boolean;
}
/** What is chosen, and the notes that belong to it. `from` is the sheet it was chosen in. */
export interface Pick { label: string; notes: NoteId[]; word?: string; from?: string; only?: boolean }
/** At most two buttons. */
export interface Message { text: string; actions: { title: string; run(): void }[] }

// ------------------------------------------------------------------ what a plugin, and the app itself, can add

export interface Handle<P> { update?(props: P): void; stop?(): void }
export interface View<P> { id: string; title?: string; mount(el: HTMLElement, props: P): Handle<P> | void }
export interface Entries {
  // Each piece has props of its own, so their type is left open.
  piece: View<any>;
  layout: View<{ page: Page }>;
  form: View<{ sheet: Sheet; w: number; h: number }> & {
    fits?(notes: Note[]): boolean;
    /** The smallest comfortable size, heading included. */
    least?: [w: number, h: number];
    /** What it shows at which size, smallest first, by the `w` and `h` it is given: [["Headline", 0, 0], ["Front page", 480, 458]].
     *  The page tells it while a border is pulled, and lets no sheet fall to a smaller one when a note opens beside it. */
    sizes?: [title: string, w: number, h: number][];
  };
  /** `key`: "Ctrl z", "Alt Shift ArrowLeft", "/". */
  command: { id: string; title: string; key?: string; run(arg?: unknown): void };
  look: { id: string; title: string; vars?: Record<string, string>; dark?: Record<string, string>; values?: Partial<LookValues> };
}
export type Kind = keyof Entries;
export type ViewKind = "piece" | "layout" | "form";
/** What an area's `index.ts` exports a list of. */
export type Entry = { [K in Kind]: [kind: K, entry: Entries[K]] }[Kind];

/** All data is plain: read it, never edit it. */
export interface State {
  readonly arrangement: Arrangement;
  readonly remembered: Record<string, Json>;
  /** The open page's id. */
  readonly page: string;
  readonly pick: Pick | null;
}

export interface Minna {
  readonly api: 1;
  readonly id: string;
  /** Aborted when the plugin stops. */
  readonly signal: AbortSignal;
  /** The address of a file in the plugin's own folder. */
  url(file: string): string;
  /** The same id replaces, a new id adds. */
  add<K extends Kind>(kind: K, entry: Entries[K]): () => void;
  get<K extends Kind>(kind: K, id: string): Entries[K] | undefined;
  list<K extends Kind>(kind: K): Entries[K][];
  show(kind: ViewKind, id: string, el: HTMLElement, props?: object): Required<Handle<any>>;
  run(command: string, arg?: unknown): void;
  /** Runs again whenever any state read inside `read` changes. */
  watch<T>(read: () => T, run: (value: T) => void): () => void;
  readonly state: State;
  /** One undo step. */
  change(say: string, edit: (draft: Arrangement) => void): void;
  undo(): void;
  redo(): void;
  go(page: string): void;
  choose(pick: Pick | null): void;
  /** Kept on this device, without undo. Begin the key with the plugin's id. null takes it away. */
  remember(key: string, value: Json): void;
  /** A message at the foot of the window. */
  say(text: string, ...actions: Message["actions"]): void;
  readonly notes: {
    /** Newest first. */
    readonly all: Note[];
    readonly parts: Part[];
    /** Also finds a note by an earlier id. */
    get(id: NoteId): Note | undefined;
    /** undefined while it is fetched, "" if there is none. Also for ".minna/data/<plugin id>/places.json". */
    text(id: NoteId): string | undefined;
    /** The notes of a part. */
    of(part: string): Note[];
    /** The part a note lies in. */
    partOf(note: Note): Part | undefined;
    /** The notes it leads to, and those that lead to it. */
    links(id: NoteId): Note[];
    readonly index: Term[];
    search(query: string): Promise<Found>;
    save(id: NoteId, text: string): Promise<Saved>;
    create(text: string): Promise<Saved>;
    remove(id: NoteId): Promise<void>;
  };
  readonly questions: {
    /** False while they are fetched the first time, so that "none" is not said too early. */
    readonly ready: boolean;
    readonly all: Question[];
    /** How well each is known, from 0 to 1, by the question's id. */
    readonly known: Record<string, number>;
    know(known: Record<string, number>): void;
  };
  readonly changes: {
    /** What was done outside Minna, newest first. */
    readonly all: Change[];
    undo(ids: string[]): Promise<Undone>;
  };
  readonly log: { append(data: Json): Promise<void>; read(): Promise<LogEntry[]> };
  /** Everything the app itself can call. */
  readonly core: Core;
}
/** Not async: a plugin's entries must exist before the first frame. */
export interface Plugin { start(minna: Minna): (() => void) | void }
