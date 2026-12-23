import type { Arrangement, Gathered, LookValues, Node, Note, Page, Part, Sheet } from "../types.ts";
import { leaf, uid } from "../state.svelte.ts";
import { bestSpot, find, grow, insert, leaves, neat, swap, without, type Least, type Side } from "../page/tree.ts";

/** What a wish can be about. Everything is given, so that wishes can be tested without a window. */
export interface World {
  /** The open page, and its name as it is shown. */
  page: Page;
  name: string;
  /** Those with a place in the column. */
  pages: Page[];
  parts: Part[];
  /** Every note with its title as `plain` gives it, so that 5,000 titles are not made plain again for each letter typed. */
  titles: { plain: string; note: Note }[];
  look: LookValues;
  looks: { id: string; title: string }[];
  /** Forms that need no part: "night" is "Last night". */
  asides: { id: string; title: string }[];
  /** How much room the page has. */
  size: [w: number, h: number];
  /** The least room each sheet is comfortable in. */
  least?: Least;
  /** undefined: not known yet. */
  gather(about: string): Gathered | undefined;
  note(id: string): Note | undefined;
  partOf(note: Note): Part | undefined;
  fits(form: string, part: string): boolean;
}

/** What would happen, in words and as data. Nothing has happened yet. Without anything to do it is only an honest answer. */
export interface Wish {
  say: string;
  /** What the button says, if not "Do it". */
  button?: string;
  /** The open page as it would be, and the leaves that are new or moved. */
  root?: Node;
  fresh?: string[];
  /** A new page, which is then opened. */
  page?: Page;
  /** All parts as they would be. */
  parts?: Part[];
  edit?(draft: Arrangement): void;
  /** A note to remove. */
  remove?: string;
  /** A page to open. */
  go?: string;
  run?: [command: string, arg?: unknown];
}

// ------------------------------------------------------------------ words

export const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
/** Without what people say but do not mean: "the House page" is "house". */
export const plain = (s: string) => fold(s).replace(/^(the|my|a|an) /, "").replace(/ (page|part|sheet)$/, "").trim();
export const cap = (s: string) => s.trim().replace(/^./, (c) => c.toUpperCase());
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const size = (g: Gathered) => g.core.length + g.rest.length + g.questions.length;

/** The part that already has this name or is about this. */
export const named = (words: string, parts: Part[]) => parts.find((p) => plain(p.title) === plain(words) || (p.about && fold(p.about) === fold(words)));

/** Thrown while the core is asked what a word is about. `wish` gives undefined for it. */
const LATER = Symbol();
function about(words: string, w: World): Gathered {
  const g = w.gather(fold(words));
  if (!g) throw LATER;
  return g;
}

// ------------------------------------------------------------------ making parts and pages

/** A part about any word, also one that no note has yet. */
export function newPart(words: string, w: World): Part {
  const g = about(words, w);
  const notes = [...g.core, ...g.rest].flatMap((id) => w.note(id) ?? []);
  const days = notes.filter((n) => n.kind === "day").length;
  const [form, why] =
    days > 2 ? ["year", "Most of it happened on a day you remember."]
    : notes.length > 3 && notes.some((n) => n.kind === "news") ? ["newspaper", "A bit of everything, best read from the top."]
    : ["list", "Short, and quick to look something up in."];
  const slug = fold(words).replace(/[^\p{L}\p{N}]+/gu, "-");
  let id = slug;
  for (let i = 2; w.parts.some((p) => p.id === id); i++) id = `${slug}-${i}`;
  return { id, title: cap(words), folders: [], about: words.trim(), form: form!, why: why!, lang: "" };
}

