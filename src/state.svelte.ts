import { MediaQuery } from "svelte/reactivity";
import { core, type CoreError, type Json, type Part, type Why } from "./core.ts";
import { inLine } from "./line.ts";
import type { Arrangement, Leaf, Message, Node, Page, Pick, Sheet } from "./types.ts";
import { ending, isPicture, shown as endings } from "./ui.ts";

/** One thing that can be undone: the arrangement as it was, or the core's own changes to files. */
interface Step {
  say: string;
  page?: string;
  /** Where it was done. */
  space?: string;
  was?: Arrangement;
  changes?: string[];
  /** The change it was at first, before undo and redo made new ones. */
  first?: number;
}

export const look: Arrangement["look"] = { id: "clear", mode: "auto", hue: 262, ink: false, face: "plain", read: "book", paint: false, size: 1, dense: 1 };

/** How much larger than usual text is, by `look.size`. The same as --tz, for those that must know which size fits. */
export const zoom = () => [0.94, 1, 1.08, 1.17][app.look.size]!;

export const uid = () => Math.random().toString(36).slice(2, 10);
export const leaf = (...tabs: Sheet[]): Leaf => ({ t: "leaf", id: uid(), on: 0, tabs });

/** How everything looks on the first day. */
export function first(parts: Part[]): Arrangement {
  const column = (some: Part[]): Node[] => {
    const kids = some.map((p) => ({ ...leaf({ id: `first ${p.id}`, part: p.id }), id: `first ${p.id}` })); // the same each time it is made
    return kids.length > 1 ? [{ t: "col", size: kids.map(() => 1 / kids.length), kids }] : kids;
  };
  const kids = [...column(parts.slice(0, 2)), ...column(parts.slice(2, 5))];
  const root = kids.length > 1 ? { t: "row" as const, size: [0.6, 0.4], kids } : (kids[0] ?? null);
  return { pages: [{ id: "today", name: "Today", layout: "tidy", root }], look, use: {}, plugins: {}, column: true };
}

const night = new MediaQuery("prefers-color-scheme: dark");

// Always whole new objects, never proxies: undo keeps the old one, and plugins get plain data.
class State {
  arrangement = $state.raw(first([]));
  /** Derived, so that moving a sheet does not count as a change of look. */
  look = $derived(this.arrangement.look);
  /** Whether the window is dark now, also when it follows the computer. */
  dark = $derived(this.look.mode === "dark" || (this.look.mode === "auto" && night.current));
  space = $derived(this.arrangement.space);
  remembered = $state.raw<Record<string, Json>>({});
  steps = $state.raw<Step[]>([]);
  undone = $state.raw<Step[]>([]);
  pick = $state.raw<Pick | null>(null);
  message = $state.raw<Message | null>(null);
  /** The id of the piece shown in the dialog. */
  dialog = $state.raw<string | null>(null);
  /** Why Minna could not start with the chosen folder. The window then shows this and nothing else. */
  halted = $state.raw<{ code?: string; text: string } | null>(null);
  /** Derived, so that remembering something else does not count as a change of page. */
  page = $derived(String(this.remembered.page ?? "today"));
  /** What `go` gave the open page's own sheet. */
  given = $derived(this.remembered.given ?? null);
  /** The page a person has just gone to, or opened Minna at, until its own sheet has been told. */
  opened = $state.raw("");
}
/** Everything the window shows, apart from what is in the folder. Not called `state`, which Svelte would mix up with `$state`. */
export const app = new State();

// ------------------------------------------------------------------ kept on this device

const LIMIT = 400_000; // letters; the core takes at most 1 MB for each key
function newest(steps: Step[]) {
  let some = steps.slice(-30);
  while (JSON.stringify(some).length > LIMIT) some = some.slice(1);
  return some;
}

