import { core, type Json } from "./core.ts";
import { notes } from "./notes.svelte.ts";
import { where } from "./state.svelte.ts";
import type { Field } from "./types.ts";
import { and } from "./ui.ts";
import { as, who } from "./who.ts";

/**
 * What a person has chosen for a plugin: `.minna/data/<plugin>/settings.json`, so that an agent can read and change it too.
 * There is only what differs from the standard. Whatever is wrong in it counts as not being there, and stays in the file.
 */
export const fileOf = (plugin: string) => `.minna/data/${plugin}/settings.json`;

const isText = (v: unknown) => typeof v === "string";
/** What each type takes, and that in words. "secret" will come here with the power for it, and is kept somewhere else. */
const TYPES: Record<Field["type"], [is: (v: any, f: any) => boolean, says: (f: any) => string]> = {
  text: [isText, () => "a text"],
  number: [(v, { min = -Infinity, max = Infinity }) => Number.isFinite(v) && v >= min && v <= max, ({ min, max }) => `a number${min === undefined ? "" : ` from ${min}`}${max === undefined ? "" : ` to ${max}`}`],
  switch: [(v) => typeof v === "boolean", () => "true or false"],
  choice: [(v, f) => optionsOf(f).some(([one]) => one === v), (f) => `one of ${and(optionsOf(f).map((o) => o[0]!))}`],
  list: [(v) => Array.isArray(v) && v.every(isText), () => "a list of texts"],
  note: [isText, () => "a note that exists"],
  folder: [isText, () => "a folder that exists"],
};
export const optionsOf = (f: Field) => (f.options ?? []).map((o) => [o].flat());
export const fits = (f: Field, value: unknown) => TYPES[f.type][0](value, f);
export const takes = (f: Field) => TYPES[f.type][1](f);
/** What is wrong with a field, or nothing. */
export const odd = (f: Field) =>
  !f?.id ? "a field has no id" : !Object.hasOwn(TYPES, f.type) ? `"${f.id}" has the type "${f.type}", but there is only ${Object.keys(TYPES).join(", ")}` : !fits(f, f.value) ? `"${f.id}" takes ${takes(f)}, but not its own standard value` : "";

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
export function read(plugin: string, f: Field) {
  const value = kept(plugin)[f.id];
  return value !== undefined && fits(f, value) ? value : f.value;
}
/** What is wrong in the file, for whoever wrote it. */
export function faults(plugin: string, fields: Field[]) {
  const text = notes.text(fileOf(plugin));
  const says = (what: string) => `${fileOf(plugin)}: ${what}`;
  try {
    const all = parse(text);
    return fields.filter((f) => all[f.id] !== undefined && !fits(f, all[f.id])).map((f) => says(`"${f.id}" takes ${takes(f)}, so it has its standard value`));
  } catch (e) {
    return [says(`it cannot be read, so all have their standard values: ${(e as Error).message}`)];
  }
}
/** Until what was chosen is here, so that no plugin begins with something else. It does not wait for long. */
export const ready = (plugin: string) =>
  Promise.race([core.read([fileOf(plugin)]).then(([now]) => notes.met(fileOf(plugin), now)), new Promise((ok) => setTimeout(ok, 2000))]).catch(() => {});

let turn: Promise<unknown> = Promise.resolve();
/** One step to undo. undefined: the standard value again. */
export function write(plugin: string, f: Field, value: Json | undefined) {
  const [by, at] = [who(), where()];
  const run = async () => {
    if (value !== undefined && !fits(f, value)) throw new Error(`"${f.id}" takes ${takes(f)}`);
    const id = fileOf(plugin);
    for (let tries = 3; tries--; ) {
      const [now] = await core.read([id]); // others may have written since
      let all: Record<string, Json> = {};
      try {
        all = parse(now?.text);
      } catch { /* it was no use to anybody, and the core keeps the old text */ }
      const { [f.id]: _, ...others } = all;
      const saved = await as(by, () => notes.save(id, `${JSON.stringify(value === undefined ? others : { ...all, [f.id]: value }, null, 2)}\n`, now?.head ?? 0, "", at, `${f.title ?? f.id}`));
      if (saved.ok) return;
    }
    throw new Error("The settings are being changed by somebody else. Try again.");
  };
  const mine = turn.then(run);
  turn = mine.catch(() => {});
  return mine;
}
