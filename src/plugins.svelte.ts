import { flushSync } from "svelte";
import { core, type PluginInfo } from "./core.ts";
import { changes, notes, questions } from "./notes.svelte.ts";
import * as registry from "./registry.svelte.ts";
import Slot from "./Slot.svelte";
import { app, change, choose, go, redo, remember, say, trouble, undo } from "./state.svelte.ts";
import type { LogEntry, Minna, Plugin } from "./types.ts";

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

/** Tells about an error, and whose it is if that is known. */
export function failed(id: string | undefined, e: unknown) {
  const name = plugins.list.find((p) => p.id === id)?.name;
  if (!id || !name) return trouble(e);
  console.error(e);
  const message = e instanceof Error ? e.message : String(e);
  plugins.errors = { ...plugins.errors, [id]: message };
  say(`${name} has a problem: ${message}`);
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
    if (result.status === "rejected") return failed(p.id, result.reason);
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
function guarded<T extends object>(what: T, signal: AbortSignal, deep = true): T {
  return new Proxy(what, {
    get(from, key) {
      const value: unknown = Reflect.get(from, key);
      if (deep && value && typeof value === "object" && value !== app && value !== signal) return guarded(value, signal, false);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (!signal.aborted || READS.has(key)) return value.apply(from, args);
        const failed = Promise.reject(signal.reason);
        failed.catch(() => {}); // nobody needs to wait for it
        return failed;
      };
    },
  });
}

function run({ id, url }: PluginInfo, code: Plugin, link?: HTMLLinkElement) {
  stop(id);
  const abort = new AbortController();
  const ends = new Set<() => void>();
  const own = (end: () => void) => {
    const once = () => {
      if (ends.delete(once)) end();
    };
    ends.add(once);
    return once;
  };
  let bye: (() => void) | void;
  const minna = guarded<Minna>({
    api: 1,
    id,
    signal: abort.signal,
    url: (file) => url + file,
    add: (kind, entry) => own(registry.add(kind, entry, id)),
    get: registry.get,
    list: registry.list,
    show(kind, view, el, props = {}) {
      // Made here and not at the top, since Slot imports this file too.
      const shown = registry.view<object>("slot", "", Slot).mount(el, { kind, id: view, props })!;
      return { update: (next) => shown.update!({ kind, id: view, props: next }), stop: own(() => shown.stop!()) };
    },
    run: registry.run,
    watch: (read, then) => own(registry.watch(read, then)),
    state: app,
    change,
    undo,
    redo,
    go,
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
  }, abort.signal);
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
  const some = plugins.list.filter((p) => allowed(p) && (p.bundled || !safe));
  await start(some.sort((a, b) => (a.since ?? 0) - (b.since ?? 0)));
}
/** A person has said yes to exactly this offer. */
export async function allow(id: string, offer: string) {
  const { [id]: _, ...others } = plugins.errors;
  plugins.errors = others;
  const p = await core.pluginAllow(id, offer);
  await refresh();
  await start([p]);
}
export async function deny(id: string) {
  stop(id);
  await core.pluginDeny(id);
  await refresh();
}