let kept: Record<string, unknown> = {};
/** Nothing is written before it has been read, or the first day would be written over everything the person has made. */
let ready = false;
/** The last time failed, and that has been said. */
let failing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
/** When it was last written. */
let wrote = 0;
async function write() {
  clearTimeout(timer);
  timer = undefined;
  wrote = Date.now();
  if (!ready) return;
  const { arrangement, remembered, steps, undone } = app;
  const now = { arrangement, remembered, steps, undone };
  const fresh = Object.entries(now).filter(([key, value]) => kept[key] !== value);
  kept = now;
  await Promise.all(
    fresh.map(([key, value]) =>
      core.setSetting("app", key, (Array.isArray(value) ? newest(value) : value) as unknown as Json).catch((e) => {
        delete kept[key];
        if (!failing) trouble(e);
      }),
    ),
  );
  failing = fresh.some(([key]) => !(key in kept));
  if (failing) timer ??= setTimeout(keep, 5000);
}
let writing = Promise.resolve();
/** Writes what is new at once, after what is on its way already. Wait for it before the window closes or another folder is opened. */
export const keep = () => (writing = writing.then(write));
/** What has to be done before the window closes or another folder is opened. */
const last = new Set<() => Promise<unknown>>();
export const atEnd = (run: () => Promise<unknown>) => void last.add(run);
/** What is done before that, by what may write notes and more. */
const before = new Set<() => Promise<unknown>>();
export const atLeave = (run: () => Promise<unknown>) => void before.add(run);
/** Remembers where something is that still moves, such as a list that rolls. It is called when that has come to rest, or the window closes before. */
export const moving = new Set<() => void>();
export const settled = () => Promise.allSettled([...last].map((run) => run()));
export async function end() {
  await Promise.allSettled([...before].map((run) => run()));
  await settled();
  await hops;
  for (const rest of [...moving]) rest();
  await keep();
}
/** `run` opens another folder. From then on nothing is written, since how things lie belongs to the one before. */
export async function leaving(run: () => Promise<unknown>) {
  await end();
  const was = ready;
  ready = false;
  try {
    await run();
  } catch (e) {
    ready = was;
    throw e;
  }
}
/** At once, since Windows may end without asking. Many changes in a row, such as scrolling, are written five times a second. */
const keepSoon = () => (timer ??= setTimeout(keep, Math.max(0, Math.min(200, wrote + 200 - Date.now()))));

/** Until somebody has arranged something, the first day's page is made anew when other parts are found, and is not kept. */
let untouched: Arrangement | undefined;
export function follow(parts: Part[]) {
  if (app.arrangement === untouched) kept.arrangement = app.arrangement = untouched = first(shown(parts));
}
/** The parts on that page. Those a person has seen there stay in their places, and what is new comes after them. */
function shown(parts: Part[]) {
  const had = ((app.remembered.first ?? []) as string[]).flatMap((id) => parts.find((p) => p.id === id) ?? []);
  const rest = had.filter((p) => p.folders.includes("*"));
  const some = [...had.filter((p) => !rest.includes(p)), ...parts.filter((p) => !had.includes(p)).slice(0, 5 - had.length), ...rest];
  const ids = some.map((p) => p.id);
  if (`${ids}` !== `${app.remembered.first}`) remember("first", ids);
  return some;
}

export async function open(parts: Part[]) {
  const saved = (await core.settings("app")) as unknown as Partial<Saved>;
  app.remembered = saved.remembered ?? {};
  const start = first(saved.arrangement ? parts : shown(parts));
  app.arrangement = { ...start, ...saved.arrangement, look: { ...look, ...saved.arrangement?.look } };
  if (!saved.arrangement) untouched = app.arrangement;
  app.steps = saved.steps ?? [];
  app.undone = saved.undone ?? [];
  app.opened = app.page;
  const { arrangement, steps, undone } = app;
  kept = { arrangement, remembered: saved.remembered, steps, undone };
  ready = true;
  addEventListener("pagehide", () => void write()); // also what waits its turn
}
type Saved = { arrangement: Arrangement; remembered: Record<string, Json>; steps: Step[]; undone: Step[] };

/** For what the app should find again but nobody would want to undo. null takes it away. */
export function remember(key: string, value: Json) {
  const { [key]: _, ...others } = app.remembered;
  app.remembered = value === null ? others : { ...others, [key]: value };
  keepSoon();
}

/** Notes have other names now. What lies on a page is the note and not its name, which another may get: so in every space, in the steps,
 *  and in what is remembered. What plugins keep is their own. */
