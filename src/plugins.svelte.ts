import { flushSync, untrack } from "svelte";
import { core, type CoreError, type PluginInfo } from "./core.ts";
import { changes, notes, questions } from "./notes.svelte.ts";
import { powers } from "./powers.ts";
import * as registry from "./registry.svelte.ts";
import Slot from "./Slot.svelte";
import { app, atEnd, change, choose, go, redo, remember, say, trouble, undo } from "./state.svelte.ts";
import type { Entries, Kind, LogEntry, Minna, Plugin } from "./types.ts";
import { hand } from "./write/hand.ts";

// Those that ship with the app are part of its code.
const bundled = import.meta.glob<Plugin>("./plugins/*/main.ts", { eager: true });

class Plugins {
  /** All there are, as the core knows them. */
  list = $state.raw<PluginInfo[]>([]);
  /** What went wrong, by the plugin's id. */
  errors = $state.raw<Record<string, string>>({});
  /** The ids of those that run. */
  running = $state.raw<string[]>([]);
  /** Those from the folder were left out this time. */
  safe = $state.raw(false);
}
export const plugins = new Plugins();
const stops = new Map<string, () => void>();

// ------------------------------------------------------------------ what whoever makes a plugin can read, in `.minna/errors.txt`

/** By the plugin's id, since it was last turned on. Each thing once, and at most ten, so nothing that repeats can fill the file. */
const wrong = new Map<string, Map<string, string>>();
/** Views that threw and were taken out: 'form "tides"'. */
const away = new Map<string, Set<string>>();
/** Still run in the version before, since the new one could not be read. */
const old = new Set<string>();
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
  if (!plugins.running.includes(p.id)) return plugins.safe && !wrong.has(p.id) ? "is off this time, since Minna was started without plugins" : "did not start";
  const lost = away.get(p.id);
  return [
    p.making ? `runs since ${since.get(p.id)}. It begins again by itself when its files are saved` : "runs",
    lost?.size && `without the ${[...lost].join(" and the ")}, taken away because of an error until the person turns the plugin on again`,
    p.state !== "changed" ? old.has(p.id) && "as it was before: the new files did not start" : `as it was before the files were last changed. ${error ? `The new ones cannot be used: ${error}` : p.making && p.powers.some((x) => !p.had.includes(x)) ? 'They ask for a power that the person has not said yes to. They can press "Use the new one"' : 'The person has not pressed "Use the new one"'}`,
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
  registry.watch(() => [plugins.list, plugins.running], () => tell());
  atEnd(report);
}

/** Whose promise it was, for errors from the core, which have no stack. */
const owners = new WeakMap<object, string>();
/** Otherwise a plugin's own address is in the error, or in what the browser says about it. */
export const whose = (e: unknown, file = "") => owners.get(e as object) ?? /\/plugins\/([a-z0-9-]+)\//.exec(`${(e as Error)?.stack} ${file}`)?.[1];

/** What nobody caught. */
export function uncaught(e: unknown, file?: string) {
  const id = whose(e, file);
  if (id) failed(id, e);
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
  const inside = bundled[`./plugins/${p.id}/main.ts`];
  if (inside) return { code: inside };
  const [code, link] = await Promise.all([import(/* @vite-ignore */ `${p.url}main.js`) as Promise<Plugin>, p.css ? css(`${p.url}main.css`) : undefined]);
  return { code, link };
}

/** Fetches all at once, then starts them one at a time in the order they were turned on, so the order decides who wins. */
async function start(some: PluginInfo[]) {
  const got = await Promise.allSettled(some.map(load));
  got.forEach((result, i) => {
    const p = some[i]!;
    if (result.status === "rejected") {
      if (stops.has(p.id)) old.add(p.id);
      return failed(p.id, result.reason);
    }
    try {
      run(p, result.value.code, result.value.link);
    } catch (e) {
      failed(p.id, e);
    }
  });
  flushSync();
}

