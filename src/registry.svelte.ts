import { mount, unmount, untrack, type Component } from "svelte";
import { app } from "./state.svelte.ts";
import type { Entries, Kind, Place, View } from "./types.ts";

interface Owned { by: string; entry: any }
let stacks = $state.raw<Record<string, Owned[]>>({});

/** Same id again: the newest wins, and the one under it comes back when it goes. */
export function add<K extends Kind>(kind: K, entry: Entries[K], by = "minna") {
  const key = `${kind}:${entry.id}`;
  const owned = { by, entry };
  untrack(() => (stacks = { ...stacks, [key]: [...(stacks[key] ?? []), owned] }));
  return () => untrack(() => (stacks = { ...stacks, [key]: stacks[key]!.filter((x) => x !== owned) }));
}

/** The one in use: a person's choice if there is one, otherwise the newest. */
export function get<K extends Kind>(kind: K, id: string): Entries[K] | undefined {
  const key = `${kind}:${id}`;
  const stack = stacks[key];
  return (stack?.find((x) => x.by === app.arrangement.use[key]) ?? stack?.at(-1))?.entry;
}
export const list = <K extends Kind>(kind: K): Entries[K][] =>
  Object.keys(stacks).flatMap((key) => (key.startsWith(`${kind}:`) ? (get(kind, key.slice(kind.length + 1)) ?? []) : []));

/** The commands that are offered here. */
export const placed = (at: Place) => list("command").filter((c) => [c.at].flat().includes(at));

const NAMES: Record<string, string> = { arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓", escape: "Esc" };
/** "Ctrl Alt ←", as a person reads it. */
export const keys = (key: string) => key.split(" ").map((k) => NAMES[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k)).join(" ");

export const run = (command: string, arg?: unknown) => get("command", command)?.run(arg);

/** Where more than one has added the same thing: { "piece:shell": ["minna", "atlas"] }. */
export const rivals = () => Object.fromEntries(Object.entries(stacks).map(([key, stack]) => [key, [...new Set(stack.map((x) => x.by))]] as const).filter(([, by]) => by.length > 1));

/** Has it added anything of this kind? */
export const has = (kind: Kind, by: string) => Object.entries(stacks).some(([key, stack]) => key.startsWith(`${kind}:`) && stack.some((x) => x.by === by));

/** The ids of what plugins have added, not of what they do in another way. */
export const extra = (kind: Kind) => Object.entries(stacks).flatMap(([key, stack]) => (key.startsWith(`${kind}:`) && stack[0] && stack[0].by !== "minna" ? key.slice(kind.length + 1) : []));

/** What the thing is called by whoever had it first, so that it is called the same whoever has it now. */
export const titleOf = (key: string): string | undefined => stacks[key]?.find((x) => x.entry.title)?.entry.title;

export const ownerOf = (entry: unknown) => Object.values(stacks).flat().find((x) => x.entry === entry)?.by;
/** Has it nothing under it, that would be shown if it were taken out? */
export const last = (entry: unknown) => Object.values(stacks).some((stack) => stack.length === 1 && stack[0]!.entry === entry);
/** Takes out an entry that failed, so the one under it is shown instead. */
export function drop(entry: unknown) {
  stacks = Object.fromEntries(Object.entries(stacks).map(([key, stack]) => [key, stack.filter((x) => x.entry !== entry)]));
}

/** A Svelte component as a view, the same shape a plugin uses. The set of props is fixed when it is mounted. */
export const view = <P extends object>(id: string, title: string, C: Component<any>): View<P> => ({
  id,
  title,
  mount(target, first) {
    const props = {} as P;
    // Each is a signal of its own, so that a new width does not work out again what depends on the sheet.
    for (const k in first) {
      let now = $state.raw(first[k]);
      Object.defineProperty(props, k, { enumerable: true, get: () => now, set: (next) => void (now = next) });
    }
    const component = mount(C, { target, props });
    return { update: (next) => void Object.assign(props, next), stop: () => void unmount(component) };
  },
});

export const watch = <T>(read: () => T, then: (value: T) => void) =>
  $effect.root(() => {
    $effect(() => {
      const value = read();
      untrack(() => then(value));
    });
  });

// Views are stopped just after Svelte is done, not in the middle of it: another framework may start effects of its own while it cleans up.
const ends: (() => void)[] = [];
export function settle() {
  while (ends.length) ends.shift()!();
}
export function later(end: () => void) {
  if (ends.push(end) === 1) queueMicrotask(settle);
}