export function renamed(now: (id: string) => string) {
  const done = new Map<unknown, unknown>(); // the steps share what did not change between them, and go on doing so
  const walk = <T>(x: T, key = ""): T => {
    if (typeof x === "string") return (/^(note|trail|draft|read:.*)$/.test(key) ? now(x) : x) as T;
    if (typeof x !== "object" || x === null || key === "data" || key === "plugins") return x;
    if (done.has(x)) return done.get(x) as T;
    const some = Object.entries(x).map(([k, v]) => [k, v, walk(v, Array.isArray(x) ? key : k)] as const).filter(([, v, to]) => v !== to);
    const to = some.length ? Object.assign(Array.isArray(x) ? [...x] : { ...x }, Object.fromEntries(some.map(([k, , to]) => [k, to]))) : x;
    done.set(x, to);
    return to as T;
  };
  app.arrangement = walk(app.arrangement);
  app.remembered = walk(app.remembered);
  // In the step itself: an undo that waits for the disk has it in its hand.
  for (const list of ["steps", "undone"] as const) {
    let other = false;
    for (const s of app[list]) {
      const was = walk(s.was);
      other ||= was !== s.was;
      s.was = was;
    }
    if (other) app[list] = [...app[list]];
  }
  keepSoon();
}

// ------------------------------------------------------------------ changing and undoing

/** Where something is done, for a step that is made later, such as when the disk has answered. */
export const where = () => ({ page: app.page, space: app.space });
export function step(step: Step) {
  app.steps = [...app.steps.slice(-99), { space: app.space, ...step }];
  app.undone = [];
  if (app.message?.actions.length) app.message = null; // its Undo would now mean something else
  keepSoon();
}

/** The draft, with everything that has not changed as the very same object, so that only what has changed is drawn again. */
export function sharing<T>(was: T, draft: T): T {
  type Part = Record<string, unknown>;
  const isPart = (x: unknown): x is Part => typeof x === "object" && x !== null;
  const named = new Map<string, Part>();
  const name = (x: Part) => `${x.t} ${x.id}`; // a leaf and its sheet may have the same id
  const read = (x: unknown): void => {
    if (!isPart(x)) return;
    if (x.id && !named.has(name(x))) named.set(name(x), x);
    Object.values(x).forEach(read);
  };
  read(was);
  const keep = (old: unknown, now: unknown): unknown => {
    if (!isPart(now)) return now;
    // What has a name is found again wherever it has been moved.
    const before = now.id ? named.get(name(now)) : old;
    const keys = Object.keys(now);
    let same = isPart(before) && Array.isArray(before) === Array.isArray(now) && Object.keys(before).length === keys.length;
    for (const k of keys) {
      now[k] = keep((before as Part | undefined)?.[k], now[k]);
      same &&= now[k] === (before as Part)[k];
    }
    return same ? before : now;
  };
  return keep(was, draft) as T;
}

/** A page that an agent has suggested. `by` stands for its name and `mark` for exactly what was suggested. */
export interface Offer { page: Page; by: string; mark: string; why: string; /** The wall that it is suggested for, as it is now: `page` is that one with more on it. */ onto?: Page }
/** Like "part:diary" they join `pages` when they are first changed, and that is a yes. `page/offers.svelte.ts` knows which there are. */
export const offers: { get(id: string): Offer | undefined; /** The open one, as it lies now. */ hold(page: Page): void } = { get: () => undefined, hold() {} };
/** What was answered stays answered: by the name, every version that was. */
export const answer = (draft: Arrangement, { by, mark }: Offer) => void (draft.answered = { ...draft.answered, [by]: [...new Set(draft.answered?.[by]).add(mark)] });