/** What only reads. */
const READS = new Set<unknown>(["url", "get", "list", "text", "of", "partOf", "links", "search", "read"]);
/** The one place that decides what a plugin can still do when it has stopped: read. All other functions fail, also those that are added later. */
function guarded<T extends object>(what: T, id: string, signal: AbortSignal, deep = true): T {
  return new Proxy(what, {
    get(from, key) {
      const value: unknown = Reflect.get(from, key);
      if (deep && value && typeof value === "object" && value !== app && value !== signal) return guarded(value, id, signal, false);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (!signal.aborted || READS.has(key)) {
          const answer: unknown = value.apply(from, args);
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

const KINDS: Kind[] = ["form", "command", "look", "piece", "layout", "extra", "mark", "drawing", "suggest"];
const PLACES: Partial<Record<Kind, string[]>> = { command: ["bar", "page", "sheet", "note", "words", "line"], extra: ["note", "bar"] };
/** As App.svelte puts together what is pressed. */
const KEY = /^(?!.*\b(esc|space|up|down|left|right|del|return)$)(ctrl (alt )?(shift )?|(alt )?(shift (?=..))?)( |\+|[^ +]+)$/;
function checkKey(id: string, { id: command, key }: Entries["command"]) {
  for (const own of key?.split(" or ") ?? []) {
    const one = own.toLowerCase();
    const first = registry.list("command").find((c) => c.key?.toLowerCase().split(" or ").includes(one));
    if (first && first.id !== command) note(id, `The key "${own}" belonged to the command "${first.id}" already`);
    else if (!KEY.test(one)) note(id, `The key "${own}" is never pressed. Write it like "Ctrl Shift t", "Alt ArrowLeft", "Escape" or "/"`);
  }
}

function run({ id, url }: PluginInfo, code: Plugin, link?: HTMLLinkElement) {
  stop(id);
  // What the last version said, also when it stopped.
  wrong.delete(id);
  away.delete(id);
  old.delete(id);
  since.set(id, now());
  const abort = new AbortController();
  const ends = new Set<() => void>();
  const own = (end: () => void) => {
    const once = () => {
      if (ends.delete(once)) end();
    };
    ends.add(once);
    return once;
  };
  /** Names that do not exist do nothing, without a word. So it is written down. */
  const nothing = (message: string) => note(id, shown({ name: "Did nothing", message, stack: new Error().stack }, id));
  const needs = (kind: Kind, name: string, how: string) => registry.get(kind, name) || away.get(id)?.has(`${kind} "${name}"`) || nothing(`${how}: there is no ${kind} "${name}"`);
  let bye: (() => void) | void;
  const minna = guarded<Minna>({
    api: 1,
    id,
    signal: abort.signal,
    url: (file) => url + file,
    add(kind, entry) {
      if (!KINDS.includes(kind)) nothing(`add("${kind}"): there is no such kind, only ${KINDS.join(", ")}`);
      const { at } = entry as { at?: string | string[] };
      for (const place of [at ?? (kind === "extra" ? "nowhere" : [])].flat())
        if (PLACES[kind] && !PLACES[kind].includes(place)) nothing(`add("${kind}"): "${entry.id}" is at "${place}", but there is only ${PLACES[kind].join(", ")}`);
      const end = own(registry.add(kind, entry, id));
      if (away.get(id)?.delete(`${kind} "${entry.id}"`)) tell();
      if (kind === "command") checkKey(id, entry as Entries["command"]);
      return end;
    },
    get: registry.get,
    list: registry.list,
    show(kind, view, el, props = {}) {
      needs(kind, view, "show");
      // Made here and not at the top, since Slot imports this file too.
      const shown = registry.view<object>("slot", "", Slot).mount(el, { kind, id: view, props, by: id })!;
      return { update: (next) => shown.update!({ kind, id: view, props: next, by: id }), stop: own(() => shown.stop!()) };
    },
    run(command, arg) {
      needs("command", command, "run");
      if (/^(open|edit)$/.test(command) && arg !== undefined && !notes.get(String(arg))) nothing(`run("${command}"): there is no note "${arg}". Give it the id of one`);
      registry.run(command, arg);
    },
    watch: (read, then) => own(registry.watch(read, then)),
    get state() {
      untrack(() => compare(id));
      return app;
    },
    get writing() { return hand.now?.() ?? null; },
    change,
    undo,
    redo,
    go(page, data) {
      if (page?.startsWith("form:")) needs("form", page.slice(5), "go");
      // A shell of a plugin's may have names of its own.
      else if (page && page !== "today" && !page.includes(":") && !app.arrangement.pages.some((p) => p.id === page) && registry.ownerOf(registry.get("piece", "shell")) === "minna") nothing( `go: there is no page "${page}". That of a form is "form:${page}"`);
      go(page, data);
    },
    choose,
    remember,
    say,
    notes,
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
    ...powers(id, abort.signal),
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
    abort.abort();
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
export const refresh = async () => void (plugins.list = await core.plugins());

/** A person has said yes to it, also when its files have changed since. */
export const allowed = (p: PluginInfo) => p.state === "on" || (p.state === "changed" && !!p.url);
export async function open(safe: boolean) {
  plugins.safe = safe;
  await refresh();
  if (!safe) begin();
  const some = plugins.list.filter((p) => allowed(p) && (p.bundled || !safe));
  await start(some.sort((a, b) => (a.since ?? 0) - (b.since ?? 0)));
}
/** One that hangs the window is off at the next start, as after a start that failed. Not when the window is closed as usual meanwhile. */
let fine: ReturnType<typeof setTimeout> | undefined;
async function isFine() {
  clearTimeout(fine);
  if (fine) await core.started();
  fine = undefined;
}
atEnd(isFine);
/** A person has said yes to exactly this offer. */
export async function allow(id: string, offer: string) {
  const { [id]: _, ...others } = plugins.errors;
  plugins.errors = others;
  wrong.delete(id);
  begin();
  const p = await core.pluginAllow(id, offer);
  await refresh();
  await start([p]);
  clearTimeout(fine);
  if (!p.bundled) fine = setTimeout(() => void isFine().catch(trouble), 3000);
}
export async function deny(id: string) {
  wrong.delete(id);
  stop(id);
  await core.pluginDeny(id);
  await refresh();
}
