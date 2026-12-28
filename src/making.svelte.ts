import { core, type CoreError } from "./core.ts";
import { allow, asked, failed, now, plugins, refresh, said, tell, whose } from "./plugins.svelte.ts";
import { watch } from "./registry.svelte.ts";
import { app, say, trouble } from "./state.svelte.ts";

/**
 * Plugins that somebody is making. The person has said so once, in a window that no plugin can press, and then what is saved in the
 * plugin's folder runs at once. All goes the usual way, through an offer and the stored copy, so what asks for more than the copy
 * may do still waits for the person. What it says and a picture of the window can be read by whoever makes it, in `.minna`.
 */
const list = $derived(plugins.list.filter((p) => p.making));
export const making = {
  get list() {
    return list;
  },
  /** Asks the person first, if `on`. */
  async set(id: string, on: boolean) {
    try {
      await core.pluginMake(id, on);
    } catch (e) {
      const { code, message } = e as Partial<CoreError>;
      if (code === "power") say(message!);
      else trouble(e);
    }
    await refresh().catch(trouble);
  },
};

/** How much has been written in the console in this second. */
let second = 0;
let count = 0;
const tried = new Map<string, string>();
/** The picture that was asked for last. What was asked for before the plugin was being made, or before this window, is no wish now. */
const taken = new Map<string, number | null>();
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

let pressed = -Infinity;
/** Not in the middle of a word, since a plugin may put another window in the place of this one. */
async function rested() {
  for (let wait; (wait = pressed + 700 - performance.now()) > 0 && document.activeElement?.closest("input, textarea, [contenteditable]"); ) await sleep(wait);
}
/** Runs what is new, and takes the picture that was asked for. Each by itself, so that one that hangs holds up no other. */
async function follow(id: string) {
  const mine = () => list.find((p) => p.id === id);
  const fresh = (p = mine()) => p?.state === "changed" && p.offer && p.offer !== tried.get(id) && p.powers.every((x) => p.had.includes(x)) && p.offer;
  if (fresh()) await rested();
  const offer = fresh();
  if (offer) {
    tried.set(id, offer);
    said.delete(id);
    count = 0; // what the one before wrote takes no room from it
    const at = document.activeElement;
    const field = at instanceof HTMLInputElement ? at : undefined;
    const caret = field?.selectionStart;
    await allow(id, offer).catch(async (e) => {
      if (e?.code !== "changed") return failed(id, e);
      // Saved again meanwhile, perhaps to what it was, and then nobody tells of it.
      tried.delete(id);
      await sleep(300);
      await refresh();
    });
    // The field may be another one in the new window. The text of a note finds the hand by itself.
    if (field && !field.isConnected && document.activeElement === document.body) {
      const same = document.querySelector<HTMLInputElement>(`input[aria-label="${CSS.escape(field.ariaLabel ?? "")}"]`);
      same?.focus({ preventScroll: true });
      if (same && caret != null) same.setSelectionRange(caret, caret);
    }
  }
  const p = mine();
  if (!p?.shot || p.shot === taken.get(id)) return;
  taken.set(id, p.shot);
  await sleep(600); // what glides has come to rest
  const where = `${innerWidth} by ${innerHeight}, on the page "${app.page}"${app.dialog ? ` with "${app.dialog}" over it` : ""}`;
  asked.set(id, await core.pluginShot(id).then(() => `${now()} The picture you asked for is in .minna/shot.png: ${where}`, (e) => `${now()} There is ${e?.message ?? e}`));
  tell();
}

const KINDS = ["log", "info", "debug", "warn", "error"] as const;
let usual: Pick<Console, (typeof KINDS)[number]> | undefined;
/** In short, whatever it is: never all of something large. */
function brief(x: unknown, deep = 3): string {
  if (typeof x === "string") return deep === 3 ? x.slice(0, 500) : JSON.stringify(x.slice(0, 100));
  if (typeof x === "function") return "[function]";
  if (typeof x !== "object" || !x || x instanceof Error || x instanceof Date) return String(x);
  if (x instanceof Element) return `<${x.localName}>`;
  if (!deep) return "...";
  const some = <T>(all: Iterable<T>, write: (one: T) => string) => {
    const out: string[] = [];
    for (const one of all) {
      if (out.push(out.length === 20 ? "..." : write(one)) > 20) break;
    }
    return out.join(", ");
  };
  const inside = (read: () => unknown) => {
    try {
      return brief(read(), deep - 1);
    } catch {
      return "[throws]";
    }
  };
  if (Array.isArray(x)) return `[${some(x, (v) => inside(() => v))}]`;
  if (x instanceof Set) return `Set [${some(x, (v) => inside(() => v))}]`;
  if (x instanceof Map) return `Map {${some(x, ([k, v]) => `${inside(() => k)}: ${inside(() => v)}`)}}`;
  const kind: object | null = Object.getPrototypeOf(x);
  // Such as `minna.notes`: reading all it has could fetch things, so only what there is.
  if (kind && kind !== Object.prototype) return `{ has ${some([...Object.keys(x), ...Object.getOwnPropertyNames(kind)].filter((k) => k !== "constructor"), String)} }`;
  return `{${some(Object.keys(x), (k) => `${k}: ${inside(() => (x as Record<string, unknown>)[k])}`)}}`;
}
function hear(kind: string, what: unknown[]) {
  const time = Math.floor(performance.now() / 1000);
  if (time !== second) [second, count] = [time, 0];
  if (++count > 100) return; // finding out whose it is takes time, and this one is not to be read by anybody
  const id = whose(new Error());
  if (!id || !list.some((p) => p.id === id)) return;
  const text = count === 100 ? "more than can be written down" : what.slice(0, 20).map((x) => brief(x)).join(" ").replace(/\s+/g, " ").slice(0, 500);
  said.set(id, [...(said.get(id) ?? []), `${now()} ${kind === "log" ? "" : `${kind}: `}${text}`].slice(-40));
  tell(1000);
}
function listen(on: boolean) {
  if (on === !!usual) return;
  if (usual) {
    Object.assign(console, usual);
    return void (usual = undefined);
  }
  const { log, info, debug, warn, error } = console;
  const was = (usual = { log, info, debug, warn, error });
  for (const kind of KINDS)
    console[kind] = (...what: unknown[]) => {
      was[kind](...what);
      try {
        hear(kind, what);
      } catch {} // what a plugin prints may throw when it is read
    };
}

/** `ready`: the plugins have started. */
export function start(ready: Promise<unknown>) {
  addEventListener("keydown", () => (pressed = performance.now()), true);
  watch(() => list, (some) => {
    const on = !plugins.safe && some.length > 0;
    listen(on);
    for (const id of taken.keys()) if (!some.some((p) => p.id === id)) taken.delete(id);
    for (const { id, shot } of some) {
      if (!taken.has(id)) taken.set(id, shot);
      if (on) void ready.catch(() => {}).then(() => follow(id)).catch(trouble);
    }
  });
}
