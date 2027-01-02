import type { Call, Change, Core, CoreError, Draft, ErrorCode, Events, Found, Json, LogEntry, Note, NoteId, Part, PluginInfo, Question, Range, Start, Term, Text } from "./core.ts";
import { who } from "./who.ts";
import { merge } from "./write/versions.ts";
import json from "../tests/demo.json"; // what the Rust core makes of tests/folder.txt

/**
 * The core in memory, with example notes, for an ordinary browser. It never reads Markdown: after a write only the text,
 * the title and the beginning are new. What is done here is kept in localStorage; `localStorage.clear()` begins again.
 */
interface Demo {
  notes: Note[];
  /** By id, whole files. Also those of notes that a change has removed. */
  texts: Record<NoteId, string>;
  parts: Part[];
  questions: Question[];
  index: Term[];
  changes: Change[];
}
/** A note as it was or became. null: there was none. */
type Side = { note: Note; text: string } | null;
interface World extends Demo {
  partsHead: number;
  files: Record<NoteId, Text>;
  sides: Record<string, [before: Side, after: Side]>;
  /** What `setParts` replaced, by the change's id. */
  oldParts: Record<string, Part[]>;
  /** The change that last undid another one, by that one's id. */
  undid?: Record<string, string>;
  settings: Record<string, Record<string, Json>>;
  log: Record<string, LogEntry[]>;
  allowed: Record<string, number>;
  /** One that was on before it had to be asked about. */
  waits?: string;
  folder: string | null;
}

const demo_ = json as unknown as Demo;
// The example folder has one drawing, so other notes get theirs here: [file, what it shows].
const drawings = import.meta.glob<string>("./drawings/*.svg", { eager: true, query: "?raw", import: "default" });
const drawn: Record<string, [link: string, text: string]> = {
  "Tidal turbine": ["tides", "A month of tides. The highest come when the Sun and Moon line up."],
  "Why there are two tides": ["tides", "A month of tides. The highest come when the Sun and Moon line up."],
  "Bakers compare": ["crumbs", "Ninety loaves, ninety crumbs."],
  "Guessing wrong": ["recall", "Every time you recall something, you forget it more slowly."],
  "Why we forget": ["recall", "Every time you recall something, you forget it more slowly."],
  "Lisbon adds early ferries": ["river", "The first boat leaves before six."],
  "A week in Lisbon": ["river", "First light over the water."],
};
const svg = (link: string) => {
  const file = drawings[`./${link.replace("../", "")}`];
  return file ? `data:image/svg+xml,${encodeURIComponent(file)}` : null;
};
for (const n of demo_.notes) {
  const found = Object.entries(drawn).find(([title]) => n.title.startsWith(title))?.[1];
  if (!found || n.picture) continue;
  n.picture = { link: `drawings/${found[0]}.svg`, text: found[1] };
  // Also in the text, under the title, and what is said about places further down follows.
  const text = demo_.texts[n.id]!;
  const at = /^# .*\n/m.exec(text)!;
  const line = `\n![${found[1]}](${n.picture.link})\n`;
  const from = at.index + at[0].length;
  demo_.texts[n.id] = text.slice(0, from) + line + text.slice(from);
  const move = (range: Range | null) => range && range[0] >= from && (range[0] += line.length, range[1] += line.length);
  demo_.questions.forEach((q) => q.note === n.id && move(q.at));
  demo_.index.forEach((t) => t.refs.forEach((r) => r.note === n.id && move(r.at)));
  demo_.changes.forEach((c) => c.note === n.id && c.pieces.forEach((p) => move(p.at)));
}
const KEY = `minna demo 2 ${JSON.stringify(demo_).length}`; // other example notes begin again
const store = globalThis.localStorage as Storage | undefined; // not in Node

/** `?first` in the address shows the first start. */
const first = /[?&]first\b/.test(globalThis.location?.search ?? "");
// ?running: Minna has the folder open already. ?away: its drive is not connected until the page gets the event "plugged".
const running = /[?&]running\b/.test(globalThis.location?.search ?? "");
let away = /[?&]away\b/.test(globalThis.location?.search ?? "");
function begin(): World {
  const saved = store?.getItem(KEY);
  if (saved) return JSON.parse(saved);
  const d = structuredClone(demo_);
  const side = (note: Note | undefined, text: string): Side => (note ? { note, text } : null);
  const sides: World["sides"] = {};
  for (const c of d.changes) {
    const note = d.notes.find((n) => n.id === c.note);
    const text = d.texts[c.note]!;
    let was = text;
    for (const p of c.pieces) was = p.after === null ? `${was}\n${p.before}\n` : was.replace(p.before === null ? `\n${p.after}\n` : p.after, () => p.before ?? "");
    const before =
      c.kind === "edited" ? side(note, was) : c.kind === "moved" ? side(placed({ ...note!, id: c.from! }), text) : c.kind === "removed" ? side(written(blank(c.note), text), text) : null;
    sides[c.id] = [before, side(note, text)];
  }
  const sheet = (part: string) => ({ t: "leaf", id: part, on: 0, tabs: [{ id: part, part }] });
  const lisbon = "People and places/A week in Lisbon";
  const pages = [
    { id: "today", name: "Today", layout: "tidy", root: { t: "row", size: [0.6, 0.4], kids: [
      { t: "col", size: [0.58, 0.42], kids: [sheet("news"), sheet("diary")] },
      { t: "col", size: [0.37, 0.315, 0.315], kids: [sheet("italian"), sheet("house"), sheet("rest")] },
    ] } },
    { id: "lisbon", name: "Back to Lisbon", layout: "tidy", root: { t: "row", size: [0.6, 0.4], kids: [
      { ...sheet("diary"), id: "lisbon-diary" },
      { t: "col", size: [0.5, 0.5], kids: [{ t: "leaf", id: "lisbon-note", on: 0, tabs: [{ id: "lisbon-note", form: "note", note: lisbon }] }, { ...sheet("news"), id: "lisbon-news" }] },
    ] } },
  ];
  return { ...d, partsHead: 1, files: {}, sides, oldParts: {}, settings: { app: { arrangement: { pages } as unknown as Json } }, log: {}, allowed: {}, folder: first ? null : "Documents/Minna" };
}

