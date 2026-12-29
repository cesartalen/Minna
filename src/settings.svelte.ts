import { SvelteMap } from "svelte/reactivity";
import { core, type Json } from "./core.ts";
import { notes } from "./notes.svelte.ts";
import { atLeave, where } from "./state.svelte.ts";
import type { Field } from "./types.ts";
import { and } from "./ui.ts";
import { as, who } from "./who.ts";

/**
 * What a person has chosen for a plugin: `.minna/data/<plugin>/settings.json`, so that an agent can read and change it too.
 * There is only what differs from the standard. Whatever is wrong in it counts as not being there, and stays in the file.
 */
export const fileOf = (plugin: string) => `.minna/data/${plugin}/settings.json`;

const isText = (v: unknown) => typeof v === "string";
/** What each type takes, and that in words. A secret is in Windows' store, and nothing in the file is one. */
const TYPES: Record<Field["type"], [is: (v: any, f: any) => boolean, says: (f: any) => string]> = {
  text: [isText, () => "a text"],
  number: [(v, { min = -Infinity, max = Infinity }) => Number.isFinite(v) && v >= min && v <= max, ({ min, max }) => `a number${min === undefined ? "" : ` from ${min}`}${max === undefined ? "" : ` to ${max}`}`],
  switch: [(v) => typeof v === "boolean", () => "true or false"],
  choice: [(v, f) => optionsOf(f).some(([one]) => one === v), (f) => `one of ${and(optionsOf(f).map((o) => o[0]!))}`],
  list: [(v) => Array.isArray(v) && v.every(isText), () => "a list of texts"],
  note: [isText, () => "a note that exists"],
  folder: [isText, () => "a folder that exists"],
  secret: [(v) => v === "", () => "nothing here, since it is a secret and is written in Settings"],
};
export const optionsOf = (f: Field) => (f.options ?? []).map((o) => [o].flat());
export const fits = (f: Field, value: unknown) => TYPES[f.type][0](value, f);
export const takes = (f: Field) => TYPES[f.type][1](f);
const text = (v: unknown) => v === undefined || isText(v);
/** A field as data of its own, read once. Whatever is wrong with it is thrown here, where its plugin is told, and not where Minna draws it. */
export function plain(field: Field): Field {
  if (!field?.id || !isText(field.id)) throw new Error("a field has no id");
  const { id, title, more, type, options, min, max, step } = field;
  const value = type === "secret" ? "" : field.value;
  const not = (what: string) => {
    throw new Error(`"${id}" ${what}`);
  };
  if (!isText(type) || !Object.hasOwn(TYPES, type)) not(`has the type "${String(type)}", but there is only ${Object.keys(TYPES).join(", ")}`);
  if (!text(title) || !text(more)) not("has a title that is not a text");
  if ([min, max, step].some((n) => n !== undefined && !Number.isFinite(n))) not("has a limit that is not a number");
  const f: Field = { id, title: title?.slice(0, 100), more: more?.slice(0, 1000), type, value: Array.isArray(value) ? [...value] : value, min, max, step };
  if (type === "choice") {
    if (!Array.isArray(options) || !options.length || !options.every((o) => [o].flat().length && [o].flat().every(isText))) not('has options that are not like ["small", "large"] or [["s", "Small"], ["l", "Large"]]');
    f.options = options!.map((o) => (isText(o) ? o : [...o])) as Field["options"];
    if (new Set(optionsOf(f).map(([one]) => one)).size < options!.length) not("has the same option twice");
  }
  if (!fits(f, f.value)) not(`takes ${takes(f)}, but not its own standard value`);
  return f;
}

function parse(text = ""): Record<string, Json> {
  const all = text.trim() ? JSON.parse(text) : {};
  if (!all || typeof all !== "object" || Array.isArray(all)) throw new Error("it is not { ... }");
  return all;
}
function kept(plugin: string) {
  try {
    return parse(notes.text(fileOf(plugin)));
  } catch {
    return {};
  }
}
/** For each secret "" or a mark, another each time. The secret itself is never here. */
const marks = new SvelteMap<string, string>();
let count = 0;
const mark = (plugin: string, id: string, there: boolean) => void marks.set(`${plugin}/${id}`, there ? `kept ${++count}` : "");
export const look = (plugin: string, id: string) => core.secretGet(plugin, id).then((it) => !!marks.get(`${plugin}/${id}`) === (it !== null) && marks.has(`${plugin}/${id}`) || mark(plugin, id, it !== null));
export function hide(plugin: string, id: string, it: string | null) {
  const mine = turn.then(() => core.secretSet(plugin, id, it)).then(() => mark(plugin, id, it !== null));
  turn = mine.catch(() => {}); // so that the window waits for it
  return mine;
}

export function read(plugin: string, f: Field) {
  if (f.type === "secret") return marks.get(`${plugin}/${f.id}`);
  const all = kept(plugin);
  const value = Object.hasOwn(all, f.id) ? all[f.id] : undefined;
  return value !== undefined && fits(f, value) ? value : f.value;
}
/** What is wrong in the file, for whoever wrote it. */
export function faults(plugin: string, fields: Field[]) {
  const text = notes.text(fileOf(plugin));
  const says = (what: string) => `${fileOf(plugin)}: ${what}`;
  try {
    const all = parse(text);
    return fields.filter((f) => Object.hasOwn(all, f.id) && !fits(f, all[f.id])).map((f) => says(`"${f.id}" takes ${takes(f)}, so it has its standard value`));
  } catch (e) {
    // The browser quotes a piece of the file, which may be somebody's private address.
    return [says(`it cannot be read, so all have their standard values: ${(e as Error).message.replace(/, (\.\.\.)?"[^]*/, "")}`)];
  }
}
/** Until what was chosen is here, so that no plugin begins with something else. It does not wait for long. */
export const ready = (plugin: string) =>
  Promise.race([core.read([fileOf(plugin)]).then(([now]) => notes.met(fileOf(plugin), now)), new Promise((ok) => setTimeout(ok, 2000))]).catch(() => {});

let turn: Promise<unknown> = Promise.resolve();
/** The field in Settings that somebody types in. It is kept when they leave it, and also when the window closes. */
export const typing: { at?: Element; keep?(): void } = {};
atLeave(() => (typing.keep?.(), turn));
/** One step to undo. undefined: the standard value again. A function is given what is there just when it is written. */
export function write(plugin: string, f: Field, to: Json | undefined | ((now: any) => Json | undefined)) {
  if (f.type === "secret") return Promise.reject(new Error(`"${f.id}" is a secret: use minna.secrets.set`));
  const [by, at] = [who(), where()];
  const run = async () => {
    const id = fileOf(plugin);
    for (let tries = 3; tries--; ) {
      const [now] = await core.read([id]); // others may have written since
      let all: Record<string, Json> = {};
      try {
        all = parse(now?.text);
      } catch { /* it was no use to anybody, and the core keeps the old text */ }
      const { [f.id]: had, ...others } = all;
      const value = typeof to === "function" ? to(had !== undefined && fits(f, had) ? had : f.value) : to;
      if (value !== undefined && !fits(f, value)) throw new Error(`"${f.id}" takes ${takes(f)}`);
      const saved = await as(by, () => notes.save(id, `${JSON.stringify(value === undefined ? others : { ...all, [f.id]: value }, null, 2)}\n`, now?.head ?? 0, "", at, `${f.title ?? f.id}`));
      if (saved.ok) return;
    }
    throw new Error("The settings are being changed by somebody else. Try again.");
  };
  const mine = turn.then(run);
  turn = mine.catch(() => {});
  return mine;
}