/** A page for a word: what it gathers, its main note, and the parts it touches most. */
export function newPage(words: string, w: World): { page: Page; parts?: Part[] } {
  const page = (root: Node | null): Page => ({ id: uid(), name: cap(words), layout: "tidy", root });
  const had = named(words, w.parts);
  if (had) return { page: page(leaf({ id: uid(), part: had.id })) };
  const g = about(words, w);
  if (!size(g)) return { page: page(null) };
  const part = newPart(words, w);
  const sheets: Omit<Sheet, "id">[] = part.form === "year" ? g.core.slice(0, 1).map((note) => ({ form: "note", note })) : [];
  const touched = new Map<string, number>();
  for (const id of [...g.core, ...g.rest]) {
    const p = w.partOf(w.note(id)!);
    if (p) touched.set(p.id, (touched.get(p.id) ?? 0) + 1);
  }
  const most = [...touched].sort((a, b) => b[1] - a[1]).map(([id]) => ({ part: id }));
  sheets.push(...most.slice(0, 2 - sheets.length));
  const own = leaf({ id: uid(), part: part.id });
  const others = sheets.map((s) => leaf({ id: uid(), ...s }));
  const beside: Node = { t: "col", size: others.map(() => 1 / others.length), kids: others };
  return { page: page(neat({ t: "row", size: [0.58, 0.42], kids: [own, beside] })), parts: [...w.parts, part] };
}

// ------------------------------------------------------------------ what is meant

interface Thing {
  name: string;
  sheet: Omit<Sheet, "id">;
  /** Set when the part must be made first. */
  part?: Part;
}
const same = (a: Omit<Sheet, "id">, b: Omit<Sheet, "id">) => (a.part ? a.part === b.part : a.note ? a.note === b.note : !b.part && !b.note && a.form === b.form);

/** A part, a note, one of the other things, or everything about a word. */
function meant(words: string, w: World, topics = true): Thing | null {
  const t = plain(words);
  if (t.length < 2) return null;
  const part = named(words, w.parts) ?? w.parts.find((p) => t.length > 2 && plain(p.title).startsWith(t));
  if (part) return { name: part.title, sheet: { part: part.id } };
  const aside = w.asides.find((a) => t.length > 3 && fold(a.title).startsWith(t));
  if (aside) return { name: aside.title, sheet: { form: aside.id } };
  const note = (w.titles.find((x) => x.plain === t) ?? w.titles.find((x) => t.length > 3 && x.note.kind === "note" && x.plain.startsWith(t)))?.note;
  if (note) return { name: note.title, sheet: { form: "note", note: note.id } };
  if (!topics || size(about(t, w)) < 2) return null;
  const made = newPart(t, w);
  return { name: made.title, sheet: { part: made.id }, part: made };
}
const pageNamed = (words: string, w: World) => {
  const t = plain(words);
  return w.pages.find((p) => plain(p.name) === t) ?? w.pages.find((p) => fold(p.name).split(/\s+/).includes(t));
};

const unknown = (words: string): Wish => ({ say: `There is nothing called “${words.trim()}” here.` });
const placeOf = (thing: Thing, w: World) => leaves(w.page.root).find((l) => l.tabs.some((s) => same(thing.sheet, s)));
const made = (w: World, ...things: Thing[]) => {
  const some = things.flatMap((t) => t.part ?? []);
  return some.length ? { parts: [...w.parts, ...some] } : {};
};
const tidy = (w: World) => (w.page.layout === "tidy" ? "" : ", on a tidy page");

function adding(thing: Thing, w: World, say = `Add ${thing.name} to ${w.name}`): Wish {
  const l = leaf({ id: uid(), ...thing.sheet });
  return { say: say + tidy(w), root: bestSpot(w.page.root, l, w.size, undefined, w.least), fresh: [l.id], ...made(w, thing) };
}
const missing = (thing: Thing, w: World): Wish => ({ ...adding(thing, w, `${thing.name} is not on ${w.name}. Add it?`), button: "Add it" });

/** For a wish about something on the page: finds it, or says what is missing. */
function onPage(words: string, w: World, then: (id: string, name: string, root: Node) => Wish): Wish {
  const thing = meant(words, w);
  if (!thing) return unknown(words);
  const l = placeOf(thing, w);
  if (!l) return missing(thing, w);
  if (leaves(w.page.root).length < 2) return { say: `${thing.name} already fills ${w.name}.` };
  return then(l.id, thing.name, w.page.root!);
}