// ------------------------------------------------------------------ notes

const blank = (id: NoteId): Note => ({
  id, was: [], head: 0, title: "", untitled: true, folder: "", date: "", kind: "note", span: null, question: "", gist: "",
  source: "", because: "", near: [], meta: {}, start: "", words: 0, picture: null, problem: "",
});
const placed = (note: Note): Note => ({ ...note, folder: note.id.includes("/") ? note.id.slice(0, note.id.lastIndexOf("/")) : "" });
const titled = (text: string) => /^---\n(?:[^]*\n)?title: ("?)(.+)\1\n[^]*?---\n/.exec(text)?.[2];
const body = (text: string) => text.replace(/^---\n[^]*?\n---\n/, "").trim();
/** The front matter, in its plain forms. */
function metaOf(text: string) {
  const front = /^---\r?\n(?:([^]*?)\r?\n)?---(?:\r?\n|$)/.exec(text)?.[1];
  const unquoted = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, "$2");
  // A link is what it leads to, but alone on its line it stays as it is written.
  const bare = (s: string) => unquoted(s).replace(/^\[\[([^\]|#]+)[^\]]*\]\]$/, "$1");
  const meta: Note["meta"] = {};
  let name = "";
  for (const line of front?.split(/\r?\n/) ?? []) {
    const [, key, value = ""] = /^([\p{L}\p{N}_][\p{L}\p{N}_ -]*):(?!\/\/)(.*)$/u.exec(line) ?? [];
    const [, item] = /^\s*- (.*)$/.exec(line) ?? [];
    const list = /^\[(?!\[)(.*)\]$/.exec(value.trim())?.[1];
    if (key) meta[(name = key.trim().toLowerCase())] = list === undefined ? (/^\s*\[\[/.test(value) ? value.trim() : bare(value)) : list.split(",").map(bare).filter(Boolean);
    else if (item && name) meta[name] = [meta[name] || [], bare(item)].flat();
  }
  return front === undefined ? undefined : meta;
}
function written(note: Note, text: string): Note {
  const all = body(text);
  const heading = /^# +(.+)/m.exec(all);
  const named = titled(text) ?? heading?.[1];
  const title = named ?? all.split("\n")[0]!;
  const start = (named ? all : all.slice(title.length > 200 ? Math.max(title.lastIndexOf(" ", 200), 0) || 200 : title.length)).replace(/^#.*$|!\[.*?\]\(.*?\)/gm, "").replace(/^(Q: |A: |.* :: ).*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 200);
  const day = /^\d{4}-\d\d-\d\d/.exec(note.id.split("/").pop()!)?.[0];
  const date = /^date: (.+)$/m.exec(text)?.[1] ?? day ?? note.date;
  return placed({ ...note, meta: metaOf(text) ?? note.meta, kind: day && note.kind === "note" ? "day" : note.kind, title: title.slice(0, 200) || note.id.split("/").pop()!, untitled: !named, start, date, words: all.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length });
}

/** Files that a plugin shows. A test changes them as another program does. */
const others = new Map<string, { mark: string; bytes: Uint8Array<ArrayBuffer> }>();
const endings = () => plugins().flatMap((p) => p.shows.map((e) => e.slice(1)));
const fileUndo = new Map<string, () => number>();
const letters = (s: string) => new TextEncoder().encode(s);
function putFile(id: string, bytes: Uint8Array, by: "app" | "outside" = "app") {
  const mark = `m${++count}`;
  others.set(id, { mark, bytes: new Uint8Array(bytes) });
  return { mark, seq: emit({ files: [id], by }) };
}
/** Until the page is loaded again. */
const pasted: Record<string, string> = {};
const world = begin();
let seq = 1;
let count = Math.max(...[...world.changes.map((c) => c.id), ...Object.keys(world.oldParts)].map(Number));
/** When the writing in a change began. */
const began: Record<string, number> = {};

const fail = (code: ErrorCode, message: string): never => {
  throw { code, message } satisfies CoreError;
};
const noteOf = (id: NoteId) => world.notes.find((n) => n.id === id);
const sideOf = (id: NoteId): Side => {
  const note = noteOf(id);
  return note ? { note, text: world.texts[id]! } : null;
};
function put(side: Side, id: NoteId) {
  world.notes = world.notes.filter((n) => n.id !== id && n.id !== side?.note.id);
  if (!side) return;
  world.notes.push(side.note);
  world.texts[side.note.id] = side.text;
}

const listeners: { [K in keyof Events]: Set<(value: Events[K]) => void> } = { changed: new Set(), status: new Set(), trouble: new Set(), asked: new Set() };
/** Keeps everything, and tells the page what is new. */
function emit(more: Partial<Events["changed"]>, stale: Partial<Events["changed"]["stale"]> = {}) {
  store?.setItem(KEY, JSON.stringify(world));
  const event: Events["changed"] = { seq: ++seq, by: "app", ...((more.by ?? "app") === "app" && { plugin: who()?.id }), renamed: [], removed: [], notes: [], files: [], parts: null, ...more, stale: { questions: false, index: false, changes: true, plugins: false, ...stale } };
  for (const run of listeners.changed) run(event);
  return seq;
}

/** Puts `after` where `before` was, and lists it as a change. `on`: as in `write`. */
function make(before: Side, after: Side, more: Partial<Change> = {}, on?: string) {
  const by = who();
  if (by?.listed) more = { ...more, by: "outside", plugin: by.id };
  const now = (after ?? before)!.note;
  const kind = !before ? "new" : !after ? "removed" : before.note.id !== after.note.id ? "moved" : "edited";
  put(after, (before ?? after)!.note.id);
  const last = world.changes.find((c) => c.note === now.id);
  if (last && last.id === on && Date.now() - began[on]! < 600_000) {
    Object.assign(last, { at: Date.now(), title: now.title });
    world.sides[last.id]![1] = after;
    return last;
  }
  const change: Change = {
    id: String(++count), run: count, at: Date.now(), by: "app", note: now.id, title: now.title, kind, from: kind === "moved" ? before!.note.id : null,
    pieces: kind === "edited" ? [{ before: body(before!.text), after: body(after!.text), at: null, from: null }] : [], cut: false, wrote: kind === "new" ? after!.note.start || after!.note.title : "", why: "", undone: null, ...more,
  };
  world.changes.unshift(change);
  world.sides[change.id] = [before, after];
  if (/new|edited/.test(kind) && !("undone" in more)) began[change.id] = change.at;
  return change;
}
/** The undo that holds, if this change is undone now. */
function undone(id: string) {
  let last = id;
  let times = 0;
  for (; world.undid?.[last]; times++) last = world.undid[last]!;
  return times % 2 ? last : null;
}
function undid(change: string, by: string, note: NoteId) {
  (world.undid ??= {})[change] = by;
  for (const c of world.changes) c.undone = undone(c.id);
  return { change, by, note };
}
function tell(before: Side, after: Side, by: Change["by"] = "app") {
  const [from, to] = [before?.note.id, after?.note.id];
  return emit({ by, renamed: from && to && from !== to ? [{ from, to }] : [], removed: from && !to ? [from] : [], notes: after ? [after.note] : [] });
}

function replaceParts(list: Part[]) {
  const change = String(++count);
  world.oldParts[change] = world.parts;
  world.parts = list;
  world.partsHead++;
  return { change, seq: emit({ files: [".minna/parts"], parts: { head: world.partsHead, list, bad: [] } }, { changes: false }) };
}

// ------------------------------------------------------------------ finding

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const words = (s: string) => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const DULL = new Set("a an the is are was were be of to in on at by from with about as or if so do does did have has had can what when where how why who which i me my we our you your he she it they his her for and that this there find show".split(" "));
const wanted = (q: string) => {
  const all = words(q);
  const real = all.filter((w, i) => !DULL.has(w) && !(/^(write|wrote|written)$/.test(w) && /^(i|have)$/.test(all[i - 1] ?? "")) && !(/^(notes|everything)$/.test(w) && /^(about|from|on|in)$/.test(all[i + 1] ?? "")));
  return real.length ? real : all;
};
const MONTHS = "january february march april may june july august september october november december".split(" ");
/** The days that "july", "14 october", "2025" or "last week" stand for, without the rest that the core knows. */
function time(q: string): ((date: string) => boolean) | null {
  const all = words(q).filter((w) => !/^(in|on|from|of|notes|the)$/.test(w));
  const month = MONTHS.findIndex((m) => all.includes(m)) + 1;
  const [day, year] = [all.find((w) => /^\d{1,2}$/.test(w)), all.find((w) => /^(19|20)\d\d$/.test(w))];
  if (all.join(" ") === "last week") {
    const at = (days: number) => new Date(Date.now() - days * 864e5).toLocaleDateString("sv-SE");
    const since = (new Date().getDay() + 6) % 7; // Monday
    return (date) => date >= at(since + 7) && date <= at(since + 1);
  }
  if (all.length !== +!!month + +!!day + +!!year || (day && !month) || !(month || year)) return null;
  return (date) => (!year || date.startsWith(year)) && (!month || +date.slice(5, 7) === month) && (!day || +date.slice(8) === +day);
}
const said = (date: string) => `${+date.slice(8)} ${MONTHS[+date.slice(5, 7) - 1]!.replace(/^./, (c) => c.toUpperCase())} ${date.slice(0, 4)}`;
/** At most one letter wrong, missing, added or swapped with the next. */
function near(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}
const like = (word: string, want: string, loose: boolean) => word.startsWith(want) || (loose && want.length > 3 && near(word, want));

/** The first sentence with one of the words, and where they are in it. */
function snippet(text: string, want: string[], loose: boolean) {
  const plain = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "");
  const sentences = plain.split(/(?<=[.?!])\s+|\n+/).filter((s) => s && !s.startsWith("#"));
  const found = sentences.find((s) => words(s).some((w) => want.some((x) => like(w, x, loose)))) ?? sentences[0] ?? "";
  const marks = [...found.matchAll(/[\p{L}\p{N}]+/gu)].filter((m) => want.some((x) => like(fold(m[0]), x, loose))).map((m): Range => [m.index, m.index + m[0].length]);
  return { text: found.slice(0, 300), marks: marks.filter(([, to]) => to <= 300) };
}

function search(query: string, loose = false): Found {
  const want = wanted(query);
  if (!want.length) return { hits: [], total: 0, via: null, loose: false };
  const when = time(query);
  const dated = (n: Note) => !!when?.(n.date);
  const own = (n: Note) => n.kind === "day" || "date" in n.meta || /^\d{4}-/.test(n.id.split("/").pop()!);
  const all = (s: string) => want.every((x) => words(s).some((w) => like(w, x, loose)));
  const score = new Map<NoteId, number>();
  const add = (id: NoteId, n: number) => score.set(id, (score.get(id) ?? 0) + n);
  for (const n of world.notes) {
    const text = body(world.texts[n.id]!);
    if (all(n.title)) add(n.id, 10);
    if (all(`${n.question} ${n.gist}`)) add(n.id, 5);
    if (all(`${n.title} ${n.question} ${n.gist} ${text}`)) add(n.id, 3);
    if (dated(n)) add(n.id, n.kind === "day" ? 40 + +n.date.replaceAll("-", "") / 1e8 : own(n) ? 2 : 0.1);
  }
  const refs = (t: Term, n: number) => t.refs.forEach((r) => noteOf(r.note) && add(r.note, n));
  let via: Found["via"] = null;
  for (const t of world.index.filter((t) => all(t.term))) {
    refs(t, 14);
    if (t.refs.length) continue;
    for (const s of world.index.filter((s) => t.see.includes(s.term))) refs(s, 10);
    via = { term: t.term, see: t.see };
  }
  if (!score.size && !loose) return search(query, true);
  // Nothing has all of it. Then a word few notes have says more than one that many have.
  if (!score.size && want.length > 1)
    for (const x of want) {
      const some = world.notes.filter((n) => words(`${n.title} ${n.question} ${n.gist} ${body(world.texts[n.id]!)}`).some((w) => like(w, x, false)));
      for (const n of some) add(n.id, Math.log(world.notes.length / some.length) * (words(n.title).some((w) => like(w, x, false)) ? 3 : 1));
    }
  const show = via ? via.see.flatMap(words) : want;
  const hits = [...score].sort((a, b) => b[1] - a[1] || noteOf(b[0])!.date.localeCompare(noteOf(a[0])!.date)).slice(0, 50).map(([note]) => {
    const phrase = world.questions.find((q) => q.note === note && q.kind === "pair" && all(`${q.front} ${q.back}`));
    const at = { note, question: phrase?.id ?? null, at: phrase?.at ?? null };
    const found = snippet(phrase ? `${phrase.front} ${phrase.back}` : body(world.texts[note]!), show, loose);
    const n = noteOf(note)!;
    // What the words are in, when it is not the text.
    const indexed = world.index.flatMap((t) => (all(t.term) ? t.refs.filter((r) => r.note === note).map((r) => `${t.term}: ${r.label}`) : []))[0];
    const why = dated(n) ? said(n.date) : !found.marks.length && !all(n.title) ? indexed : "";
    return { ...at, ...(why ? snippet(`${why}: ${found.text}`, show, loose) : found) };
  });
  return { hits, total: loose ? hits.length : score.size, via, loose };
}

function gather(about: string) {
  const want = wanted(about).map((w) => (w.length > 4 ? w.replace(/s$/, "") : w));
  const on = (s: string) => want.length > 0 && want.every((x) => words(s).some((w) => (x.length > 3 ? w.startsWith(x) : w === x)));
  const core = world.notes.filter((n) => n.kind === "note" && on(n.title)).map((n) => n.id);
  const indexed = new Set(world.index.filter((t) => on(t.term)).flatMap((t) => t.refs.map((r) => r.note)));
  const rest = world.notes.filter((n) => !core.includes(n.id) && (indexed.has(n.id) || on(`${n.title} ${n.question} ${n.gist} ${body(world.texts[n.id]!)}`) || (n.kind !== "note" && n.near.some((id) => core.includes(id)))));
  return { core, rest: rest.map((n) => n.id), questions: world.questions.filter((q) => on(`${q.front} ${q.back} ${q.when}`)).map((q) => q.id) };
}

// ------------------------------------------------------------------ plugins

// Those of the app, then the examples that the tests use.
const files = Object.entries(import.meta.glob<{ id: string; name: string; api: number; on?: boolean; powers?: string[]; files?: string[] }>(["./plugins/*/plugin.json", "../examples/*/plugin.json", "../tests/plugins/*/plugin.json"], { eager: true, import: "default" }));
const made = new Set<string>();
const plugins = (): PluginInfo[] =>
  files.map(([path, p]) => {
    const bundled = path.startsWith("./");
    const since = world.allowed[p.id] ?? (bundled && p.on !== false ? 0 : -1); // -1: off
    const on = since >= 0;
    return { id: p.id, name: p.name, api: p.api, bundled, state: on ? "on" : p.id in world.allowed ? "off" : "new", error: "", offer: on || bundled ? "" : "1", url: on ? `/plugins/${p.id}/1/` : null, css: !bundled, since: on ? since : null, powers: p.powers ?? [], had: (on && p.powers) || [], files: p.files ?? [], shows: (on && p.files) || [], waits: world.waits === p.id && !(p.id in world.allowed), making: on && made.has(p.id), shot: null };
  });
function allow(id: string, since: number) {
  world.allowed[id] = since;
  emit({}, { changes: false, plugins: true });
  return plugins().find((p) => p.id === id) ?? fail("missing", id);
}

// ------------------------------------------------------------------ outside Minna, where nothing is real

const may = (id: string, power: string) => plugins().find((p) => p.id === id)?.had.includes(power) || fail("power", `the plugin "${id}" may not use "${power}"`);
/** What is going on: the pieces that wait to be read, null for the end, and who waits for one. */
interface Going { pieces: Record<string, (Uint8Array | null)[]>; wake: Set<() => void>; code: number | null | undefined; url?: string; watch?: string; small?: string; key?: string; leaves?: boolean; by?: string }
const going = new Map<string, Going>();
const hold = (id: string, pieces: Going["pieces"] = {}) => (going.set(id, { pieces, wake: new Set(), code: undefined }), going.get(id)!);
const gone = () => fail("missing", "it has been stopped");
function woken(g: Going) {
  const all = [...g.wake];
  g.wake.clear();
  for (const go of all) go();
}
async function next<T>(id: string, look: (g: Going) => T | undefined, timeout = 0): Promise<T> {
  const until = timeout && Date.now() + timeout;
  for (;;) {
    const g = going.get(id) ?? gone();
    const found = look(g);
    if (found !== undefined) return found;
    if (until && Date.now() >= until) fail("late", "no answer");
    await new Promise<void>((go) => {
      const timer = until ? setTimeout(go, until - Date.now()) : undefined;
      g.wake.add(() => (clearTimeout(timer), go()));
    });
  }
}
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
let calls = 0;
/** What tests look at and press, in place of the computer's own: nothing here touches the real clipboard, keys or windows. */
const outside = {
  site: undefined as ((url: string, headers: Record<string, string>) => { status?: number; headers?: Record<string, string>; body?: string } | undefined) | undefined,
  /** What a test's own program does, instead of "echo". */
  run: undefined as ((file: string, args: string[], env: Record<string, string | null>) => Promise<{ code: number; out: string; err: string }>) | undefined,
  ask: undefined as ((path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; headers: Record<string, string>; text: string }>) | undefined,
  told: {} as Record<number, { status: number; headers: Record<string, string>; text: string }>,
  /** As after an upgrade. */
  upgraded(id: string) {
    world.waits = id;
    emit({}, { changes: false, plugins: true });
  },
  calls: [] as Call[],
  answers: {} as Record<number, [code: number, text: string]>,
  /** As a browser does with a link, or a terminal with `minna run`. */
  call(what: string | string[]) {
    const number = ++calls;
    outside.calls.push({ number, link: typeof what === "string" ? what : "", words: typeof what === "string" ? [] : what });
    for (const run of listeners.asked) run(undefined);
    return number;
  },
  windows: {} as Record<string, string>,
  /** What was done with web pages, and what a test says that one of them does. */
  web: [] as unknown[],
  happens(url: string, ...all: [string, unknown][]) {
    // One that it opens can do things too.
    for (const [what, more] of all) if (what === "new") hold((more as { id: string }).id, { "": [] }).url = (more as { url: string }).url;
    for (const g of going.values()) if (g.url === url) (g.pieces[""]!.push(letters(JSON.stringify(all))), woken(g));
  },
  /** What is in a web page: "page" and "chosen". */
  words: {} as Record<string, unknown>,
  /** Web pages that are there now. */
  pages: () => [...going.values()].filter((g) => g.url).length,
  copied: "",
  /** `kept`: from before this page. */
  secrets: ((globalThis as { kept?: object }).kept ?? {}) as Record<string, string>,
  said: [] as string[],
  opened: [] as string[],
  press(key: string) {
    for (const g of going.values()) if (g.key === key) (g.pieces[""]!.push(letters('["pressed"]')), woken(g));
  },
};
Object.assign(globalThis, { computer: outside });
/** One drive, "C:/". What is under "C:/Notes" cannot be reached. */
const disk = new Map<string, Uint8Array>([["C:/Lists/shopping.txt", letters("milk")]]);
const place = (plugin: string, path: string) => (may(plugin, "disk"), /^C:\/(?!Notes(\/|$))/.test(path) ? path : fail("name", `${path} cannot be reached`));
/** Those who watch hear it. */
function moved(path: string) {
  for (const g of going.values()) if (g.watch && path.startsWith(g.watch)) (g.pieces[""]!.push(letters(JSON.stringify([path]))), woken(g));
}

// ------------------------------------------------------------------ the core

/** What is kept is from now on only about what was typed after this. */
function savedFrom(key: string | undefined, id: NoteId, head: number, base: string) {
  const kept = key && store?.getItem(key);
  if (kept) store!.setItem(key, JSON.stringify({ ...JSON.parse(kept), id, head, base }));
}

const start = (): Start => ({
  folder: world.folder,
  seq,
  page: 1,
  status: { phase: "ready", done: world.notes.length, total: world.notes.length },
  notes: world.folder ? world.notes : [],
  parts: { head: world.partsHead, list: world.folder ? world.parts : [], bad: [] },
  unsaved: [],
  safe: "",
  fell: false,
  typing: false,
  drafts: Object.fromEntries(Object.keys(store ?? {}).filter((key) => key.startsWith("minna writing ")).map((key) => [key, JSON.parse(store!.getItem(key)!) as Draft])),
  repaired: "",
  ...(away && { status: { phase: "away", done: 0, total: 0 }, notes: [], parts: { head: 0, list: [], bad: [] }, unsaved: [] }),
});

if (away)
  addEventListener("plugged", () => {
    away = false;
    history.replaceState(null, "", location.pathname);
    for (const run of listeners.status) run(start().status);
  });

export const demo: Core = {
  on(event, run) {
    listeners[event].add(run);
    return () => void listeners[event].delete(run);
  },
  start: async () => (running ? fail("running", "") : start()),
  started: async () => {},
  asked: async () => outside.calls.splice(0),
  answered: async (number, code, text) => void (outside.answers[number] = [code, text]),
  painted: async () => {},
  closed: async () => {},
  saved: async () => {},
  colours: async () => {},
  pickFolder: async () => "Documents/Minna",
  inspectFolder: async (path) => ({ path, notes: world.notes.length, more: false, cloud: false, refused: "" }),
  makeFolder: async () => ({ path: "Documents/Minna", made: true }),
  showFolder: async () => {},
  async openFolder(path) {
    world.folder = path;
    store?.setItem(KEY, JSON.stringify(world));
    return start();
  },

  read: async (ids) => ids.map((id) => world.files[id] ?? (noteOf(id) ? { id, head: noteOf(id)!.head, text: world.texts[id]! } : null)),
  pictures: async (of) => of.map(({ link }) => pasted[link] ?? svg(link)),
  async savePicture(note, bytes) {
    if (note && !noteOf(note)) fail("missing", note);
    if (bytes.length > 10 << 20) fail("big", "a picture may be 10 MB");
    const text = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
    const kind = /^\x89PNG/.test(text) ? "png" : /^\xff\xd8\xff/.test(text) ? "jpeg" : /^GIF8/.test(text) ? "gif" : /^RIFF[^]{4}WEBP/.test(text) ? "webp" : fail("name", "not a png, jpg, gif or webp");
    const link = `pictures/${new Date().toLocaleDateString("sv-SE")}-${Object.keys(pasted).length + 1}.${kind === "jpeg" ? "jpg" : kind}`;
    pasted[link] = `data:image/${kind};base64,${btoa(text)}`;
    return link;
  },
  showEndings: async () => {},
  others: async () => [...others].filter(([id]) => endings().includes(id.split(".").pop()!)).map(([id, { mark, bytes }]) => ({ id, mark, size: bytes.length })).sort((a, b) => a.id.localeCompare(b.id)),
  async readOther(id) {
    const { mark, bytes } = others.get(id) ?? fail("missing", id);
    return new Uint8Array([...letters(`${mark}\n`), ...bytes]);
  },
  /** With the mark "outside" as another program does it. */
  async writeOther(id, mark, bytes) {
    if (mark === "outside") return { ok: true, change: "", ...putFile(id, bytes, mark) };
    if (!endings().includes(id.split(".").pop()!)) fail("name", id);
    const now = others.get(id)?.mark ?? "";
    if (mark !== now) return { ok: false, mark: now, change: "", seq };
    const old = others.get(id);
    const saved = putFile(id, bytes);
    const change = String(count);
    fileUndo.set(change, () => (old ? putFile(id, old.bytes).seq : (others.delete(id), emit({ files: [id] }))));
    return { ok: true, change, ...saved };
  },
  async moveOther(id, to) {
    const old = others.get(id) ?? fail("missing", id);
    if (to !== undefined && to.split(".").pop() !== id.split(".").pop()) fail("name", to);
    if (to !== undefined && others.has(to)) fail("taken", to);
    const turn = (from: string | undefined, goal: string | undefined): number => {
      if (from !== undefined) others.delete(from);
      if (goal !== undefined) others.set(goal, old);
      fileUndo.set(String(count + 1), () => turn(goal, from));
      return emit({ files: [from, goal].filter((f) => f !== undefined) });
    };
    const at = turn(id, to);
    return { change: String(++count), seq: at };
  },
  newFolder: async () => {},
  questions: async () => world.questions,
  index: async () => ({ list: world.index, bad: [] }),
  gather: async (about) => about.map(gather),
  search: async (query) => search(query),
  async related(text, count, except) {
    const want = [...new Set(wanted(text).filter((w) => w.length > 3))];
    const some = world.notes.filter((n) => n.kind !== "news" && n.id !== except).map((n) => {
      const [title, all] = [words(n.title), words(world.texts[n.id]!)];
      return { id: n.id, score: want.reduce((sum, x) => sum + (title.some((w) => w.startsWith(x)) ? 4 : all.some((w) => w.startsWith(x)) ? 1 : 0), 0) };
    });
    return some.filter((s) => s.score > 2).sort((a, b) => b.score - a.score).slice(0, count).map((s) => s.id);
  },

  async write(id, base, text, on, draft) {
    if (id.startsWith(".minna/")) {
      const now = world.files[id];
      if ((now?.head ?? 0) !== base) return { ok: false, id, head: now?.head ?? 0, text: now?.text ?? null };
      if (now?.text === text) return { ok: true, id, head: base, change: "", seq };
      const put = (text: string | undefined) => {
        const head = (world.files[id]?.head ?? 0) + 1;
        if (text === undefined) delete world.files[id];
        else world.files[id] = { id, head, text };
        return emit({ files: [id] });
      };
      // Undoing it is a change too, with the next number, and has the way back again.
      const swap = (text: string | undefined): number => {
        const was = world.files[id]?.text;
        fileUndo.set(String(count + 1), () => swap(was));
        return put(text);
      };
      const at = swap(text);
      const change = String(++count);
      return { ok: true, id, head: base + 1, change, seq: at };
    }
    const before = sideOf(id) ?? fail("missing", id);
    const { note } = before!;
    if (note.head !== base) return { ok: false, id, head: note.head, text: before!.text };
    if (before!.text === text) return { ok: true, id, head: base, change: "", seq };
    const after = { note: { ...written(note, text), head: base + 1 }, text };
    const by = on === "outside" ? on : "app"; // a test may write as another program does
    const change = make(before, after, { by }, on).id;
    savedFrom(draft, id, base + 1, text);
    return { ok: true, id, head: base + 1, change, seq: tell(before, after, by) };
  },
  async create(folder, text, draft, exact) {
    if (exact) {
      if (noteOf(folder)) fail("taken", folder);
      const after = { note: { ...written(blank(folder), text), head: 1 }, text };
      return { ok: true, id: folder, head: 1, change: make(null, after).id, seq: tell(null, after) };
    }
    const day = new Date().toLocaleDateString("sv-SE"); // 2026-12-22
    const line = (titled(text) ?? body(text).split("\n")[0]!).replace(/^#+ /, "").replace(/[<>:"/\\|?*]/g, "").slice(0, 80).replace(/[. ]+$/, "") || "Note";
    const at = folder && `${folder}/`;
    let id = at + line;
    for (let i = 2; noteOf(id); i++) id = `${at}${line} ${i}`;
    const front = metaOf(text);
    const dated = front && ("date" in front || /^\d{4}-\d\d-\d\d$/.test(line));
    const whole = dated ? text : front ? text.replace("\n", `\ndate: ${day}\n`) : `---\ndate: ${day}\n---\n${text}`;
    const after = { note: { ...written(blank(id), whole), head: 1 }, text: whole };
    const change = make(null, after).id;
    savedFrom(draft, id, 0, text); // it has a date too, which is still to be read
    return { ok: true, id, head: 1, change, seq: tell(null, after) };
  },
  async rename(id, to) {
    const before = sideOf(id) ?? fail("missing", id);
    if (noteOf(to)) fail("taken", to);
    const { note, text } = before!;
    const after = { note: placed({ ...note, id: to, was: [...note.was, id], head: note.head + 1 }), text };
    const change = make(before, after).id;
    return { id: to, change, updated: [], left: [], seq: tell(before, after) };
  },
  async remove(id, base) {
    const before = sideOf(id) ?? fail("missing", id);
    if (before!.note.head !== base) return { ok: false, id, head: before!.note.head, text: before!.text };
    const change = make(before, null).id;
    return { ok: true, change, seq: tell(before, null) };
  },
  async setParts(base, list) {
    const id = ".minna/parts";
    if (base !== world.partsHead) return { ok: false, id, head: world.partsHead, text: "" };
    return { ok: true, id, head: base + 1, ...replaceParts(list) };
  },
  forget: async () => {},

  async changes(since, by) {
    const undos = Object.values(world.undid ?? {});
    return { list: world.changes.filter((c) => c.at >= since && (!by || c.by === by) && !undos.includes(c.id)), more: false };
  },
  pictureSides: async () => [null, null],
  async undo(ids) {
    const answer: Awaited<ReturnType<Core["undo"]>> = { done: [], refused: [], seq };
    for (const id of ids) {
      const already = undone(id);
      if (already) {
        answer.done.push({ change: id, by: already, note: world.changes.find((c) => c.id === id)?.note ?? ".minna/parts" });
        continue;
      }
      const file = fileUndo.get(id);
      if (file) {
        answer.seq = file();
        answer.done.push({ change: id, by: String(++count), note: "file.canvas" });
        continue;
      }
      if (world.oldParts[id]) {
        const { change: by, seq } = replaceParts(world.oldParts[id]);
        answer.done.push(undid(id, by, ".minna/parts"));
        answer.seq = seq;
        continue;
      }
      const c = world.changes.find((c) => c.id === id) ?? fail("missing", id);
      const [before, after] = world.sides[id]!;
      const now = sideOf(c.note);
      // What was done since in other paragraphs stays.
      const kept = before && after && now && now.text !== after.text ? merge(after.text, now.text, before.text) : null;
      if (now?.text !== after?.text && (!kept || kept.clashes.length || kept.text === now!.text)) {
        answer.refused.push({ change: id, note: c.note, why: "touched", before: before?.text ?? null, now: now?.text ?? null });
        continue;
      }
      const old = kept ? { note: written({ ...now!.note, id: before!.note.id }, kept.text), text: kept.text } : before;
      const back = old && { ...old, note: { ...old.note, head: Math.max(old.note.head, now?.note.head ?? 0) + 1 } };
      const { id: by } = make(now, back, { undone: null });
      answer.done.push(undid(id, by, (back ?? now)!.note.id));
      answer.seq = tell(now, back);
    }
    return answer;
  },
  draft: async (key, draft) => (draft ? store?.setItem(key, JSON.stringify(draft)) : store?.removeItem(key)),
  history: async (id) =>
    world.changes.filter((c) => c.note === id).map((c) => ({ version: Number(c.id), at: c.at, by: c.by, id, gone: c.kind === "removed", size: world.sides[c.id]![1]?.text.length ?? 0 })),
  versionText: async (version) => world.sides[version]?.[1]?.text ?? "",

  settings: async (owner) => (away ? fail("folder", "") : (world.settings[owner] ?? {})),
  async setSetting(owner, key, value) {
    (world.settings[owner] ??= {})[key] = value;
    store?.setItem(KEY, JSON.stringify(world));
  },
  async logAppend(owner, data) {
    const log = (world.log[owner] ??= []);
    const added = data.map((d, i) => ({ id: log.length + i + 1, at: Date.now(), data: d }));
    log.push(...added);
    store?.setItem(KEY, JSON.stringify(world));
    return added;
  },
  logRead: async (owner, after = 0) => (world.log[owner] ?? []).filter((e) => e.id > after).slice(0, 20_000),

  plugins: async () => plugins(),
  pluginAllow: async (id) => allow(id, Date.now()),
  pluginDeny: async (id) => (made.delete(id), allow(id, -1)),
  async pluginMake(id, on) {
    made[on ? "add" : "delete"](id);
    return plugins().find((p) => p.id === id) ?? fail("missing", id);
  },
  pluginShot: async () => {},
  pluginReport: async (text, which) => void Object.assign(globalThis, { [which ?? "report"]: text }),

  /** Answers with what it was asked, in two pieces. "/dot.png" is a picture, and "/huge.png" one that never ends. "/slow" never ends, "/never" never begins and "/cut" breaks after the first. */
  async http({ plugin, id, url, method, headers, timeout }, body) {
    may(plugin, "internet");
    const g = hold(id);
    // What a test says is there: its own answer to each question.
    const site = outside.site?.(url, Object.fromEntries(headers));
    if (site) {
      g.pieces[""] = [letters(site.body ?? ""), null].filter((piece) => !piece || piece.length);
      return { status: site.status ?? 200, text: "", url, headers: Object.entries(site.headers ?? {}) };
    }
    if (url.endsWith("/never")) await next(id, () => undefined, timeout);
    if (url.endsWith(".png")) {
      g.pieces[""] = url.endsWith("/huge.png") ? Array.from({ length: 200 }, () => new Uint8Array(1 << 16)) : [Uint8Array.from(atob(DOT), (c) => c.charCodeAt(0)), null];
      return { status: 200, text: "", url, headers: [["content-type", "image/png"]] };
    }
    const said = JSON.stringify({ method, headers, body: new TextDecoder().decode(body) });
    g.url = url;
    g.pieces[""] = [letters(said.slice(0, 9)), ...(url.endsWith("/cut") ? [] : [letters(said.slice(9)), ...(url.endsWith("/slow") ? [] : [null])])];
    return { status: url.endsWith("/missing") ? 404 : 200, text: "", url, headers: [["content-type", "application/json"], ["set-cookie", "a=1"]] };
  },
  /** Says everything back. "/deaf" never answers a goodbye. */
  async socket({ plugin, id, url }) {
    may(plugin, "internet");
    hold(id, { "": [] }).url = url;
    return "";
  },
  /** One program, "echo": writes its arguments and the folder, then all it is told, in capital letters to `err`. Told "exit 3" it does that.
   *  With the argument "leaves" something it started keeps its pipes when it has ended. */
  async program(plugin, id, { file, args, folder, env }) {
    may(plugin, "programs");
    if (outside.run) {
      const { code, out, err } = await outside.run(file, args, env);
      hold(id, { out: [letters(out), null], err: [letters(err), null] }).code = code;
      return 1;
    }
    if (file !== "echo") fail("missing", `there is no program ${file}`);
    hold(id, { out: [letters(`${JSON.stringify(args)} ${folder}\n`)], err: [] }).leaves = args.includes("leaves");
    return 1;
  },
  /** `computer.ask(path, init)` asks the one that began last, as a program with the key would. */
  async listen(plugin, id, port, fresh) {
    may(plugin, "listen");
    if (port === 1) fail("taken", "another program has the port");
    const g = hold(id, { "": [] });
    let count = 0;
    outside.told = {};
    outside.ask = async (path, { method = "GET", headers = {}, body = "" } = {}) => {
      const [number, head, more] = [++count, new Uint8Array(4), letters(body)], text = letters(JSON.stringify({ number, method, path, headers: Object.entries(headers) }));
      new DataView(head.buffer).setUint32(0, text.length, true);
      g.pieces[""]!.push(new Uint8Array([...head, ...text, ...more]));
      woken(g);
      return next(id, () => outside.told[number]);
    };
    return fresh ? "new-key" : "made-up-key";
  },
  fileRead: async (plugin, path) => (disk.get(place(plugin, path)) ?? fail("missing", path)) as Uint8Array<ArrayBuffer>,
  async fileWrite(plugin, path, bytes) {
    disk.set(place(plugin, path), bytes);
    moved(path);
  },
  async fileList(plugin, path) {
    const inside = [...disk].filter(([key]) => key.startsWith(`${place(plugin, path)}/`)).map(([key, bytes]) => ({ rest: key.slice(path.length + 1).split("/"), bytes }));
    const names = new Map(inside.map(({ rest, bytes }) => [rest[0]!, { name: rest[0]!, path: `${path}/${rest[0]}`, folder: rest.length > 1, size: rest.length > 1 ? 0 : bytes.length, changed: 0 }]));
    return [...names.values()];
  },
  async fileBin(plugin, path) {
    if (!disk.delete(place(plugin, path))) fail("missing", path);
    moved(path);
  },
  async fileWatch(plugin, id, path) {
    hold(id, { "": [] }).watch = place(plugin, path);
  },
  fileChoose: async (plugin, what, name) => (may(plugin, "disk"), what === "folder" ? "C:/Lists" : `C:/Lists/${name || "shopping.txt"}`),
  async desktopWindow(plugin, id, file) {
    may(plugin, "desktop");
    hold(id).small = file;
    outside.windows[file] = "hide";
  },
  async desktopKey(plugin, id, key) {
    may(plugin, "desktop");
    if ([...going.values()].some((g) => g.key === key)) fail("taken", `another program uses ${key}`);
    hold(id, { "": [] }).key = key;
  },
  async desktopNotify(plugin, id, title, text) {
    may(plugin, "desktop");
    hold(id, { "": [letters(JSON.stringify([title === "Never seen" ? "gone" : "pressed"]))] });
    outside.said.push(`${title}: ${text}`);
  },
  desktopCopy: async (plugin, text) => (may(plugin, "desktop"), void (outside.copied = text)),
  desktopCopied: async (plugin) => (may(plugin, "desktop"), outside.copied),
  desktopOpen: async (plugin, what) => (may(plugin, "desktop"), void outside.opened.push(what)),
  async webOpen(plugin, id, url) {
    may(plugin, "web");
    Object.assign(hold(id, { "": [] }), { url, by: plugin });
    outside.web.push(["open", url]);
  },
  webPlace: async (spots) => void outside.web.push(["place", spots.map(([, spot]) => spot)]),
  webAct: async (id, what, arg) => (going.has(id) || gone(), what === "read" && may(going.get(id)!.by!, "webwords"), outside.web.push([what, arg]), /picture|hide|rest/.test(what) ? `data:image/png;base64,${DOT}` : what === "read" ? { html: "", plain: "", whole: true, url: going.get(id)!.url, title: "", ...(outside.words[arg] as object) } : null),
  webCover: async (on) => void outside.web.push(["cover", on]),
  webForget: async (plugin) => void outside.web.push(["forget all", plugin]),
  secretGet: async (plugin, name) => (may(plugin, "secrets"), outside.secrets[`${plugin}/${name}`] ?? null),
  secretSet: async (plugin, name, value) => (may(plugin, "secrets"), (value?.length ?? 0) > 2560 && fail("big", "a secret is at most 2,560 bytes"), void (value === null ? delete outside.secrets[`${plugin}/${name}`] : (outside.secrets[`${plugin}/${name}`] = value))),
  async powerRead(id, which, timeout) {
    const look = (g: Going) => g.pieces[which]!.shift() ?? (g.url?.endsWith("/cut") ? fail("outside", "the answer was cut off") : undefined);
    // Written so that null, the end, is not taken for nothing.
    const read = next(id, (g) => (g.pieces[which]![0] === null ? g.pieces[which]!.shift() : look(g)), which ? 0 : timeout);
    const piece = await (which && timeout ? Promise.race([read, next(id, (g) => g.code).then(() => new Promise<null>((go) => setTimeout(go, timeout, null)))]) : read);
    if (!piece || (!which && piece[0] === 0)) (going.get(id)!.pieces[which]!.push(null), woken(going.get(id)!));
    return (piece ?? new Uint8Array()) as Uint8Array<ArrayBuffer>;
  },
  async powerWrite(id, how, bytes) {
    const g = going.get(id) ?? gone();
    if (g.small) return void (outside.windows[g.small] = how === "toggle" ? (outside.windows[g.small] === "show" ? "hide" : "show") : how);
    if (how === "bytes" && bytes[3] === 0 && bytes[4] === 123) {
      const to = 4 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true), { number, status, headers } = JSON.parse(new TextDecoder().decode(bytes.subarray(4, to)));
      outside.told[number] = { status, headers: Object.fromEntries(headers), text: new TextDecoder().decode(bytes.subarray(to)) };
      return woken(g);
    }
    const text = new TextDecoder().decode(bytes);
    if (g.pieces[""]) how === "end" && g.url?.endsWith("/deaf") || g.pieces[""].push(new Uint8Array([["end", "text", "bytes"].indexOf(how), ...bytes]));
    else if (g.code !== undefined) fail("outside", "the program does not listen any more");
    else if (how === "end" || text.startsWith("exit ")) {
      g.code = how === "end" ? 0 : +text.slice(5);
      if (!g.leaves) for (const pipe of Object.values(g.pieces)) pipe.push(null);
    } else {
      g.pieces.out!.push(bytes);
      g.pieces.err!.push(letters(text.toUpperCase()));
    }
    woken(g);
  },
  powerWait: (id) => next(id, (g) => g.code).catch(() => null),
  async powerStop(id) {
    for (const [key, g] of going) if (key === id || key.startsWith(`${id}/`)) (going.delete(key), woken(g), g.small && delete outside.windows[g.small]);
  },
};
