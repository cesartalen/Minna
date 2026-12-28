import { core } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { get, watch } from "../registry.svelte.ts";
import { allPages, app, atEnd, change, go, type Offer, offers as asked, say } from "../state.svelte.ts";
import type { Json, Leaf, Sheet } from "../types.ts";
import { around, type Free, GAP, LEAST, put, spot } from "../wall/wall.ts";
import { find } from "../write/links.ts";
import { hash, lays, read, type Section, type Thing, WALL } from "./offers.ts";
import { undoing } from "./open.svelte.ts";
import { fits, roomy } from "./sheets.ts";
import { leaves } from "./tree.ts";

const FILE = ".minna/pages";
/** They are for writing and reading in, and mean nothing by themselves. */
const EMPTY = ["note", "here"];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What a line stands for, or in words why it stands for nothing. */
function sheetOf({ what, form }: Thing): Omit<Sheet, "id"> | string {
  const link = /^\[\[(.+)\]\]$/.exec(what)?.[1];
  if (link !== undefined) {
    const note = find(link);
    return form ? "only a part can be shown \"as\" something" : note ? { form: "note", note } : `there is no note "${link}"`;
  }
  const [, kind, ref = ""] = /^(part|form):\s*(.+)$/.exec(what) ?? [];
  if (kind === "form") return form || EMPTY.includes(ref) || !get("form", ref)?.title ? `there is no form "${ref}"${form ? ` as "${form}"` : ""}` : { form: ref };
  if (!kind) return "not understood. Write [[The house/Boiler service]], part:house or form:night";
  const part = notes.part(ref) ?? notes.parts.find((p) => same(p.id, ref) || same(p.title, ref));
  if (!part) return `there is no part "${ref}". There are: ${notes.parts.map((p) => p.id).join(", ").slice(0, 300)}`;
  if (!form) return { part: part.id };
  const as = get("form", form);
  return !as?.title || EMPTY.includes(form) ? `there is no form "${form}"` : fits(as, part.id) ? { part: part.id, form } : `"${part.title}" has too little to be shown as "${form}"`;
}

interface Told { name: string; says: string; faults: string[] }
let before: { list: Offer[]; told: Told[] } = { list: [], told: [] };

const all = $derived.by(() => {
  const { list, faults } = read(notes.text(FILE) ?? "");
  const now: typeof before = { list: [], told: [] };
  const lines = (section?: Section) => faults.filter((f) => f.section === section).map((f) => `line ${f.line}: ${f.why}`);
  if (lines().length) now.told.push({ name: "The file", says: "has something that is on no page", faults: lines() });
  for (const s of list) {
    const [by, mark] = [hash(s.name.toLowerCase()), hash(s.text)];
    const answered = app.arrangement.answered?.[by];
    const told: Told = { name: s.name, says: "", faults: lines(s) };
    now.told.push(told);
    // Another page than the one that was answered, so that what is suggested later never takes its place.
    let id = `offer-${by}${answered ? `-${answered}` : ""}`;
    while (allPages(app.arrangement).some((p) => p.id === id)) id += "-";
    const some: Leaf[] = [];
    const places: Record<string, NonNullable<Thing["at"]>> = {};
    for (const thing of s.things) {
      const sheet = sheetOf(thing);
      const leaf = `${id}-${hash(JSON.stringify(sheet))}`;
      const bad = (why: string) => void told.faults.push(`line ${thing.line}: ${why}`);
      if (typeof sheet === "string") bad(sheet);
      else if (some.some((l) => l.id === leaf)) bad("this is on the page already");
      else {
        some.push({ t: "leaf", id: leaf, on: 0, tabs: [{ id: leaf, ...sheet }] });
        if (thing.at && s.lay === WALL) places[leaf] = thing.at;
        else if (thing.at) bad(`"at" is only for a page with lay: ${WALL}, so the place is not used`);
      }
    }
    if (answered === mark) {
      const kept = allPages(app.arrangement).some((p) => p.id.startsWith(`offer-${by}`));
      told.says = kept ? "is kept. It belongs to the person now, and changes in the file no longer reach it" : "is not wanted. Do not suggest it again unless you are asked to";
      continue;
    }
    if (!some.length) {
      told.says = "is not shown to the person, since there is nothing on it";
      continue;
    }
    told.says = "is shown to the person, who has not answered";
    now.list.push({ by, mark, why: s.why, page: {
      id,
      name: s.name,
      layout: s.lay === WALL ? "free" : "tidy",
      root: (lays[s.lay] ?? lays["one large"]!)(some),
      ...(s.lay === WALL && { data: { free: walled(some, places) as unknown as Json } }),
    } });
  }
  // The very same as before, unless something in it is another: this is asked with every change of a note.
  return JSON.stringify(now) === JSON.stringify(before) ? before : (before = now);
});