/** The one way to change the arrangement. `say` names the undo step. Empty: not worth one, such as which of two sheets shows. */
export function change(say: string, edit: (draft: Arrangement) => void) {
  const { arrangement: was, page } = app;
  const draft = structuredClone(was);
  let onto: Page | undefined;
  const offer = offers.get(page);
  if (offer) draft.pages.push(structuredClone(offer.page));
  edit(draft);
  if (offer) {
    // Without a name, such as when a sheet is brought up, it is no yes, since it could not be undone. `edit` may have gone to another space.
    const now = allPages(draft).find((p) => p.id === page);
    const other = now && JSON.stringify(now) !== JSON.stringify(offer.page);
    if (now && other && !say) offers.hold(now);
    const yes = now && (draft.answered?.[offer.by]?.includes(offer.mark) || (other && say));
    if (yes) answer(draft, offer);
    // What was suggested for a wall is on it from now on, and is no page of its own.
    onto = yes && offer.onto ? allPages(draft).find((p) => p.id === offer.onto!.id) : undefined;
    if (onto) [onto.root, onto.data] = [now!.root, now!.data];
    if (!yes || onto) for (const s of [draft, ...(draft.spaces ?? [])]) s.pages &&= s.pages.filter((p) => p.id !== page);
  }
  if (JSON.stringify(draft) === JSON.stringify(was)) return;
  lay(sharing(was, draft));
  if (say) step({ say, page, space: was.space, was });
  else keepSoon();
  if (!onto) return;
  // It is seen from where one was.
  const { [page]: view, ...views } = (app.remembered.wall ?? {}) as Record<string, Json>;
  if (view) remember("wall", { ...views, [onto.id]: view });
  go(onto.id);
}

/** Makes one undo step of all that `run` does, such as a new part and the page it is put on. */
export async function together(say: string, run: () => Promise<void>) {
  const { page, arrangement } = app;
  const before = app.steps.at(-1);
  try {
    await run();
  } finally {
    const from = app.steps.lastIndexOf(before!) + 1;
    const made = app.steps.slice(from);
    if (made.length > 1) {
      const changes = made.flatMap((s) => s.changes ?? []);
      app.steps = [...app.steps.slice(0, from), { say, page, space: arrangement.space, was: arrangement, ...(changes.length && { changes }) }];
      keepSoon();
    }
  }
}

const WHY: Record<Why, string> = {
  busy: "is used by another program. Try again in a moment.",
  touched: "has been changed since, so it was left as it is.",
  words: "was left as it is, since words would be gone or there twice.",
  gone: "is gone already.",
  taken: "was left as it is, since something else has its name now.",
  lost: "could not be brought back, since there is no copy of it.",
  readonly: "was left as it is, since it may not be changed.",
  full: "may not be done, since the disk is full. Make room, and then look at it again.",
  outside: "was left as it is, since its place leads out of your folder.",
  copy: "was left as it is, since no copy of it could be kept.",
  failed: "may not be done, since something went wrong. Look at it again in a moment.",
};
/** Trying again does not help. */
const OVER: Why[] = ["touched", "words", "gone", "taken", "lost"];
async function hop(from: "steps" | "undone", to: "steps" | "undone") {
  const s = app[from].at(-1);
  if (!s) return;
  app.message = null;
  const back: Step = { say: s.say, first: s.first ?? Math.max(...(s.changes ?? []).map(Number)) };
  let busy: string[] = [];
  let held: string[] = [];
  let gone = "";
  // The files first: if they cannot be changed now, nothing else is either, and the step is still there to try again.
  if (s.changes) {
    try {
      const { done, refused } = await core.undo(s.changes);
      busy = refused.flatMap((r) => (OVER.includes(r.why) ? [] : r.change));
      // Its words are in no note, so it stays, behind the others.
      if (to === "steps") held = refused.flatMap((r) => (OVER.includes(r.why) ? r.change : []));
      if (refused.length) say(refused.map((r) => `“${r.note.split("/").pop()}” ${WHY[r.why]}`).join(" ") + (held.length ? " Redo still has it." : ""));
      if (busy.length && !done.length) return;
      // It may have been undone before without our knowing. If something was written after that, there is nothing to redo.
      const real = done.filter((d) => !app.undone.some((x) => x.first! > Number(d.by)));
      if (real.length) back.changes = real.map((d) => d.by);
      // What was undone may be the whole note, which should not leave unseen.
      const [one] = done;
      if (to === "undone" && one && !one.note.startsWith(".minna/") && !isPicture(one.note) && !endings.has(ending(one.note)) && (await core.read([one.note]).catch(() => []))[0] === null) gone = ". The note is not in your folder now.";
    } catch (e) {
      return trouble(e);
    }
  }
  // What was busy is a step of its own, to try again.
  const part = (changes: string[]): Step[] => (changes.length ? [{ ...s, was: undefined, changes }] : []);
  app[from] = [...part(held), ...app[from].flatMap((x) => (x !== s ? x : part(busy)))];
  // To where it was done, so that it is seen. If a space goes with it, to that one, which is then where one comes back to.
  const goes = s.was && app.arrangement.spaces?.find((x) => !has(s.was!, x.id));
  enter(goes?.id ?? s.space ?? FIRST);
  Object.assign(back, where());
  if (s.was) {
    back.was = app.arrangement;
    lay(s.was);
  }
  if (s.page && s.page !== app.page) go(s.page);
  if (back.was || back.changes) {
    app[to] = [...app[to], back];
    if (!app.message) say(`${to === "undone" ? "Undone" : "Done again"}: ${s.say}${gone}`, ...(to === "undone" ? [{ title: "Redo", run: redo }] : []));
  } else if (!app.message) return hop(from, to);
  void keep(); // at once: the core has it already
}
let turn: Promise<unknown> = Promise.resolve();
let back: Promise<unknown> = turn;
let long = 0;
/** What changes files is done one at a time, so that the steps lie in the order of the core's changes. Of each plugin only one waits here,
 *  and its others behind that one, so that a flood of them holds up nobody who writes. */
