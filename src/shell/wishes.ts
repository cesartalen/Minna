import type { Arrangement, Gathered, LookValues, Node, Note, Page, Part, Sheet } from "../types.ts";
import { allPages, leaf, uid } from "../state.svelte.ts";
import { bestSpot, drop, find, grow, insert, leaves, neat, swap, without, type Least, type Side } from "../page/tree.ts";

/** What a wish can be about. Everything is given, so that wishes can be tested without a window. */
export interface World {
  /** The open page, and its name as it is shown. */
  page: Page;
  name: string;
  /** Those with a place in the column. */
  pages: Page[];
  parts: Part[];
  /** Those that are not open. */
  spaces?: { id: string; name: string }[];
  /** Every note with its title as `plain` gives it, so that 5,000 titles are not made plain again for each letter typed. */
  titles: { plain: string; note: Note }[];
  look: LookValues;
  looks: { id: string; title: string }[];
  /** Forms that need no part: "night" is "What changed". */
  asides: { id: string; title: string }[];
  /** "Five questions" is there, but no note has a question. */
  unasked?: boolean;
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
  /** Only its button does it. Enter opens what was found, because this may not be what was meant. */
  mild?: boolean;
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
  /** Something else that may have been meant. */
  or?: Wish;
  run?: [command: string, arg?: unknown];
}

/** Whether there is anything to do. */
export const acts = (wish: Wish) => Object.keys(wish).some((k) => !["say", "button", "mild", "or"].includes(k));

// ------------------------------------------------------------------ words

export const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
/** Without what people say but do not mean: "the House page" is "house". */
export const plain = (s: string) => fold(s).replace(/^(the|my|a|an) /, "").replace(/ (page|part|sheet)$/, "").trim();
export const cap = (s: string) => s.trim().replace(/^./, (c) => c.toUpperCase());
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
export const size = (g: Gathered) => g.core.length + g.rest.length + g.questions.length;

/** The part that already has this name or is about this. */
export const named = (words: string, parts: Part[]) => parts.find((p) => plain(p.title) === plain(words) || (p.about && fold(p.about) === fold(words)));