/** What has a place lies there. The others come where there is room. */
function walled(some: Leaf[], places: Record<string, NonNullable<Thing["at"]>>): Free {
  let free: Free = { at: {}, areas: [] };
  for (const l of some) if (places[l.id]) {
    const [x, y, w, h] = places[l.id]!;
    free = put(free, { [l.id]: { x, y, w: Math.max(LEAST[0], w), h: Math.max(LEAST[1], h) } });
  }
  for (const l of some) if (!free.at[l.id]) free = put(free, { [l.id]: spot(free, roomy(l), { x: 0, y: 0, w: 1200, h: 800 }) });
  // Begun in its upper left corner, where one looks first.
  const { x, y } = around(Object.values(free.at))!;
  for (const p of Object.values(free.at)) [p.x, p.y] = [p.x - x + GAP, p.y - y + GAP];
  return free;
}

export const offers = {
  /** Those that wait for an answer. */
  get list() {
    return all.list;
  },
  /** Yes, just as it is. Changing anything on it is a yes too. */
  keep() {
    const offer = asked.get(app.page);
    if (!offer) return;
    const { by, mark, page } = offer;
    change(`Keeping the page ${page.name}`, (draft) => void (draft.answered = { ...draft.answered, [by]: mark }));
    say(`${page.name} is your page now.`, undoing);
  },
  decline() {
    const offer = asked.get(app.page);
    if (!offer) return;
    const { by, mark, page } = offer;
    change(`No to the page ${page.name}`, (draft) => {
      draft.pages = draft.pages.filter((p) => p.id !== page.id);
      draft.answered = { ...draft.answered, [by]: mark };
    });
    go(null);
    say(`${page.name} is gone. You will not be asked about it again.`, undoing);
  },
};

/** The one that is open stays while it is looked at, also when it is taken out of the file. */
let open: Offer | undefined;
asked.get = (id) => {
  const offer = all.list.find((o) => o.page.id === id);
  if (offer && id === app.page) open = offer;
  return offer ?? (open?.page.id === id && app.arrangement.answered?.[open.by] !== open.mark ? open : undefined);
};

/** The answer that the agent can read, in `.minna/pages.txt`. */
let timer: ReturnType<typeof setTimeout> | undefined;
let told: string | undefined;
async function tell() {
  clearTimeout(timer);
  const text = all.told.map(({ name, says, faults }) => [`${name}: ${says}.`, ...faults.slice(0, 20), ...(faults.length > 20 ? [`and ${faults.length - 20} more`] : [])].join("\n")).join("\n\n");
  if (text === told) return;
  told = text;
  await core.pluginReport(text && `Written by Minna ${new Date().toLocaleString("sv")}, about pages.md\n\n${text}\n`, "pages").catch((e) => {
    told = undefined; // the next one tries again
    console.error(e);
  });
}
export function start() {
  // Not before the notes are read, or it would say that they are missing.
  watch(() => [all, notes.text(FILE), notes.status.phase], () => {
    if (notes.text(FILE) === undefined || notes.status.phase !== "ready") return;
    clearTimeout(timer);
    timer = setTimeout(tell, 300);
  });
  core.on("changed", ({ files }) => void (files.includes(FILE) && (told = undefined))); // it may still be nothing that can be read
  atEnd(tell);
}
