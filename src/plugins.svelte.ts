import { flushSync, untrack } from "svelte";
import { core, type CoreError, type PluginInfo } from "./core.ts";
import { files } from "./files/files.svelte.ts";
import { changes, notes, questions } from "./notes.svelte.ts";
import { into } from "./page/drag.svelte.ts";
import { powers } from "./powers.ts";
import * as registry from "./registry.svelte.ts";
import * as settings from "./settings.svelte.ts";
import Slot from "./Slot.svelte";
import { app, atEnd, atLeave, change, choose, go, redo, remember, say, together, trouble, undo } from "./state.svelte.ts";
import type { Entries, Kind, LogEntry, Minna, Plugin } from "./types.ts";
import { held, isPicture } from "./ui.ts";
import { as } from "./who.ts";
import { grouped, hand } from "./write/hand.ts";

// Those that ship with the app are part of its code.
const bundled = import.meta.glob<Plugin>("./plugins/*/main.ts", { eager: true });

class Plugins {
  /** All there are, as the core knows them. */
  list = $state.raw<PluginInfo[]>([]);
  /** What went wrong, by the plugin's id. */
  errors = $state.raw<Record<string, string>>({});
  /** The ids of those that run. */
  running = $state.raw<string[]>([]);
  /** Whose tools each of them has asked for. */
  uses = $state.raw<Record<string, string[]>>({});
  /** Those from the folder were left out this time. */
  safe = $state.raw(false);
}
export const plugins = new Plugins();
const stops = new Map<string, () => void>();
/** What each does before it stops, or the window closes. */
const leaves = new Map<string, Set<() => unknown>>();
/** Whoever has not saved what is being written within two seconds holds up nobody. */
const leave = (id: string) =>
  Promise.race([
    Promise.all([...(leaves.get(id) ?? [])].map(async (run) => run()).map((one) => one.catch((e) => note(id, shown(e, id))))),
    new Promise((ok) => setTimeout(ok, 2000)),
  ]);
atLeave(() => Promise.all(plugins.running.map(leave)));

// ------------------------------------------------------------------ what whoever makes a plugin can read, in `.minna/errors.txt`

/** By the plugin's id, since it was last turned on. Each thing once, and at most ten, so nothing that repeats can fill the file. */
const wrong = new Map<string, Map<string, string>>();
/** Views that threw and were taken out: 'form "tides"'. */
const away = new Map<string, Set<string>>();
/** Still run in the version before, since the new one could not be read. */
const old = new Set<string>();
/** Did not start, so that what is said of it is about these files and no later ones. */
const failing = new Set<string>();
/** Whose main.js has not come to its end. */
const loading = new Set<string>();
let telling: ReturnType<typeof setTimeout> | undefined;
let told: string | undefined;
/** Not begun in a safe start: what broke the last one is still in the file. */
let begun = false;

/** Of those that are being made, see `making.svelte.ts`: the last they have written in the console, the last picture that was asked for,
 *  and when what runs began. */
export const said = new Map<string, string[]>();
export const asked = new Map<string, string>();
const since = new Map<string, string>();