export const inTurn = <T>(run: () => Promise<T>): Promise<T> =>
  inLine(1, () => {
    const next = turn.then(run);
    turn = next.catch(() => {});
    return next;
  });
/** For an undo of so many changes. It waits for its turn, but nobody who writes waits for one of hundreds: the core lets them in. */
export function backInTurn<T>(many: number, run: () => Promise<T>): Promise<T> {
  const next = Promise.all([turn, back]).then(run);
  back = next.catch(() => {});
  if (many < 2 && !long) turn = back;
  else {
    long++;
    void back.then(() => long--);
  }
  return next;
}
let hops: Promise<void> = Promise.resolve();
/** What was just typed is a step first. */
const travel = (from: "steps" | "undone", to: "steps" | "undone") => (hops = hops.then(settled).then(() => backInTurn(app[from].at(-1)?.changes?.length ?? 0, () => hop(from, to))).catch(trouble));
export const undo = () => travel("steps", "undone");
export const redo = () => travel("undone", "steps");

// ------------------------------------------------------------------ spaces

/** What there was before the second space was made. */
export const FIRST = "";
const idOf = (a: Arrangement) => a.space ?? FIRST;
const has = (a: Arrangement, id: string) => (a.spaces ?? [{ id: FIRST }]).some((s) => s.id === id);
/** The open one. undefined: there are none. */
export const spaceOf = (a: Arrangement) => a.spaces?.find((s) => s.id === a.space);
/** Every page, also those of the other spaces. */
export const allPages = (a: Arrangement) => [a, ...(a.spaces ?? [])].flatMap((s) => s.pages ?? []);

/** Puts away the pages and the look of the open space, and takes out those of another. */
export function turnTo(draft: Arrangement, to: string) {
  const { pages, look } = draft;
  Object.assign(spaceOf(draft)!, { pages, look });
  draft.space = to;
  const now = spaceOf(draft)!;
  Object.assign(draft, { pages: now.pages, look: now.look });
  delete now.pages;
  delete now.look;
}
/** Opens another space where one left it. That is no step to undo. */
export function enter(id: string) {
  if (id !== app.arrangement.space && app.arrangement.spaces && has(app.arrangement, id)) change("", (draft) => turnTo(draft, id));
}
/** Shows this arrangement. If another space is open in it, one is where one was there. */
function lay(next: Arrangement) {
  const [from, to] = [app.arrangement, next].map(idOf) as [string, string];
  app.arrangement = next;
  if (from === to) return;
  const { page, given, trail, open, spaces, ...others } = app.remembered;
  const places = { ...(spaces as object), [from]: { page, given, trail, open } } as unknown as Record<string, Record<string, Json>>;
  app.pick = null;
  app.remembered = { ...others, ...(places[to] ?? { page: next.pages[0]?.id ?? "today" }), spaces: places };
  app.opened = app.page;
}

