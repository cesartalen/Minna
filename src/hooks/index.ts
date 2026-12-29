import { core, type Changed, type Note, type NoteId } from "../core.ts";
import { hooked, notes } from "../notes.svelte.ts";
import { failed, fell, plugins } from "../plugins.svelte.ts";
import { list, ownerOf, watch } from "../registry.svelte.ts";
import { go, inTurn, say } from "../state.svelte.ts";
import type { Deed, Entry, Hook } from "../types.ts";
import { as } from "../who.ts";
import { parse, source } from "../write/md.ts";
import { pairs } from "../write/versions.ts";
import { asking, hand } from "../write/hand.ts";
import { isBlank, still } from "../write/writing.svelte.ts";

/**
 * What plugins do before and after something happens to a note, and now and then. None of it is waited for by anybody who writes:
 * words are in the file before a hook is asked about them, and what it makes of them is a change of its own, in its plugin's name.
 */
const WAIT = 1000; // ms for a text. What comes later is not used
const HOLD = 300; // ms that a move or a removal waits
const LONG = 30_000; // ms after which a hook that has not answered is no longer taken to be at work
const LEAST = 10; // seconds between two times
const TURNS = 20; // so many times in a minute may plugins take turns

const title = (id: NoteId) => `“${notes.get(id)?.title ?? id}”`;

type Way = "before" | "after" | "tick";
/** How many times in a row each way has failed. After three the hook is taken away, as a view that fails is. */
const strikes = new WeakMap<Hook, Partial<Record<Way, number>>>();
function bad(hook: Hook, way: Way, e: unknown) {
  const owner = ownerOf(hook);
  if (!owner) return; // turned off meanwhile
  const n = (strikes.get(hook)?.[way] ?? 0) + 1;
  strikes.set(hook, { ...strikes.get(hook), [way]: n });
  if (n < 3) failed(owner, e);
  else fell("hook", hook, e);
}
/** Its own work, under its own name. It cannot write where the caret is. What comes after `ms` is no success. */
async function work(hook: Hook, way: Way, deed?: Deed, ms = Infinity): Promise<string | void> {
  const id = ownerOf(hook);
  if (!id) return;
  const begun = Date.now();
  const at = { id };
  (hand.hooks ??= []).push(at);
  const over = () => (hand.hooks = hand.hooks?.filter((h) => h !== at));
  const timer = setTimeout(over, Math.min(ms, LONG)); // it may never answer
  try {
    const answer = await as({ id, listed: true }, () => asking(() => hook[way]?.(deed!)));
    if (Date.now() - begun < ms) strikes.set(hook, { ...strikes.get(hook), [way]: 0 });
    return answer;
  } catch (e) {
    bad(hook, way, e);
  } finally {
    clearTimeout(timer);
    over();
  }
}
/** `late`: what is said when it has not answered in time. */
async function before(hook: Hook, deed: Deed, ms: number, late: string) {
  let timer: ReturnType<typeof setTimeout>;
  const out = Symbol();
  const answer = await Promise.race([work(hook, "before", deed, ms), new Promise<symbol>((ok) => (timer = setTimeout(ok, ms, out)))]);
  clearTimeout(timer!);
  if (answer !== out) return answer;
  bad(hook, "before", new Error(`its hook “${hook.id}” took too long, so ${late}`));
}
const asked = (by?: string) => list("hook").filter((h) => h.before && ownerOf(h) !== by);

/** What a hook has done in a note, by paragraphs: how it was, and what each was before the hook made it what it is. Is one of them as before
 *  again, somebody has taken that back, and then the hook leaves the paragraph alone, however they write on in it. */
interface Done { was: string[]; from: Map<string, string>; left: Set<string> }
const done = new WeakMap<Hook, Map<NoteId, Done>>();
/** The front matter is the first of them. */
const cut = (text: string) => {
  const { front, blocks } = parse(text);
  const all = [front, ...blocks.map(source)];
  let end = 0;
  return { all, at: all.map((one, i) => (end += one.length + (i > 1 ? blocks[i - 2]!.sep.length : 0)) - one.length) };
};
function follow(its: Done, all: string[]) {
  its.left = new Set(pairs(its.was, all).flatMap(([i, j]) => {
    const [was, now] = [its.was[i]!, all[j]!];
    return (its.left.has(was) && its.from.get(now) !== was) || (was !== now && its.from.get(was) === now) ? now : [];
  }));
  its.was = all;
}