/** Thrown while the core is asked what a word is about. `wish` gives undefined for it. */
const LATER = Symbol();
function about(words: string, w: World): Gathered {
  const g = w.gather(fold(words));
  if (!g) throw LATER;
  const there = (id: string) => w.note(id); // one may have been removed since the core answered
  return { ...g, core: g.core.filter(there), rest: g.rest.filter(there) };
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

export const emptyPage = (name = "New page"): Page => ({ id: uid(), name, layout: "tidy", root: null });
/** A page for a word: what it gathers, its main note, and the parts it touches most. */
export function newPage(words: string, w: World): { page: Page; parts?: Part[] } {
  const page = (root: Node | null): Page => ({ ...emptyPage(cap(words)), root });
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

/** What stands for something else, so nothing is called that and nothing is made of it. */
const VAGUE = /^(it|this|that|these|those|them|everything|all|one|page|part|note)$/;
/** A part, a note, one of the other things, or everything about a word. */
function meant(words: string, w: World, topics = true): Thing | null {
  const t = plain(words);
  if (t.length < 2) return null;
  const own = t === "this" && w.parts.find((p) => w.page.id === `part:${p.id}`);
  if (own) return { name: own.title, sheet: { part: own.id } };
  const had = named(words, w.parts);
  if (!had && VAGUE.test(t)) return null;
  const part = had ?? w.parts.find((p) => t.length > 2 && plain(p.title).startsWith(t));
  if (part) return { name: part.title, sheet: { part: part.id } };
  const was = { "last night": "night", "every word": "index" }[t]; // their first names
  const aside = w.asides.find((a) => a.id === was || (t.length > 3 && fold(a.title).startsWith(t)));
  if (aside) return { name: aside.title, sheet: { form: aside.id } };
  const note = (w.titles.find((x) => x.plain === t) ?? w.titles.find((x) => t.length > 3 && x.note.kind === "note" && x.plain.startsWith(t)))?.note;
  if (note) return { name: note.title, sheet: { form: "note", note: note.id } };
  if (!topics || !size(about(t, w))) return null;
  const made = newPart(t, w);
  return { name: made.title, sheet: { part: made.id }, part: made };
}
const pageNamed = (words: string, w: World) => {
  const t = plain(words);
  if (t === "this") return w.pages.find((p) => p.id === w.page.id);
  return w.pages.find((p) => plain(p.name) === t) ?? w.pages.find((p) => fold(p.name).split(/\s+/).includes(t));
};

function unknown(words: string, w: World): Wish {
  if (VAGUE.test(plain(words))) return { say: `Say which one, by its name, instead of “${words.trim()}”.` };
  const part = newPart(plain(words), w);
  return { say: `Nothing here is called “${words.trim()}”. Start a part for it?`, button: "Start the part", mild: true, parts: [...w.parts, part], go: `part:${part.id}` };
}
const placeOf = (thing: Thing, w: World) => leaves(w.page.root).find((l) => l.tabs.some((s) => same(thing.sheet, s)));
const made = (w: World, ...things: Thing[]) => {
  const some = things.flatMap((t) => t.part ?? []);
  return some.length ? { parts: [...w.parts, ...some] } : {};
};
const tidy = (w: World) => (w.page.layout === "tidy" ? "" : ", and make the page tidy");
const token = ({ sheet }: Thing) => (sheet.part ? `part:${sheet.part}` : sheet.note ? `note:${sheet.note}` : `form:${sheet.form}`);
/** Changes the open page as it is. A wall stays a wall. */
const onThis = (w: World, change: (page: Page) => void): Partial<Wish> => ({ edit: (draft) => draft.pages.forEach((p) => p.id === w.page.id && change(p)) });

function adding(thing: Thing, w: World, say: string): Wish {
  const l = leaf({ id: uid(), ...thing.sheet });
  const root = bestSpot(w.page.root, l, w.size, undefined, w.least);
  return { say, ...(w.page.layout === "tidy" ? { root } : onThis(w, (p) => (p.root = root))), fresh: [l.id], ...made(w, thing) };
}

type Places = Record<string, { x: number; y: number; w: number; h: number }>;
/** `root` is the page after the change. A free page stays free: its places change too, once it has been seen as a wall and has them. */
const rearranged = (w: World, root: Node, ids: string[], places: (at: Places) => void): Partial<Wish> =>
  w.page.layout === "tidy" ? { root, fresh: ids } : { fresh: ids, ...onThis(w, (p) => {
    p.root = root;
    const at = (p.data?.free as unknown as { at: Places } | undefined)?.at;
    if (at && ids.every((id) => at[id])) places(at);
  }) };

/** For a wish about something on the page: finds it, or says what is missing. */
function onPage(words: string, w: World, then: (id: string, name: string, root: Node) => Wish): Wish {
  const thing = meant(words, w);
  if (!thing) return unknown(words, w);
  const l = placeOf(thing, w);
  if (!l) return { ...adding(thing, w, `${thing.name} is not on this page. Add it?`), button: "Add it" };
  if (leaves(w.page.root).length < 2) return { say: `${thing.name} has the whole page already.` };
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
const HUES: Record<string, number> = { red: 27, orange: 55, yellow: 92, green: 158, teal: 195, blue: 262, purple: 300, pink: 350 };

/** One step more or less of something that has `top` steps. */
function notch(key: "size" | "dense", top: number, more: boolean, w: World, say: string, end: string): Wish {
  const to = w.look[key] + (more ? 1 : -1);
  return to < 0 || to > top ? { say: end } : { say, edit: (draft) => void (draft.look[key] = to) };
}
/** Its notes stay, and so do the parts on it. */
export function removePage(page: Page, w: World): Wish {
  const others = w.pages.filter((p) => p.id !== page.id);
  if (!others[0]) return { say: `${page.name} is your only page, so it stays.` };
  const edit = (draft: Arrangement) => void (draft.pages = draft.pages.filter((p) => p.id !== page.id));
  return { say: `Remove the page ${page.name}. Your notes are untouched`, edit, go: page.id === w.page.id ? others[0].id : undefined };
}
/** The one that gathers what no other part names would only come back, and so would the parts when none is left. */
export const removable = (part: Part, parts: Part[]) => parts.length > 1 && !part.folders.includes("*");
/** Off every page too. The notes of its folders are in "Everything else" then. */
export function removePart(part: Part, w: World): Wish {
  if (!removable(part, w.parts)) return { say: `${part.title} holds the notes that are in no other part, so it stays.` };
  const go = w.page.id === `part:${part.id}` ? w.pages[0]?.id : undefined;
  const edit = (draft: Arrangement) => {
    for (const s of [draft, ...(draft.spaces ?? [])]) s.pages &&= s.pages.filter((p) => p.id !== `part:${part.id}`);
    for (const p of allPages(draft)) for (const l of leaves(p.root)) for (const s of l.tabs) if (s.part === part.id) p.root = drop(p.root, s.id);
  };
  return { say: `Remove the part ${part.title}, and its sheets. Your notes are untouched`, parts: w.parts.filter((p) => p !== part), edit, go };
}
/** Two parts with one name could not be told apart. */
export function renamePart(part: Part, title: string, w: World): Wish {
  if (w.parts.some((p) => p !== part && plain(p.title) === plain(title))) return { say: `You have a part called ${title} already.` };
  return { say: `Rename ${part.title} to ${title}`, parts: w.parts.map((p) => (p === part ? { ...p, title } : p)) };
}
function removing(how: string, kind: string | undefined, words: string, w: World): Wish {
  const page = !kind || kind === "page" ? pageNamed(words, w) : undefined;
  if (page && (kind || plain(page.name) === plain(words))) return removePage(page, w);
  const thing = meant(words, w);
  if (!thing) return VAGUE.test(plain(words)) ? unknown(words, w) : { say: `Nothing here is called “${words.trim()}”.` };
  if (thing.part) return { say: `${thing.name} is not a part or a note, so there is nothing to remove.` };
  const here = placeOf(thing, w);
  const forGood = kind || ["delete", "erase", "throw away", "get rid of"].includes(how) || (how === "remove" && !here);
  if (thing.sheet.form === "note" && forGood) return { say: `Remove the note ${thing.name}. Undo brings it back`, button: "Remove it", remove: thing.sheet.note };
  if (thing.sheet.part && forGood && (kind || !here)) return removePart(w.parts.find((p) => p.id === thing.sheet.part)!, w);
  if (!here) return { say: `${thing.name} is not on this page.` };
  const root = drop(w.page.root, here.tabs.find((s) => same(thing.sheet, s))!.id);
  return { say: `Take ${thing.name} off this page`, ...(root && w.page.layout === "tidy" ? { root } : onThis(w, (p) => (p.root = root))) };
}

/** Opens a page, a part or a note, or says what there is instead. */
function opening(words: string, w: World): Wish {
  const page = pageNamed(words, w);
  if (page) return { say: `Go to ${page.name}`, go: page.id };
  const thing = meant(words, w);
  if (!thing) return unknown(words, w);
  if (thing.part) return { say: `There is no note called ${thing.name}. Make a part of what mentions it?`, button: "Make the part", mild: true, ...made(w, thing), go: `part:${thing.part.id}` };
  if (thing.sheet.note) return { say: `Open ${thing.name}`, run: ["open", thing.sheet.note] };
  return { say: `Go to ${thing.name}`, go: thing.sheet.part ? `part:${thing.sheet.part}` : `form:${thing.sheet.form}` };
}

/** Is the plugin that asks questions on? */
const quizzes = (w: World) => !!w.unasked || w.asides.some((a) => a.id === "quiz");
/** In this order: the first that has an answer is what was meant. `own` gives words as they were written, with their capitals. */
const WISHES: [RegExp, (m: string[], w: World, own: (s: string) => string) => Wish | null][] = [
  [/^(undo|redo)(?: that| it)?$/, ([, what]) => ({ say: `${cap(what!)} the last change`, run: [what!] })],
  [/^(?:undo |show |see )?what .*agent (?:did|do|(?:has )?done|changed)$|^(?:open |show |go to )?(?:last night|what(?: has)? changed)$/, () => ({ say: "See what the agent did, and undo any of it", go: "form:night" })],
  [/^(?:make|turn) (?:this|it|that) (?:into )?a (?:question|card)$/, (_, w) => quizzes(w) ? { say: "Write it on one line in a note, with two colons between: “il conto :: the bill”. Then it is a question." } : { say: "Five questions is off. Open Settings to turn it on", run: ["settings"] }],
  [/^(?:open |show |go to )?(?:the |my )?(settings|help)$|^(?:use|choose|open|change) (?:an?other |a different |an? |the |my )?(?:notes )?folder$|^(?:(?:turn|switch) (?:on|off) )?(?:a |the |my )?plugins?$/,
    ([, what = "settings"]) => ({ say: `Open ${cap(what)}`, run: [what] })],
  [/^(?:(?:change|open|show) )?(?:the |my )?(?:look|colou?rs|fonts?)$|^(?:open )?make it (?:mine|yours)$/, () => ({ say: "Open Make it yours", run: ["yours"] })],
  [/^(?:close|hide) (?:this|it)$|^(?:go )?back$/, () => ({ say: "Go one step back", run: ["back"] })],
  [/^(?:make |create |start |add |give me )?(?:a |an )?(?:new|empty)(?: empty)? page$/, () => ({ say: "Make a new page. It starts empty", page: emptyPage() })],
  [/^(?:(?:make|create|start|add|give me) (?:a |an |another )?(?:new )?|(?:a |another )?new )space(?: (?:for|about|called|named) (.+))?$/, ([, name], _, own) => ({
    say: name ? `Make a space called ${cap(own(name))}` : "Make a new space, with pages and a look of its own", button: "Choose what is in it", run: ["new-space", name && cap(own(name))],
  })],
  [/^(?:make |create |start |add |give me )?(?:a )?new part$/, () => ({ say: "Say what it is about too, such as “new part about bread”." })],
  [/^(more|less) (?:room|space|air)$/, ([, how], w) =>
    notch("dense", 2, how === "more", w, `${cap(how!)} room around things`, `There is as ${how === "more" ? "much" : "little"} room as there can be.`)],
  [/^(?:no|without) colou?rs?$|^black and white$/, () => ({ say: "Use no colour", edit: (draft) => void (draft.look.ink = true) })],
  [/^(?:use|make it|make everything|colou?r it|paint it|go) (\w+)$|^(\w+) colou?rs?$/, ([, a, b]) => {
    const hue = HUES[(a ?? b)!];
    return hue === undefined ? null : { say: `Use ${a ?? b} as the colour`, edit: (draft) => void Object.assign(draft.look, { hue, ink: false }) };
  }],
  [/^(hide|show) (?:the )?(?:left )?(?:column|sidebar)$/, ([, how]) => ({ say: `${cap(how!)} the left column`, edit: (draft) => void (draft.column = how === "show") })],
  [/^(?:use|try|give me) (?:the )?(\w+)$|^(?:use )?(?:the )?(?:look (\w+)|(\w+) look)$/, ([, name, a, b], w) => {
    const look = w.looks.find((l) => fold(l.title) === (name ?? a ?? b));
    if (look) return { say: `Use the look ${look.title}`, run: ["look", look.id] };
    return name ? null : { say: `There is no look called “${a ?? b}”. There are ${w.looks.map((l) => l.title).join(", ")}.` };
  }],
  [/^(?:practi[sc]e|quiz me|test me|(?:five |my |ask me )?questions)(?: (?:on |in |my )?(.+))?$/, ([, what], w) => {
    if (w.unasked) return { say: "There are no questions yet. Write one in any note, such as “il conto :: the bill”." };
    if (!quizzes(w)) return null;
    const thing = what ? meant(what, w, false) : null;
    if (what && !thing) return unknown(what, w);
    return thing?.sheet.part ? { say: `Five questions from ${thing.name}`, run: ["quiz", thing.sheet.part] } : { say: "Five questions", run: ["quiz"] };
  }],
  [/^(?:turn|switch) off (?:the )?(dark|light) mode$|^(?:use |go |make it |(?:turn|switch) (?:on|to) )?(?:the )?(dark|light)(?: colou?rs| mode)?$/, ([, off, on]) => {
    const mode = on ?? (off === "dark" ? "light" : "dark");
    return { say: `Use ${mode} colours`, edit: (draft) => void (draft.look.mode = mode as "dark") };
  }],
  [/^(?:make )?(?:the |my )?(bigger|larger|smaller) (?:text|letters)$|^(?:make )?(?:the |my )?(?:text|letters) (bigger|larger|smaller)$/, ([, a, b], w) => {
    const more = (a ?? b) !== "smaller";
    return notch("size", 3, more, w, `Make the text ${more ? "larger" : "smaller"}, everywhere`, `The text is already as ${more ? "large" : "small"} as it gets.`);
  }],
  [/^(?:make (?:it|this) )?(?:a |as a )?(tidy|free|wall)(?: up| page)?$/, ([, how], w) => {
    const layout = how === "tidy" ? "tidy" : "free";
    if (w.page.layout === layout) return { say: `${w.name} is ${layout} already.` };
    return { say: layout === "tidy" ? `Make ${w.name} tidy: everything fits, side by side` : `Make ${w.name} a free wall: things go anywhere`, run: ["layout", layout] };
  }],
  [/^(?:(?:make|create|start|add|give me) )?(?:a |an )?(?:new )?page (?:for|about|called|named|with|on) (.{2,})$/, ([, words], w, own) => {
    const { page, parts } = newPage(own(words!), w);
    return { say: `Make a page called ${page.name}${parts ? `, and a part called ${page.name} in the column` : page.root ? "" : ". It starts empty"}`, page, parts };
  }],
  [/^(?:(?:make|create|start|add|give me) )?(?:a |an )?(?:(?:new )?part (?:for|about|called|named|with|on)|new part) (.{2,})$/, ([, words], w, own) => {
    const had = named(words!, w.parts);
    if (had) return { say: `You have ${had.title} already`, button: "Go there", go: `part:${had.id}` };
    const part = newPart(own(words!), w);
    return { say: `Make a part of everything about ${part.title}`, parts: [...w.parts, part], go: `part:${part.id}` };
  }],
  [/^(?:(?:write|make|create|start|add|new)(?: me)?(?: an?)?(?: new)? ?note(?: (?:about|on|for|called))?(?: (.+))?|write(?: something)? about (.+)|(?:write down|note down|remember|remind me)(?: that| to|:)? (.{3,}))$/,
  ([, a, b, c], _, own) => {
    const words = a ?? b ?? c;
    return { say: words ? `Write a note that begins “${cap(own(words))}”` : "Write a note", button: "Write", run: ["write", words && cap(own(words))] };
  }],
  [/^(?:rename|call) (.+?) (?:to|into|as) (.+)$/, ([, from, to], w, own) => {
    const name = cap(own(to!));
    const page = pageNamed(from!, w);
    if (page) return { say: `Rename ${page.name} to ${name}`, edit: (draft) => void (draft.pages.find((p) => p.id === page.id)!.name = name) };
    const thing = meant(from!, w, false);
    if (!thing) return unknown(from!, w);
    if (thing.sheet.part) return renamePart(w.parts.find((p) => p.id === thing.sheet.part)!, name, w);
    if (thing.sheet.note) return { say: `A note takes its name from its first line. Open ${thing.name} to change it.`, button: "Open it", run: ["open", thing.sheet.note] };
    return { say: `${thing.name} cannot have another name.` };
  }],
  [/^(?:put |place |move |have )?(.+?) (?:to|on|at|along) the (left|right|top|bottom)(?: side)?$/, ([, what, edge], w) =>
    onPage(what!, w, (id, name, root) => ({ say: `Put ${name} along the ${edge}${tidy(w)}`, root: insert(without(root, id), null, edge as Side, find(root, id)!), fresh: [id] }))],
  [/^(?:show |open |put |place |move |have |i want )?(.+?) (?:to the |on the )?(beside|next to|left of|right of|above|over|below|under) (.+)$/, ([, what, where, whom], w) => {
    const [a, b] = [meant(what!, w), meant(whom!, w)];
    if (!a || !b) return unknown(a ? whom! : what!, w);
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
      return { say, ...onThis(w, (p) => (p.root = walk(p.root!))), root: w.page.layout === "tidy" ? walk(w.page.root!) : undefined };
    }
    return { say, parts: w.parts.map((p) => (p.id === part ? { ...p, form } : p)), go: `part:${part}` };
  }],
  [/^swap (.+?) (?:and|with) (.+)$/, ([, what, whom], w) =>
    onPage(what!, w, (a, name) => onPage(whom!, w, (b, other, root) => {
      if (a === b) return { say: `${name} and ${other} share one place.` };
      const places = (at: Places) => ([at[a], at[b]] = [{ ...at[a]!, x: at[b]!.x, y: at[b]!.y }, { ...at[b]!, x: at[a]!.x, y: at[a]!.y }]);
      return { say: `Swap ${name} and ${other}`, ...rearranged(w, swap(root, a, b), [a, b], places) };
    }))],
  [/^(remove|delete|erase|throw away|get rid of|close|hide|take away) (?:(?:the |my )?(note|page|part) (?:called )?)?(.+?)(?: (note|page|part))?$/,
    ([, how, before, words, after], w) => removing(how!, before ?? after, words!, w)],
  [/^(?:make )?(.+?) (bigger|larger|wider|taller|smaller|narrower|shorter)$/, ([, what, how], w) =>
    onPage(what!, w, (id, name, root) => {
      const less = ["smaller", "narrower", "shorter"].includes(how!);
      const by = less ? 0.8 : 1.25;
      const places = (at: Places) => void (at[id] = { ...at[id]!, w: Math.max(180, Math.round(at[id]!.w * by)), h: Math.max(120, Math.round(at[id]!.h * by)) });
      return { say: `Make ${name} ${less ? "smaller" : "bigger"}`, ...rearranged(w, grow(root, id, less ? 0.7 : 1.45), [id], places) };
    })],
  [/^(?:show |see )?(?:only|just|nothing but|fill the page with) (.+)$/, ([, what], w) => onPage(what!, w, (id, name) => ({ say: `Fill the page with ${name}`, run: ["fill", id] }))],
  [/^(?:show me|show|see) (.+)$/, ([, words], w) => {
    const thing = pageNamed(words!, w) ? null : meant(words!, w, false);
    return thing && placeOf(thing, w) ? { say: `Show where ${thing.name} is`, button: "Show it", run: ["put", token(thing)] } : opening(words!, w);
  }],
  [/^(?:open|read|go to|jump to|take me to) (.+)$/, ([, words], w) => opening(words!, w)],
  [/^(?:add|put|bring|place) (.+?)(?: here| (?:to|on) this page| on the wall)?$/, ([, words], w) => {
    const thing = meant(words!, w);
    if (!thing) return unknown(words!, w);
    if (placeOf(thing, w)) return { say: `${thing.name} is here already. Show where?`, button: "Show it", run: ["put", token(thing)] };
    return adding(thing, w, `Add ${thing.part ? "everything about " : ""}${thing.name} to this page`);
  }],
];

/** Said like a wish, but not one of those above. */
const LIKE = /\b(beside|next to|side by side|(left|right) of|bigger|larger|smaller)\b|\b(as|into) (a |an |the )?(cards|list|newspaper|year|index|questions|calendar|timeline|phrasebook)$|^(put|move|rename|swap|turn|switch|create|make|change|set) \S/;

/** What was wished for. null: these are words to search for. undefined: not known yet, ask again when more is known. */
export function wish(words: string, w: World): Wish | null | undefined {
  const written = words
    .trim()
    .replace(/[\s.!?]+$/, "")
    .replace(/^(please|(can|could) you( please)?) /i, "")
    .replace(/,? please$/i, "")
    .replace(/^(?:put |make |show |have )?(.+?) and (.+?) (?:side by side|next to each other|beside each other)$/i, "$1 beside $2");
  const said = written.toLowerCase();
  const own = (s: string) => written.slice(said.lastIndexOf(s)).slice(0, s.length);
  const folded = fold(said);
  const name = plain(folded.replace(/^(go|switch|change) to /, "").replace(/ space$/, ""));
  const to = w.spaces?.find((s) => plain(s.name) === name);
  if (to) {
    const [page, part] = [w.pages.find((p) => plain(p.name) === name), named(name, w.parts)];
    const or = page ? { say: `Open the page ${page.name}`, go: page.id } : part && { say: `Open the part ${part.title}`, go: `part:${part.id}` };
    return { say: `Go to the space ${to.name}`, button: "Go there", run: ["space", to.id], ...(or && { or }) };
  }
  const title = () => said.length > 3 && w.titles.some((x) => x.plain.includes(folded)); // "Show me the way" may be a note
  try {
    for (const [is, make] of WISHES) {
      const m = is.exec(said);
      const got = m && make(m, w, own);
      if (!got) continue;
      if (title()) return null;
      // A single word, such as "light", is more often something to find.
      return folded.includes(" ") || !acts(got) ? got : { ...got, mild: true };
    }
  } catch (e) {
    if (e === LATER) return undefined;
    throw e;
  }
  return LIKE.test(said) && !title() ? { say: "This was not understood as a wish. Try “diary beside Italian”." } : null;
}