// ------------------------------------------------------------------ pages

/** "part:diary" and "form:night" are pages that need no making. They join `pages` when they are first changed. */
function made(id: string): Page {
  const [kind, ref = ""] = id.split(":");
  const sheet: Sheet = kind === "part" ? { id, part: ref } : { id, form: ref };
  return { id, name: "", layout: "tidy", root: { t: "leaf", id, on: 0, tabs: [sheet] } };
}
const find = (a: Arrangement, id: string) => a.pages.find((p) => p.id === id) ?? (/^(part|form):/.test(id) ? made(id) : (offers.get(id)?.page ?? a.pages[0] ?? made("form:list")));

export function openPage(): Page {
  const page = find(app.arrangement, app.page);
  const data = app.given;
  const give = (n: Node): Node => (n.t === "leaf" ? { ...n, tabs: n.tabs.map((s) => (s.id === page.id ? { ...s, data } : s)) } : { ...n, kids: n.kids.map(give) });
  return data === null || !page.root ? page : { ...page, root: give(page.root) };
}
/** `change` for the open page. */
export const changePage = (say: string, edit: (page: Page) => void) =>
  change(say, (draft) => {
    const page = find(draft, app.page);
    if (!draft.pages.includes(page)) draft.pages.push(page);
    edit(page);
  });

/** `data` is for the sheet that a page such as "form:quiz" is made of. null goes back to the page before, with its data. */
export function go(to: string | null, data: Json = null) {
  type Visit = { page: string; data: Json };
  const kept = app.remembered.trail as unknown;
  // Not to a page that is gone. One with a ":" may be a plugin's, which only the plugin knows.
  const trail = (Array.isArray(kept) ? (kept as Visit[]) : []).filter((v) => v?.page && (v.page.includes(":") || find(app.arrangement, v.page).id === v.page));
  const here = { page: app.page, data: app.given };
  const back = to === null;
  if (to === null) ({ page: to, data } = trail.at(-1) ?? { page: "today", data: null });
  if (to === "today") to = find(app.arrangement, to).id; // every space has a first page of its own
  app.opened = to;
  if (JSON.stringify(data) !== JSON.stringify(here.data)) remember("given", data);
  if (to === here.page) return;
  app.pick = null;
  // Whoever returns to a page has walked back, so that nobody goes round in circles.
  const at = trail.findLastIndex((v) => v.page === to);
  remember("trail", (back || at >= 0 ? trail.slice(0, Math.max(0, at)) : [...trail, here].slice(-9)) as unknown as Json);
  remember("page", to);
}

/** Choosing the same thing again lets go of it. */
export const choose = (pick: Pick | null) => {
  app.pick = pick && pick.label === app.pick?.label ? null : pick;
};

// ------------------------------------------------------------------ messages

let away: ReturnType<typeof setTimeout> | undefined;
export function say(text: string, ...actions: Message["actions"]) {
  clearTimeout(away);
  app.message = { text, actions };
  away = setTimeout(() => (app.message = null), actions.length ? 10_000 : 4000);
}

const SAID: Partial<Record<CoreError["code"], string>> = {
  busy: "Another program is using the file. Try again in a moment.",
  readonly: "This file cannot be changed.",
  full: "The disk is full. Copy what you wrote somewhere safe.",
  folder: "Your notes folder cannot be reached.",
  running: "Minna already has this folder open.",
  newer: "These notes were last used by a newer Minna. Update to open them.",
  taken: "Another note already has that name.",
  name: "That name cannot be used for a file.",
};
function told(e: unknown) {
  console.error(e);
  const { code, message } = (e ?? {}) as Partial<CoreError>;
  return { code, text: (code && SAID[code]) ?? `Something went wrong: ${message ?? e}` };
}
/** For what failed with nobody else to tell. */
export const trouble = (e: unknown) => say(told(e).text);
/** For what failed so early that there is nothing to show. */
export const halt = (e: unknown) => void (app.halted = told(e));