/** A text is saved. What a hook makes of it is saved too, unless somebody has written on: then it is asked again soon. */
async function saved(kind: "save" | "make", id: NoteId, text: string, head: number, by?: string) {
  if ((by && quiet()) || id.startsWith(".minna/")) return;
  for (const hook of asked(by)) {
    let answer = await before(hook, { kind, note: id, text, by: by ?? "app" }, WAIT, `${title(id)} was saved as it was written`);
    const its = done.get(hook)?.get(id) ?? { was: [], from: new Map(), left: new Set() };
    const now = cut(text).all;
    follow(its, now);
    if (typeof answer !== "string" || answer === text) continue;
    if (isBlank(answer) && !isBlank(text)) {
      bad(hook, "before", new Error(`its hook “${hook.id}” gave back an empty text, so ${title(id)} was left as it was`));
      continue;
    }
    const { all, at } = cut(answer);
    const twos = pairs(now, all);
    for (const [i, j] of twos.toReversed()) {
      if (!its.left.has(now[i]!) || now[i] === all[j]) continue;
      answer = answer.slice(0, at[j]) + now[i] + answer.slice(at[j]! + all[j]!.length);
      all[j] = now[i]!;
    }
    // Without pairs, as when it joins two paragraphs, only all of it can be known again.
    if (answer === text || (twos.length < all.length && its.from.get(answer) === text)) continue;
    const owner = ownerOf(hook);
    const saved = await inTurn(async () => (owner && still(id, text) ? as({ id: owner, listed: true }, () => core.write(id, head, answer)) : undefined)).catch((e) => bad(hook, "before", e));
    if (!saved?.ok) return;
    if (its.from.size > 500) its.from.clear();
    for (const [i, j] of twos) if (now[i] !== all[j]) its.from.set(all[j]!, now[i]!);
    its.from.set(answer, text);
    its.was = all;
    done.set(hook, (done.get(hook) ?? new Map()).set(id, its));
    if (text.length - answer.length > Math.max(200, text.length / 2)) say(`${plugins.list.find((p) => p.id === owner)?.name} took away much of ${title(id)}.`, { title: "See what", run: () => go("form:night") });
    [text, head] = [answer, saved.head];
  }
}

// ------------------------------------------------------------------ afterwards

/** Two that answer each other would never end. */
let turns: number[] = [];
let last = "";
let until = 0;
const quiet = () => Date.now() < until;
function turn(plugin: string) {
  const now = Date.now();
  if (plugin === last || quiet()) return;
  turns = [...turns.filter((t) => t > now - 60_000), now];
  if (turns.length > TURNS) {
    until = now + 60_000;
    turns = [];
    const e = new Error(`it and the plugin ${last} go on changing notes because of each other, so neither hears of it for a minute`);
    failed(plugin, e);
  }
  last = plugin;
}

const waiting: [Hook, Deed][] = [];
function heard(c: Changed, had: Map<NoteId, Note>) {
  if (c.by === "index") return;
  if (c.plugin) turn(c.plugin);
  const by = c.plugin ?? c.by;
  const hooks = list("hook").filter((h) => h.after && ownerOf(h) !== by);
  if (!hooks.length || (c.plugin && quiet())) return;
  const moved = new Set(c.renamed.map((r) => r.to));
  const deeds: Deed[] = [
    ...c.renamed.map(({ from, to }): Deed => ({ kind: "move", note: from, to, by })),
    ...c.removed.map((note): Deed => ({ kind: "remove", note, by })),
    // A note is told of too when another that leads to it has another name.
    ...c.notes.flatMap(({ id, head }): Deed[] => (moved.has(id) || had.get(id)?.head === head ? [] : [{ kind: had.has(id) ? "save" : "make", note: id, by }])),
  ];
  const idle = !waiting.length;
  for (const deed of deeds) for (const hook of hooks) waiting.push([hook, deed]);
  if (idle) setTimeout(drain);
}
/** An agent may have changed thousands at once, and the page goes on meanwhile. */
function drain() {
  const end = performance.now() + 10;
  while (waiting.length && performance.now() < end) {
    const [hook, deed] = waiting.shift()!;
    void work(hook, "after", deed);
  }
  if (waiting.length) setTimeout(drain);
}

// ------------------------------------------------------------------ now and then

const due = new Map<Hook, number>();
const busy = new WeakSet<Hook>();
let clock: ReturnType<typeof setTimeout> | undefined;
const next = (hook: Hook) => due.set(hook, Date.now() + Math.max(LEAST, hook.every!) * 1000);
/** One at a time with a second between, also when the computer wakes and all of them are late. Each runs once then. */
function plan() {
  clearTimeout(clock);
  if (due.size) clock = setTimeout(tick, Math.min(3_600_000, Math.max(1000, Math.min(...due.values()) - Date.now())));
}
function tick() {
  const [hook, at] = [...due].reduce((a, b) => (b[1] < a[1] ? b : a));
  if (at <= Date.now()) {
    next(hook);
    if (!busy.has(hook)) {
      busy.add(hook);
      void work(hook, "tick").finally(() => busy.delete(hook));
    }
  }
  plan();
}

export default [] satisfies Entry[];
export function start() {
  hooked.saved = (...what) => void saved(...what);
  hooked.heard = heard;
  hooked.before = (deed, by) => {
    const hooks = asked(by);
    if (hooks.length) return Promise.all(hooks.map((h) => before(h, { ...deed, by: by ?? "app" }, HOLD, `${title(deed.note)} was ${deed.kind}d without it`)));
  };
  watch(
    () => list("hook").filter((h) => h.every),
    (hooks) => {
      for (const hook of due.keys()) if (!hooks.includes(hook)) due.delete(hook);
      for (const hook of hooks) if (!due.has(hook)) next(hook);
      plan();
    },
  );
}