// ------------------------------------------------------------------ the wishes

const FORMS: Record<string, [id: string, as: string]> = {
  newspaper: ["newspaper", "a newspaper"], paper: ["newspaper", "a newspaper"], list: ["list", "a list"], index: ["index", "an index"],
  year: ["year", "a year"], timeline: ["year", "a year"], calendar: ["year", "a year"],
  questions: ["phrasebook", "questions"], cards: ["phrasebook", "questions"], phrasebook: ["phrasebook", "questions"],
};
const SIDES: Record<string, [side: Side, says: string]> = {
  above: ["top", "above"], over: ["top", "above"], below: ["bottom", "below"], under: ["bottom", "below"],
  "left of": ["left", "to the left of"], beside: ["right", "beside"], "next to": ["right", "beside"], "right of": ["right", "to the right of"],
};
const EDGES: Record<string, Side> = { left: "left", right: "right", top: "top", bottom: "bottom" };

function textSize(bigger: boolean, w: World): Wish {
  const to = w.look.size + (bigger ? 1 : -1);
  if (to < 0 || to > 3) return { say: `The text is already as ${bigger ? "large" : "small"} as it gets.` };
  return { say: `Make the text ${bigger ? "larger" : "smaller"}, everywhere`, edit: (draft) => void (draft.look.size = to) };
}

/** Opens a page, a part or a note. null: there is no such thing. */
function opening(words: string, w: World): Wish | null {
  const page = pageNamed(words, w);
  if (page) return { say: `Go to ${page.name}`, go: page.id };
  const thing = meant(words, w, false);
  if (!thing) return null;
  if (thing.sheet.note) return { say: `Open ${thing.name}`, run: ["open", thing.sheet.note] };
  return { say: `Go to ${thing.name}`, go: thing.sheet.part ? `part:${thing.sheet.part}` : `form:${thing.sheet.form}` };
}

