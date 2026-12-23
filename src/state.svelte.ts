import { core, type CoreError, type Json, type Part } from "./core.ts";
import type { Arrangement, Leaf, Message, Node, Page, Pick, Sheet } from "./types.ts";

/** One thing that can be undone: the arrangement as it was, or the core's own changes to files. */
interface Step { say: string; page?: string; was?: Arrangement; changes?: string[] }

export const look: Arrangement["look"] = { id: "clear", mode: "auto", hue: 262, ink: false, face: "plain", read: "book", paint: false, size: 1, dense: 1 };

/** How much larger than usual text is, by `look.size`. The same as --tz, for those that must know which size fits. */
export const zoom = () => [0.94, 1, 1.08, 1.17][app.arrangement.look.size]!;

export const uid = () => Math.random().toString(36).slice(2, 10);
export const leaf = (...tabs: Sheet[]): Leaf => ({ t: "leaf", id: uid(), on: 0, tabs });

function first(parts: Part[]): Arrangement {
  const column = (some: Part[]): Node[] => {
    const kids = some.map((p) => leaf({ id: uid(), part: p.id }));
    return kids.length > 1 ? [{ t: "col", size: kids.map(() => 1 / kids.length), kids }] : kids;
  };
  const kids = [...column(parts.slice(0, 2)), ...column(parts.slice(2, 5))];
  const root = kids.length > 1 ? { t: "row" as const, size: [0.6, 0.4], kids } : (kids[0] ?? null);
  return { pages: [{ id: "today", name: "Today", layout: "tidy", root }], look, use: {}, plugins: {}, column: true };
}

// Always whole new objects, never proxies: undo keeps the old one, and plugins get plain data.
class State {
  arrangement = $state.raw(first([]));
  remembered = $state.raw<Record<string, Json>>({});
  steps = $state.raw<Step[]>([]);
  undone = $state.raw<Step[]>([]);
  pick = $state.raw<Pick | null>(null);
  message = $state.raw<Message | null>(null);
  /** The id of the piece shown in the dialog. */
  dialog = $state.raw<string | null>(null);
  get page() {
    return String(this.remembered.page ?? "today");
  }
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
let timer: ReturnType<typeof setTimeout> | undefined;
function keep() {
  clearTimeout(timer);
  timer = undefined;
  const { arrangement, remembered, steps, undone } = app;
  const now = { arrangement, remembered, steps, undone };
  for (const [key, value] of Object.entries(now)) {
    if (kept[key] === value) continue;
    const json = Array.isArray(value) ? newest(value) : value;
    core.setSetting("app", key, json as unknown as Json).catch(trouble);
  }
  kept = now;
}
/** Many changes in a row, such as scrolling, are written once. */
const keepSoon = () => (timer ??= setTimeout(keep, 200));

export async function open(parts: Part[]) {
  const saved = (await core.settings("app")) as unknown as Partial<Saved>;
  const start = first(parts);
  app.arrangement = { ...start, ...saved.arrangement, look: { ...look, ...saved.arrangement?.look } };
  app.remembered = saved.remembered ?? {};
  app.steps = saved.steps ?? [];
  app.undone = saved.undone ?? [];
  addEventListener("pagehide", () => timer && keep());
}
type Saved = { arrangement: Arrangement; remembered: Record<string, Json>; steps: Step[]; undone: Step[] };

/** For what the app should find again but nobody would want to undo. null takes it away. */
export function remember(key: string, value: Json) {
  const { [key]: _, ...others } = app.remembered;
  app.remembered = value === null ? others : { ...others, [key]: value };
  keepSoon();
}

// ------------------------------------------------------------------ changing and undoing

export function step(step: Step) {
  app.steps = [...app.steps.slice(-99), step];
  app.undone = [];
  app.message = null; // its Undo would now mean something else
  keepSoon();
}

/** The one way to change the arrangement. `say` names the undo step. Empty: not worth one, such as which of two sheets shows. */
export function change(say: string, edit: (draft: Arrangement) => void) {
  const was = app.arrangement;
  const draft = structuredClone(was);
  edit(draft);
  if (JSON.stringify(draft) === JSON.stringify(was)) return;
  app.arrangement = draft;
  if (say) step({ say, page: app.page, was });
  else keepSoon();
}

async function hop(from: "steps" | "undone", to: "steps" | "undone") {
  const s = app[from].at(-1);
  if (!s) return;
  app[from] = app[from].slice(0, -1);
  app.message = null;
  const back: Step = { say: s.say };
  if (s.was) {
    Object.assign(back, { was: app.arrangement, page: app.page });
    app.arrangement = s.was;
    if (s.page) go(s.page);
  }
  if (s.changes) {
    try {
      const { done, refused } = await core.undo(s.changes);
      if (done.length) back.changes = done.map((d) => d.by);
      if (refused.length) say(`${refused.map((r) => `“${r.note.split("/").pop()}”`).join(", ")} has been changed since, so it was left as it is.`);
    } catch (e) {
      app[from] = [...app[from], s];
      return trouble(e);
    }
  }
  if (back.was || back.changes) app[to] = [...app[to], back];
  keepSoon();
}
// One at a time: undoing in files takes a moment, and the next may build on it.
let turn: Promise<void> = Promise.resolve();
export const undo = () => (turn = turn.then(() => hop("steps", "undone")));
export const redo = () => (turn = turn.then(() => hop("undone", "steps")));

// ------------------------------------------------------------------ pages

/** "part:diary" and "form:night" are pages that need no making. They join `pages` when they are first changed. */
function made(id: string): Page {
  const [kind, ref = ""] = id.split(":");
  const sheet: Sheet = kind === "part" ? { id, part: ref } : { id, form: ref };
  return { id, name: "", layout: "tidy", root: { t: "leaf", id, on: 0, tabs: [sheet] } };
}
const find = (a: Arrangement, id: string) => a.pages.find((p) => p.id === id) ?? (/^(part|form):/.test(id) ? made(id) : (a.pages[0] ?? made("form:list")));

export const openPage = () => find(app.arrangement, app.page);
/** `change` for the open page. */
export const changePage = (say: string, edit: (page: Page) => void) =>
  change(say, (draft) => {
    const page = find(draft, app.page);
    if (!draft.pages.includes(page)) draft.pages.push(page);
    edit(page);
  });

export function go(page: string) {
  if (page === app.page) return;
  app.pick = null;
  remember("page", page);
}

/** Choosing the same thing again lets go of it. */
export const choose = (pick: Pick | null) => {
  app.pick = pick && pick.label === app.pick?.label ? null : pick;
};

// ------------------------------------------------------------------ messages

let away: ReturnType<typeof setTimeout> | undefined;
export function say(text: string, action?: Message["action"]) {
  clearTimeout(away);
  app.message = { text, action };
  away = setTimeout(() => (app.message = null), action ? 8000 : 5000);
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
/** For what failed with nobody else to tell. */
export function trouble(e: unknown) {
  console.error(e);
  const { code, message } = (e ?? {}) as Partial<CoreError>;
  say((code && SAID[code]) ?? `Something went wrong: ${message ?? e}`);
}