export const now = () => new Date().toLocaleTimeString("sv");
function note(id: string, what: string) {
  const mine = wrong.get(id) ?? new Map<string, string>();
  // The same words from the same line are the same fault, whoever called.
  const key = what.split("\n", 2).join();
  if (mine.size < 10 && !mine.has(key)) wrong.set(id, mine.set(key, `${now()} ${what}`));
  tell();
}
/** The error, and the lines of its stack that are the plugin's own: "at draw (main.js:60:29)". */
function shown(e: unknown, by: string) {
  const { name = "Error", code, message, stack = "", id } = (e ?? {}) as Partial<Error & CoreError>;
  const at = stack.split("\n").filter((line) => /^\s+at .*\/plugins\//.test(line)).slice(0, 6);
  return [`${typeof code === "string" ? code : name}: ${message ?? e}${id ? ` (${id})` : ""}`.replace(/\s+/g, " ").slice(0, 500), ...at.map((line) => line.replace(/\w+:\/\/[^ )]*?\/plugins\/([^/]+\/)\d+\//, (_, of) => (of === `${by}/` ? "" : of)))].join("\n");
}
function state(p: PluginInfo) {
  const error = p.error.replace(/\.$/, "");
  if (p.state === "broken" && !p.url) return `cannot be used: ${error}`;
  if (!allowed(p)) return p.state === "off" ? "is turned off" : "waits for the person to turn it on";
  const newer = p.state !== "changed" ? "" : error ? `The new ones cannot be used: ${error}` : !p.making ? 'The person has not pressed "Use the new one"' : p.powers.some((x) => !p.had.includes(x)) ? 'They ask for a power that the person has not said yes to. They can press "Use the new one"' : "The new ones begin when the person has stopped writing";
  const slow = loading.has(p.id) && "main.js has not come to its end yet";
  if (!plugins.running.includes(p.id)) return plugins.safe && !wrong.has(p.id) ? "is off this time, since Minna was started without plugins" : slow ? `has not started: ${slow}` : newer ? `did not start, and its files have changed since. ${newer}` : "did not start";
  const lost = away.get(p.id);
  return [
    p.making ? `runs since ${since.get(p.id)}. It begins again by itself when its files are saved` : "runs",
    lost?.size && `without the ${[...lost].join(" and the ")}, taken away because of an error until ${p.making ? "its files are saved again" : "the person turns the plugin on again"}`,
    newer ? `as it was before the files were last changed. ${newer}` : slow ? `as it was before: in the new files ${slow}` : old.has(p.id) && "as it was before: the new files did not start",
  ].filter(Boolean).join(", but ");
}
/** Soon, and once for all that happens together. */
export function tell(ms = 200) {
  if (begun) telling ??= setTimeout(report, ms);
}
async function report() {
  clearTimeout(telling);
  telling = undefined;
  const text = plugins.list.filter((p) => !p.bundled).map((p) =>
      [`${p.name} (${p.id}): ${state(p)}.`, ...(wrong.get(p.id)?.values() ?? []), ...(p.making ? [asked.get(p.id) ?? [], said.has(p.id) ? ["Console:", ...said.get(p.id)!] : []].flat() : [])].join("\n")).join("\n\n");
  if (text === told) return;
  told = text;
  await core.pluginReport(text && `Written by Minna ${new Date().toLocaleDateString("sv")} ${now()}\n\n${text}\n`).catch((e) => {
    told = undefined; // the next one tries again
    console.error(e);
  });
}
function begin() {
  if (begun) return;
  begun = true;
  addEventListener("securitypolicyviolation", blocked);
  addEventListener("keydown", () => (pressed = performance.now()), true);
  addEventListener("compositionstart", (e) => (composing = e.target), true);
  addEventListener("compositionend", () => ((composing = null), (pressed = performance.now())), true);
  registry.watch(() => [plugins.list, plugins.running], () => tell());
  atEnd(report);
}

/** Whose promise it was, for errors from the core, which have no stack. */
const owners = new WeakMap<object, string>();
/** Otherwise a plugin's own address is in the error, or in what the browser says about it. */
export const whose = (e: unknown, file = "") => owners.get(e as object) ?? /\/plugins\/([a-z0-9-]+)\//.exec(`${(e as Error)?.stack} ${file}`)?.[1];

/** What those that have stopped are told. It is for whoever makes the plugin, and nothing that the person can do anything about. */
const over = new WeakSet<object>();
/** What nobody caught. */
export function uncaught(e: unknown, file?: string) {
  const id = whose(e, file);
  if (id && over.has(e as object)) note(id, shown(e, id));
  else if (id) failed(id, e);
}
/** The page's rules stopped something, such as `style="..."` in HTML. Nothing is thrown then. */
function blocked({ sourceFile, effectiveDirective, blockedURI, lineNumber }: SecurityPolicyViolationEvent) {
  const [, id, file] = /\/plugins\/([a-z0-9-]+)\/\d+\/(.*)/.exec(sourceFile) ?? [];
  if (id) note(id, `Blocked by ${effectiveDirective}: ${blockedURI}\n    at ${file}:${lineNumber}`);
}

/** Tells about an error, and whose it is if that is known. */
export function failed(id: string | undefined, e: unknown) {
  id ??= whose(e);
  if (id) note(id, shown(e, id));
  const name = plugins.list.find((p) => p.id === id)?.name;
  if (!id || !name) return trouble(e);
  console.error(e);
  const { message = String(e), code } = (e ?? {}) as Partial<CoreError>;
  plugins.errors = { ...plugins.errors, [id]: message || code! };
  say(`${name} has a problem: ${message || code}`);
}

/** A view threw when it was shown. It is taken out, so that the one under it is shown. If there is none, or
 *  it is Minna's own, and another plugin (`by`) showed it, its props were wrong. */
export function fell(kind: Kind, view: { id: string }, e: unknown, by?: string) {
  const owner = registry.ownerOf(view);
  if (by && owner !== by && (owner === "minna" || registry.last(view))) return failed(by, e);
  registry.drop(view);
  if (owner) away.set(owner, (away.get(owner) ?? new Set()).add(`${kind} "${view.id}"`));
  failed(owner, e);
}

/** What a view says about itself when Minna draws around it. If it throws it is taken out, and nothing else goes with it. */
export function answered<T>(kind: Kind, view: { id: string }, ask: () => T): T | undefined {
  try {
    return ask();
  } catch (e) {
    queueMicrotask(() => fell(kind, view, e));
  }
}

interface Times { n: number; at: number }
/** More than `most` times in so many ms? Then it is so until it has been still for as long. */
function often(times: Times, most: number, ms: number) {
  const now = performance.now();
  if (now - times.at > ms) Object.assign(times, { n: 0, at: now });
  if (++times.n > most) times.at = now;
  return times.n > most;
}

/** An edit in place of the arrangement is neither shown nor kept. Seen by its text, since freezing it would stop Minna too.
 *  Only within one task, and when only one plugin has read it there: nobody is named when it is not certain who it was. */
const readers = new Set<string>();
function compare(id: string) {
  if (!readers.size) {
    const what = app.arrangement;
    const text = JSON.stringify(what);
    queueMicrotask(() => {
      if (readers.size === 1 && text !== JSON.stringify(what)) note([...readers][0]!, "Did nothing: minna.state.arrangement was edited in place. Use minna.change");
      readers.clear();
    });
  }
  readers.add(id);
}

const css = (href: string) =>
  new Promise<HTMLLinkElement>((ok, no) => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    link.onload = () => ok(link);
    link.onerror = () => {
      link.remove();
      no(new Error("its CSS could not be read"));
    };
    document.head.append(link);
  });

async function load(p: PluginInfo) {
  if (p.api !== 1) throw new Error(`it is made for another version of Minna (${p.api})`);
  await settings.ready(p.id);
  const inside = bundled[`./plugins/${p.id}/main.ts`];
  if (inside) return { code: inside };
  const link = p.css ? css(`${p.url}main.css`) : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => (timer = setTimeout(no, 10_000, new Error("main.js has not come to its end in 10 seconds. It waits at its top for something that does not come"))));
  try {
    const [code, style] = await Promise.race([late, Promise.all([import(/* @vite-ignore */ `${p.url}main.js`) as Promise<Plugin>, link])]);
    return { code, link: style };
  } catch (e) {
    link?.then((l) => l.remove(), () => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** When the yes was given to each that has been started here, also if that failed. */
const tried = new Map<string, number | null>();
/** Those that `allow` is about to start. */
const turning = new Set<string>();
/** Those with a yes that have not been started here. */
const due = () => plugins.list.filter((p) => allowed(p) && (p.bundled || !plugins.safe) && tried.get(p.id) !== p.since && !turning.has(p.id)).sort((a, b) => (a.since ?? 0) - (b.since ?? 0));

let pressed = -Infinity;
/** Where a word is put together of several keys, as in Japanese. It is no word yet. */
let composing: EventTarget | null = null;
/** Not in the middle of a word, since a plugin may put another window in the place of this one. */
export async function rested() {
  for (;;) {
    const at = document.activeElement;
    const wait = at === composing ? 100 : pressed + 700 - performance.now();
    if (wait <= 0 || !at?.closest("input, textarea, [contenteditable]")) return;
    await new Promise((ok) => setTimeout(ok, wait));
  }
}

/** How many are on their way: one that hangs the window does so when it begins. */
let waiting = 0;
let fine: ReturnType<typeof setTimeout> | undefined;
/** The next start is without plugins if this one hangs. It has not when three seconds have gone since the last plugin began or failed. */
export function trial() {
  clearTimeout(fine);
  if (!waiting) fine = setTimeout(() => core.started().catch(trouble), 3000);
}

/** Fetches all at once, then starts them one at a time in the order they were turned on, so the order decides who wins. Those that are
 *  not here within `patience` start when they come: none holds up another, or the window. */
async function start(some: PluginInfo[], patience?: number) {
  for (const p of some) tried.set(p.id, p.since);
  const got: PromiseSettledResult<Awaited<ReturnType<typeof load>>>[] = [];
  let late = false;
  const begin = (p: PluginInfo, result: (typeof got)[number]) => {
    const now = plugins.list.find((x) => x.id === p.id);
    const link = result.status === "fulfilled" ? result.value.link : undefined;
    if (!now || !allowed(now) || now.url !== p.url) return link?.remove(); // turned off, or newer files came instead
    loading.delete(p.id);
    try {
      if (result.status === "rejected") {
        if (stops.has(p.id)) old.add(p.id);
        throw result.reason;
      }
      run(p, result.value.code, link);
    } catch (e) {
      failing.add(p.id);
      failed(p.id, e);
    }
    tell();
  };
  /** All in one go. The window may be another one afterwards, and the hand stays where it was. */
  const together = (run: () => void) => {
    const back = held();
    run();
    flushSync();
    back();
  };
  const all = some.map(async (p, i) => {
    loading.add(p.id);
    waiting++;
    const [result] = await Promise.allSettled([load(p)]);
    if (late || !patience) await rested();
    if (stops.has(p.id)) await leave(p.id);
    if (late) together(() => begin(p, result!));
    else got[i] = result!;
    waiting--;
    trial();
  });
  tell();
  await Promise.race([Promise.all(all), ...(patience ? [new Promise((ok) => setTimeout(ok, patience))] : [])]);
  late = true;
  together(() => some.forEach((p, i) => got[i] && begin(p, got[i])));
}

/** Letters that each plugin may put among what Minna keeps of the window. All of that is a few settings, so what cannot be kept there
 *  would take Minna's own with it. */
const ROOM = 100_000;
const weigh = (x: unknown) => JSON.stringify(x)?.length ?? 0;

/** Whether what it does is told in "What changed", by its name: it may do it by itself, or for another program. A plugin can never have it
 *  the other way, and what it does then is not the person's own. */
const byItself = (id: string) => registry.has("hook", id) || registry.has("outside", id) || untrack(() => plugins.list.some((p) => p.id === id && p.powers.includes("listen")));

/** What only reads. */
const READS = new Set<unknown>(["url", "get", "list", "text", "properties", "of", "partOf", "links", "search", "read", "others", "readOther"]);
/** Outside Minna nothing is read either. */
const POWERS = new Set<unknown>(["internet", "programs", "disk", "desktop", "web", "webwords", "secrets", "listen"]);
/** The one place that decides what a plugin can still do when it has stopped: read. All other functions fail, also those that are added later. */
function guarded<T extends object>(what: T, id: string, signal: AbortSignal, deep = true, reads = READS): T {
  return new Proxy(what, {
    get(from, key) {
      const value: unknown = Reflect.get(from, key);
      if (deep && value && typeof value === "object" && value !== app && value !== signal) return guarded(value, id, signal, false, POWERS.has(key) ? new Set() : READS);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (!signal.aborted || reads.has(key)) {
          const answer: unknown = as({ id, listed: byItself(id), signal }, () => value.apply(from, args));
          // Given on with its error, so that the page still hears of one that the plugin does not catch.
          return answer instanceof Promise ? answer.catch((e) => {
            if (e && typeof e === "object") owners.set(e, id);
            throw e;
          }) : answer;
        }
        const failed = Promise.reject(signal.reason);
        failed.catch(() => {}); // nobody needs to wait for it
        return failed;
      };
    },
  });
}

const KINDS: Kind[] = ["form", "command", "look", "piece", "layout", "extra", "mark", "drawing", "inline", "suggest", "file", "hook", "tool", "outside", "settings"];
const PLACES: Partial<Record<Kind, string[]>> = { command: ["bar", "page", "sheet", "note", "words", "line", "part", "list", "link", "tag"], extra: ["note", "bar"] };
/** As App.svelte puts together what is pressed. */
const KEY = /^(?!.*\b(esc|space|up|down|left|right|del|return)$)(ctrl (alt )?(shift )?|(alt )?(shift (?=..))?)( |\+|[^ +]+)$/;
/** What an entry says about itself, and what it does. */
const SAYS = ["id", "title", "more", "key", "at", "least", "sizes", "vars", "dark", "values", "every"];
const DOES = ["mount", "run", "fits", "panel", "waits", "find", "offer", "before", "after", "tick", "terminal", "link"];
/** An entry as it is kept: what it says is read here, once, as plain data, and never from the plugin again. So nothing that the plugin
 *  does with it later can stop Minna where it is drawn. */
function plain(entry: any) {
  if (!entry || typeof entry !== "object") throw new Error("there is nothing to add");
  const one = { ...entry };
  for (const x of SAYS) {
    const data = JSON.stringify(entry[x]);
    if (data) one[x] = JSON.parse(data);
    else delete one[x];
  }
  for (const x of ["title", "more"]) if (typeof one[x] === "string") one[x] = one[x].slice(0, 100);
  for (const x of DOES) {
    const run = entry[x];
    // The search offers no command that waits for an argument, so its number is kept.
    if (typeof run === "function") one[x] = Object.defineProperty((...args: unknown[]) => run.apply(entry, args), "length", { value: run.length });
  }
  return one;
}
/** Said to whoever made it, instead of where it would be drawn. */
function odd(kind: Kind, entry: any): string | undefined {
  if (typeof entry.id !== "string" || !entry.id) return '"id" must be a text';
  const wrong = ["title", "more", "key"].find((x) => entry[x] !== undefined && typeof entry[x] !== "string");
  if (wrong) return `"${entry.id}": "${wrong}" must be a text`;
  const numbers = (all: unknown, from: number) => Array.isArray(all) && all.length === from + 2 && all.slice(from).every(Number.isFinite);
  if (kind === "outside" && !entry.terminal && !entry.link) return `"${entry.id}": there must be a "terminal" or a "link"`;
  if (kind === "form" && entry.least && !numbers(entry.least, 0)) return `"${entry.id}": "least" must be like [260, 200]`;
  if (kind === "form" && entry.sizes && !(Array.isArray(entry.sizes) && entry.sizes.every((s: unknown) => numbers(s, 1) && typeof (s as unknown[])[0] === "string"))) return `"${entry.id}": "sizes" must be like [["Small", 0, 0], ["Large", 480, 458]]`;
  if (kind === "look" && [entry.vars, entry.dark].some((all) => all && Object.values(all).some((v) => typeof v !== "string"))) return `"${entry.id}": every variable must be a text`;
}
function checkKey(id: string, { id: command, key }: Entries["command"]) {
  for (const own of key?.split(" or ") ?? []) {
    const one = own.toLowerCase();
    const first = registry.list("command").find((c) => c.key?.toLowerCase().split(" or ").includes(one));
    if (first && first.id !== command) note(id, `The key "${own}" belonged to the command "${first.id}" already`);
    else if (!KEY.test(one)) note(id, `The key "${own}" is never pressed. Write it like "Ctrl Shift t", "Alt ArrowLeft", "Escape" or "/"`);
  }
}

/** Ends when a tool, or what other programs use, is taken away. */
const cuts = new WeakMap<object, AbortSignal>();
/** What `run` promises, or an error if the plugin stops before. */
export const lasting = <T>(entry: object, run: () => T) =>
  new Promise<Awaited<T>>((ok, no) => {
    const signal = cuts.get(entry);
    signal?.addEventListener("abort", () => no(signal.reason), { once: true });
    Promise.resolve(run()).then(ok, no);
  });

function run({ id, name, url, shows, powers: can }: PluginInfo, code: Plugin, link?: HTMLLinkElement) {
  stop(id);
  // What the last version said, also when it stopped.
  wrong.delete(id);
  away.delete(id);
  old.delete(id);
  failing.delete(id);
  since.set(id, now());
  plugins.uses = { ...plugins.uses, [id]: [] };
  const abort = new AbortController();
  const ends = new Set<() => void>();
  const own = (end: () => void) => {
    const once = () => {
      if (ends.delete(once)) end();
    };
    ends.add(once);
    return once;
  };
  const adds = new Map<string, Times>();
  /** Names that do not exist do nothing, without a word. So it is written down. */
  const nothing = (message: string) => note(id, shown({ name: "Did nothing", message, stack: new Error().stack }, id));
  const needs = (kind: Kind, name: string, how: string) => registry.get(kind, name) || away.get(id)?.has(`${kind} "${name}"`) || nothing(`${how}: there is no ${kind} "${name}"`);
  const lent = new WeakMap<object, Entries["tool"]>();
  /** Another plugin's tool, as this one has it: nothing that happens in one of them is left hanging in the other. */
  function lend(tool: Entries["tool"]) {
    const by = registry.ownerOf(tool);
    if (by && by !== id) queueMicrotask(() => plugins.uses[id]?.includes(by) || (plugins.uses = { ...plugins.uses, [id]: [...(plugins.uses[id] ?? []), by] }));
    if (lent.has(tool)) return lent.get(tool)!;
    const signal = AbortSignal.any([cuts.get(tool)!, abort.signal]);
    const one = Object.fromEntries(Object.entries(tool).map(([key, value]) => [key, typeof value !== "function" ? value : (...args: unknown[]) => {
      let end = () => {};
      const answer = new Promise((ok, no) => {
        signal.throwIfAborted();
        signal.addEventListener("abort", (end = () => no(signal.reason)));
        Promise.resolve(value.apply(tool, args)).then(ok, no); // not ok(...), which nothing could end if this never comes
      });
      const over = () => signal.removeEventListener("abort", end);
      answer.then(over, over);
      return answer;
    }])) as Entries["tool"];
    lent.set(tool, one);
    return one;
  }
  const field = (key: string) => {
    const f = registry.get("settings", id)?.fields.find((f) => f.id === key);
    if (!f) nothing(`settings: there is no "${key}" in the fields it has added`);
    return f;
  };
  let held = 0;
  /** Refused here, by name, and not when it is to be kept. */
  const room = (size: number) => {
    if (size > ROOM) throw new Error(`the plugin ${id} wants Minna to remember too much. ${ROOM / 1000} kB is the most: put it in .minna/data/${id} or in minna.log`);
    return size;
  };
  const fits = (now: unknown, was: unknown) => (held = room(held + weigh(now) - weigh(was)));
  const outside = powers(id, abort.signal);
  let bye: (() => void) | void;
  const mine = new Set<() => unknown>();
  leaves.set(id, mine);
  const minna = guarded<Minna>({
    api: 1,
    id,
    signal: abort.signal,
    url: (file) => url + file,
    add(kind, entry) {
      if (!KINDS.includes(kind)) nothing(`add("${kind}"): there is no such kind, only ${KINDS.join(", ")}`);
      let not;
      try {
        not = odd(kind, (entry = plain(entry)));
      } catch (e) {
        not = `${(e as Error)?.message ?? e}`;
      }
      if (not) {
        nothing(`add("${kind}"): ${not}`);
        return () => {};
      }
      const { at } = entry as { at?: string | string[] };
      for (const place of [at ?? (kind === "extra" ? "nowhere" : [])].flat())
        if (PLACES[kind] && !PLACES[kind].includes(place)) nothing(`add("${kind}"): "${entry.id}" is at "${place}", but there is only ${PLACES[kind].join(", ")}`);
      if (kind === "file" && (!/^\.[a-z\d_-]{1,20}$/.test(entry.id) || entry.id === ".md" || isPicture(entry.id))) {
        nothing(`add("file"): "${entry.id}" is not an ending like ".canvas", or is Minna's own`);
        return () => {};
      }
      if (kind === "file" && !shows.includes(entry.id)) {
        nothing(`add("file"): "${entry.id}" is not in "files" in plugin.json, so the person has not been told of it`);
        return () => {};
      }
      const what = `${kind} "${entry.id}"`;
      const times = adds.get(what) ?? { n: 0, at: 0 };
      adds.set(what, times);
      if (often(times, 100, 5000)) {
        // Not an error each time: all that the plugin does goes on, but nothing hears of it.
        if (times.n === 101) failed(id, new Error(`the ${what} is added again and again without end, so it was left out`));
        return () => {};
      }
      if (kind === "settings") {
        const { more, fields } = entry as Entries["settings"];
        const good: Entries["settings"]["fields"] = [];
        if (!Array.isArray(fields)) nothing('add("settings"): "fields" must be a list, such as [{ id: "place", type: "text", value: "" }]');
        else for (const field of fields)
          try {
            const f = settings.plain(field);
            if (good.some((x) => x.id === f.id)) throw new Error(`"${f.id}" is there twice`);
            if (f.type === "secret") {
              if (!can.includes("secrets")) throw new Error(`"${f.id}" is a secret, but "secrets" is not among "powers" in plugin.json`);
              settings.look(id, f.id).catch((e) => note(id, e.message));
            }
            good.push(f);
          } catch (e) {
            nothing(`add("settings"): ${(e as Error)?.message ?? e}`);
          }
        entry = { id, more, fields: good } as unknown as typeof entry;
        own(registry.watch(() => settings.faults(id, good), (all) => all.forEach((what) => note(id, what))));
      }
      const cut = new AbortController();
      if (kind === "tool" || kind === "outside") cuts.set(entry, cut.signal);
      const out = registry.add(kind, entry, id);
      const end = own(() => {
        out();
        cut.abort(new Error(`the plugin ${name} is not on any more, or has taken "${entry.id}" away`));
      });
      if (away.get(id)?.delete(`${kind} "${entry.id}"`)) tell();
      if (kind === "command") checkKey(id, entry as Entries["command"]);
      return end;
    },
    get(kind, one) {
      const entry = registry.get(kind, one);
      return entry && kind === "tool" ? (lend(entry as Entries["tool"]) as typeof entry) : entry;
    },
    list(kind) {
      const all = registry.list(kind);
      return kind === "tool" ? (all.map((x) => lend(x as Entries["tool"])) as typeof all) : all;
    },
    settings: {
      get(key) {
        const f = field(key);
        return f && settings.read(id, f);
      },
      async set(key, value) {
        const f = field(key);
        if (f) await settings.write(id, f, value);
      },
    },
    show(kind, view, el, props = {}) {
      needs(kind, view, "show");
      // Made here and not at the top, since Slot imports this file too.
      const shown = registry.view<object>("slot", "", Slot).mount(el, { kind, id: view, props, by: id })!;
      return { update: (next) => shown.update!({ kind, id: view, props: next, by: id }), stop: own(() => shown.stop!()) };
    },
    run(command, arg) {
      needs("command", command, "run");
      if (/^(open|edit)$/.test(command) && arg !== undefined && !notes.get(String(arg)) && !(command === "open" && (notes.at(String(arg))[0] || files.get(String(arg))))) nothing(`run("${command}"): there is no note "${arg}". Give it the id of one`);
      registry.run(command, arg);
    },
    watch(read, then) {
      const times = { n: 0, at: 0 };
      const end = own(registry.watch(read, (value) => {
        if (!often(times, 300, 1000)) return then(value);
        end();
        failed(id, new Error("watch goes round for ever, since what it does changes what it reads. It was ended"));
      }, registry.same));
      return end;
    },
    leaving(run) {
      mine.add(run);
      return own(() => void mine.delete(run));
    },
    get state() {
      untrack(() => compare(id));
      return app;
    },
    get writing() { return (!hand.hooks?.some((h) => h.id === id) && hand.now?.(id)) || null; },
    together: (what, run) => together(`${what}`, () => grouped(id, run)),
    change: (what, edit) => change(`${what || ""}`, (draft) => (edit(draft), fits(draft, app.arrangement), undefined)),
    undo,
    redo,
    go(page, data) {
      if (page?.startsWith("form:")) needs("form", page.slice(5), "go");
      // A shell of a plugin's may have names of its own.
      else if (page && page !== "today" && !page.includes(":") && !app.arrangement.pages.some((p) => p.id === page) && registry.ownerOf(registry.get("piece", "shell")) === "minna") nothing( `go: there is no page "${page}". That of a form is "form:${page}"`);
      room(weigh(data));
      go(page, data);
    },
    choose,
    remember(key, value) {
      fits(value, app.remembered[key]);
      remember(key, value);
    },
    drop: (el, over) => own(into(el, over, (e) => failed(id, e))),
    say: (text, ...actions) => say(`${text}`, ...actions.map(({ title, run }) => ({ title: `${title}`, run }))),
    notes,
    files,
    questions: {
      get ready() { return questions.ready; },
      get all() { return questions.all; },
      get known() { return questions.known; },
      know: (known) => questions.know(known, id),
    },
    changes,
    log: {
      append: async (data) => (await core.logAppend(id, [data]))[0]!,
      async read() {
        const all: LogEntry[] = [];
        for (;;) {
          const some = await core.logRead(id, all.at(-1)?.id);
          all.push(...some);
          if (some.length < 20_000) return all;
        }
      },
    },
    core,
    ...outside,
    secrets: { ...outside.secrets, set: (key, text) => settings.hide(id, key, text) },
  }, id, abort.signal);
  // Newest first. The page changes over to what was under its entries before the plugin's own clean-up runs.
  const clear = () => [...ends].reverse().forEach((end) => end());

  stops.set(id, () => {
    stops.delete(id);
    plugins.running = plugins.running.filter((x) => x !== id);
    try {
      clear();
      flushSync();
      registry.settle();
      bye?.();
    } catch (e) {
      note(id, shown(e, id));
      console.error(e);
      say("A plugin did not stop cleanly.", { title: "Reload", run: () => location.reload() });
    }
    abort.abort(new DOMException(`the plugin ${name} is not on any more, but something in it goes on: end that in what start gives back`, "AbortError"));
    over.add(abort.signal.reason);
    hand.hooks = hand.hooks?.filter((h) => h.id !== id);
    clear(); // and what its clean-up added
    questions.know(null, id);
    link?.remove();
  });
  plugins.running = [...plugins.running, id];
  try {
    bye = code.start(minna);
  } catch (e) {
    stop(id);
    throw e;
  }
}
export const stop = (id: string) => stops.get(id)?.();

/** Asks the core again, for example when a plugin's files have changed. */
let asks = 0;
let newest = 0;
export async function refresh() {
  const mine = ++asks;
  const list = await core.plugins();
  if (mine < newest) return; // what was asked for later is here already
  newest = mine;
  for (const p of list) {
    if (p.state === "changed" && failing.delete(p.id)) wrong.delete(p.id);
  }
  plugins.list = list;
}

/** A person has said yes to it, also when its files have changed since. */
export const allowed = (p: PluginInfo) => p.state === "on" || (p.state === "changed" && !!p.url);
/** What all in the page share stays as it is: one old library with a "map" of its own, and nothing that anybody writes is saved any more.
 *  Whoever tries is not heard. A list or a class of one's own can have its own "push", as everywhere: were these only read-only, that would
 *  fail too. What is not there yet can be added, but no `toJSON`, which changes what is saved. */
function firm() {
  const { defineProperty } = Object;
  for (const it of [Array.prototype, String.prototype, JSON, Object]) {
    const keep = (key: string, value: unknown) =>
      defineProperty(it, key, {
        configurable: false,
        get: () => value,
        set(own) {
          if (this !== it) defineProperty(this, key, { value: own, writable: true, enumerable: true, configurable: true });
        },
      });
    for (const [key, { value }] of Object.entries(Object.getOwnPropertyDescriptors(it))) if (typeof value === "function" && !/^(constructor|toString)$/.test(key)) keep(key, value);
    if ("concat" in it) keep("toJSON", undefined);
  }
}
export async function open(safe: boolean) {
  if (!import.meta.env.DEV) firm(); // while one develops Svelte has some of its own
  plugins.safe = safe;
  await refresh();
  if (!safe) begin();
  opened = true;
  await start(due(), 1000);
}
let opened = false;
/** Something about them is new. One that the person said yes to while the page was being loaded again begins now. */
export async function news() {
  await refresh();
  if (opened) await start(due());
}
/** Turns on exactly this offer. The core asks the person, outside the page, whoever called this. */
export async function allow(id: string, offer: string) {
  const { [id]: _, ...others } = plugins.errors;
  plugins.errors = others;
  begin();
  waiting++; // from here it can hang the next start
  clearTimeout(fine);
  turning.add(id);
  try {
    const p = await core.pluginAllow(id, offer);
    wrong.delete(id);
    await refresh();
    await start([p]);
  } finally {
    turning.delete(id);
    waiting--;
    trial();
  }
}
export async function deny(id: string) {
  wrong.delete(id);
  await leave(id);
  stop(id);
  await core.pluginDeny(id);
  await refresh();
}