/** In this order: the first that has an answer is what was meant. */
const WISHES: [RegExp, (m: string[], w: World) => Wish | null][] = [
  [/^(undo|redo)(?: that| it)?$/, ([, what]) => ({ say: `${cap(what!)} the last change`, run: [what!] })],
  [/^(?:open |show )?(?:the )?(settings|help|make it yours)$/, ([, what]) => ({ say: `Open ${cap(what!)}`, run: [what === "make it yours" ? "yours" : what!] })],
  [/^(?:use |go |make it )?(dark|light)(?: colou?rs| mode)?$/, ([, mode]) => ({ say: `Use ${mode} colours`, edit: (draft) => void (draft.look.mode = mode as "dark") })],
  [/^(?:make )?(?:the |my )?(bigger|larger|smaller) (?:text|letters)$|^(?:make )?(?:the |my )?(?:text|letters) (bigger|larger|smaller)$/, ([, a, b], w) => textSize((a ?? b) !== "smaller", w)],
  [/^(?:use )?(?:the )?(?:look (\w+)|(\w+) look)$/, ([, a, b], w) => {
    const look = w.looks.find((l) => fold(l.title) === (a ?? b));
    return look ? { say: `Use the look ${look.title}`, run: ["look", look.id] } : { say: `There is no look called “${a ?? b}”. There are ${w.looks.map((l) => l.title).join(", ")}.` };
  }],
  [/^(?:make (?:it|this) )?(?:a |as a )?(tidy|free|wall)(?: up| page)?$/, ([, how], w) => {
    const layout = how === "tidy" ? "tidy" : "free";
    if (w.page.layout === layout) return { say: `${w.name} is ${layout} already.` };
    return { say: layout === "tidy" ? `Make ${w.name} tidy: everything fits, side by side` : `Make ${w.name} a free wall: things go anywhere`, run: ["layout", layout] };
  }],
  [/^(?:(?:make|create|start|add|give me) )?(?:a |an )?(?:new )?page (?:for|about|called|named|with|on) (.{2,})$/, ([, words], w) => {
    const { page, parts } = newPage(words!, w);
    return { say: `Make a page called ${page.name}${parts ? `, and a part called ${page.name} in the column` : page.root ? "" : ". It starts empty"}`, page, parts };
  }],
  [/^(?:(?:make|create|start|add|give me) )?(?:a |an )?(?:new )?part (?:for|about|called|named|with|on) (.{2,})$/, ([, words], w) => {
    const had = named(words!, w.parts);
    if (had) return { say: `You have ${had.title} already`, button: "Go there", go: `part:${had.id}` };
    const part = newPart(words!, w);
    return { say: `Make a part of everything about ${part.title}`, parts: [...w.parts, part], go: `part:${part.id}` };
  }],
  [/^(?:write|make|create|start|add) (?:a |an )?(?:new )?note(?: (?:about|on|for|called) (.+))?$/, ([, words]) => ({ say: words ? `Write a note about ${words}` : "Write a note", button: "Write", run: ["write", words && cap(words)] })],
  [/^(?:rename|call) (.+?) (?:to|into|as) (.+)$/, ([, from, to], w) => {
    const name = cap(to!);
    const page = pageNamed(from!, w);
    if (page) return { say: `Rename ${page.name} to ${name}`, edit: (draft) => void (draft.pages.find((p) => p.id === page.id)!.name = name) };
    const thing = meant(from!, w, false);
    if (!thing) return unknown(from!);
    if (thing.sheet.part) return { say: `Rename ${thing.name} to ${name}`, parts: w.parts.map((p) => (p.id === thing.sheet.part ? { ...p, title: name } : p)) };
    if (thing.sheet.note) return { say: `A note takes its name from its first line. Open ${thing.name} to change it.`, button: "Open it", run: ["open", thing.sheet.note] };
    return { say: `${thing.name} cannot have another name.` };
  }],
  [/^(?:open|go to|jump to|take me to) (.+)$/, ([, words], w) => opening(words!, w) ?? unknown(words!)],
  [/^(?:put |place |move |have )?(.+?) (?:to|on|at|along) the (left|right|top|bottom)(?: side)?$/, ([, what, edge], w) =>
    onPage(what!, w, (id, name, root) => ({ say: `Put ${name} along the ${edge}${tidy(w)}`, root: insert(without(root, id), null, EDGES[edge!]!, find(root, id)!), fresh: [id] }))],
  [/^(?:show |open |put |place |move |have |i want )?(.+?) (?:to the |on the )?(beside|next to|left of|right of|above|over|below|under) (.+)$/, ([, what, where, whom], w) => {
    const [a, b] = [meant(what!, w), meant(whom!, w)];
    if (!a || !b) return unknown(a ? whom! : what!);
    if (same(a.sheet, b.sheet)) return { say: `That is ${a.name} twice.` };
    const [side, says] = SIDES[where!]!;
    const [la, lb] = [placeOf(a, w), placeOf(b, w)];
    // One that shares its place with others is shown once more, so that they stay where they are.
    const moved = la?.tabs.length === 1 ? la : leaf({ id: uid(), ...a.sheet });
    const beside = lb && lb !== la ? lb : leaf({ id: uid(), ...b.sheet });
    let root = la === moved ? without(w.page.root, moved.id) : w.page.root;
    if (beside !== lb) root = root ? bestSpot(root, beside, w.size, undefined, w.least) : beside;
    return { say: `Put ${a.name} ${says} ${b.name}${tidy(w)}`, root: insert(root, beside.id, side, moved), fresh: beside === lb ? [moved.id] : [moved.id, beside.id], ...made(w, a, b) };
  }],
  [/^(?:show |make |turn |see )?(.+?) (?:as|like|into) (?:a |an |the )?(\w+)$/, ([, what, as], w) => {
    const [form, says] = FORMS[as!] ?? [];
    const thing = meant(what!, w, false);
    if (!form || !thing?.sheet.part) return null;
    const { part } = thing.sheet;
    if (!w.fits(form, part)) return { say: `${thing.name} has too little in it to be shown as ${says}.` };
    const say = `Show ${thing.name} as ${says}`;
    if (placeOf(thing, w)) {
      const walk = (n: Node): Node => (n.t === "leaf" ? { ...n, tabs: n.tabs.map((s) => (s.part === part ? { ...s, form } : s)) } : { ...n, kids: n.kids.map(walk) });
      return { say, edit: (draft) => draft.pages.forEach((p) => p.id === w.page.id && (p.root = p.root && walk(p.root))), root: w.page.layout === "tidy" ? walk(w.page.root!) : undefined };
    }
    return { say, parts: w.parts.map((p) => (p.id === part ? { ...p, form } : p)), go: `part:${part}` };
  }],
  [/^swap (.+?) (?:and|with) (.+)$/, ([, what, whom], w) =>
    onPage(what!, w, (a, name) => onPage(whom!, w, (b, other, root) => (a === b ? { say: `${name} and ${other} share one place.` } : { say: `Swap ${name} and ${other}${tidy(w)}`, root: swap(root, a, b), fresh: [a, b] })))],
  [/^(?:remove|delete|close|hide|take away) (.+)$/, ([, words], w) => {
    const page = pageNamed(words!, w);
    if (page && plain(page.name) === plain(words!)) {
      if (w.pages.length < 2) return { say: `${page.name} is your only page, so it stays.` };
      return { say: `Remove the page ${page.name}. Your notes are untouched`, edit: (draft) => void (draft.pages = draft.pages.filter((p) => p.id !== page.id)) };
    }
    const thing = meant(words!, w, false);
    if (!thing) return unknown(words!);
    if (placeOf(thing, w)) return onPage(words!, w, (id, name, root) => ({ say: `Take ${name} off ${w.name}${tidy(w)}`, root: without(root, id) ?? undefined }));
    if (thing.sheet.note) return { say: `Remove the note ${thing.name}. Undo brings it back`, button: "Remove it", remove: thing.sheet.note };
    return { say: `${thing.name} is not on ${w.name}.` };
  }],
  [/^(?:make )?(.+?) (bigger|larger|smaller)$/, ([, what, how], w) =>
    onPage(what!, w, (id, name, root) => ({ say: `Make ${name} ${how}${tidy(w)}`, root: grow(root, id, how === "smaller" ? 0.7 : 1.45), fresh: [id] }))],
  [/^(?:only|just|nothing but|fill the page with) (.+)$/, ([, what], w) => onPage(what!, w, (id, name) => ({ say: `Fill the page with ${name}`, run: ["fill", id] }))],
  [/^(?:add|show|put) (.+?)(?: here| (?:to|on) this page)?$/, ([, words], w) => {
    const thing = meant(words!, w, false);
    if (!thing) return unknown(words!);
    return placeOf(thing, w) ? { say: `${thing.name} is on ${w.name} already.` } : adding(thing, w);
  }],
];

/** Said like a wish, but not one of those above. */
const LIKE = /\b(beside|next to|side by side|(left|right) of|bigger|larger|smaller)\b|\b(as|into) (a |an |the )?(cards|list|newspaper|year|index|questions|calendar|timeline|phrasebook)$|^(put|move|rename|swap|turn|switch|create) \S/;

/** What was wished for. null: these are words to search for. undefined: not known yet, ask again when more is known. */
export function wish(words: string, w: World): Wish | null | undefined {
  const said = words
    .trim()
    .toLowerCase()
    .replace(/[.!]$/, "")
    .replace(/^(please|can you|could you) /, "")
    .replace(/^(?:put |make |show |have )?(.+?) and (.+?) (?:side by side|next to each other|beside each other)$/, "$1 beside $2");
  const title = () => said.length > 3 && w.titles.some((x) => x.plain.includes(fold(said))); // "Show me the way" may be a note
  try {
    for (const [is, make] of WISHES) {
      const m = is.exec(said);
      const got = m && make(m, w);
      if (got) return title() ? null : got;
    }
  } catch (e) {
    if (e === LATER) return undefined;
    throw e;
  }
  return LIKE.test(said) && !title() ? { say: "This was not understood as a wish. Try “diary beside Italian”." } : null;
}
