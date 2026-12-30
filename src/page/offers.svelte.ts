import { core } from "../core.ts";
import { notes } from "../notes.svelte.ts";
import { get, watch } from "../registry.svelte.ts";
import { allPages, answer, app, atEnd, change, go, type Offer, offers as asked, say } from "../state.svelte.ts";
import type { Json, Leaf, Page, Sheet } from "../types.ts";
import { extent, frame, type Free, GAP, LEAST, put, spot } from "../wall/wall.ts";
import { isPicture } from "../ui.ts";
import { web } from "../write/html.ts";
import { find, target } from "../write/links.ts";
import { hash, lays, plain, read, type Section, type Thing, WALL, written } from "./offers.ts";
import { undoing } from "./open.svelte.ts";
import { fits, roomy } from "./sheets.ts";
import { leaves, neat } from "./tree.ts";

const FILE = ".minna/pages";
/** They are for writing and reading in, and mean nothing by themselves. */
const EMPTY = ["note", "here", "web", "picture"];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What a line stands for, or in words why it stands for nothing. */
function sheetOf({ what, form }: Thing): Omit<Sheet, "id"> | string {
  const [, sign, name = "", to] = /^(!?)\[(.*)\]\((\S+)\)$/.exec(what) ?? [];
  const title = plain(name, 200);
  if (sign || what.startsWith("![[")) {
    const picture = target(to ? `![](${to})` : what);
    return form || !isPicture(picture) || /^[a-z]+:/i.test(picture) ? "a picture is written ![[pictures/tram.png]], by its place in the folder" : { form: "picture", data: { picture, ...(title && { title }) } };
  }
  if (to || /^https?:/i.test(what)) {
    const address = web(to ?? what);
    return form || !address ? "this address cannot be opened. Write [its name](https://...)" : { form: "web", data: { address, ...(title && { title }) } };
  }
  const link = /^\[\[(.+)\]\]$/.exec(what)?.[1];
  if (link !== undefined) {
    const note = find(link);
    return form ? "only a part can be shown \"as\" something" : note ? { form: "note", note } : `there is no note "${link}"`;
  }
  const [, kind, ref = ""] = /^(part|form):\s*(.+)$/.exec(what) ?? [];
  if (kind === "form") return form || EMPTY.includes(ref) || !get("form", ref)?.title ? `there is no form "${ref}"${form ? ` as "${form}"` : ""}` : { form: ref };
  if (!kind) return "not understood. Write [[The house/Boiler service]], part:house, form:night or [Tram 28](https://example.org)";
  const part = notes.part(ref) ?? notes.parts.find((p) => same(p.id, ref) || same(p.title, ref));
  if (!part) return `there is no part "${ref}". There are: ${notes.parts.map((p) => p.id).join(", ").slice(0, 300)}`;
  if (!form) return { part: part.id };
  const as = get("form", form);
  return !as?.title || EMPTY.includes(form) ? `there is no form "${form}"` : fits(as, part.id) ? { part: part.id, form } : `"${part.title}" has too little to be shown as "${form}"`;
}

/** What it is that lies there, whatever it is called or has been told since. */
const stuff = ({ form, part, note, data }: Omit<Sheet, "id">) => {
  const { address, picture } = (data ?? {}) as Record<string, string | undefined>;
  return JSON.stringify([note || address || picture ? "" : form, part, note, address, picture]);
};

interface Told { name: string; says: string; faults: string[] }
let before: { list: Offer[]; told: Told[] } = { list: [], told: [] };

const all = $derived.by(() => {
  const { list, faults } = read(notes.text(FILE) ?? "");
  const now: typeof before = { list: [], told: [] };
  const lines = (section?: Section) => faults.filter((f) => f.section === section).map((f) => `line ${f.line}: ${f.why}`);
  if (lines().length) now.told.push({ name: "The file", says: "has something that is on no page", faults: lines() });
  for (const s of list) {
    const sheets = s.things.map(sheetOf);
    // What is shown on it, and not why: other words about the same page are no other page. Then how it was written, and for each line
    // whether there was such a thing: what has only been taken away since makes no other page either, but what has come does.
    const [by, shown, text] = [s.name, JSON.stringify([s.to ? `${WALL} ${s.to}` : s.lay, [...new Set(sheets.flatMap((x) => (typeof x === "string" ? [] : JSON.stringify(x))))]]), JSON.stringify([s.lay, s.things.map((t) => [t.what, t.form])]).toLowerCase()].map((x, i) => hash(i ? x : x.toLowerCase())) as [string, string, string];
    const there = sheets.map((x) => (typeof x === "string" ? 0 : 1)).join("");
    const mark = [shown, text, there].join(".");
    const kept = (mark = "") => {
      const own = `offer-${by}-${mark.split(".")[0]}`;
      return allPages(app.arrangement).some((p) => p.id.startsWith(own) || leaves(p.root).some((l) => l.id.startsWith(own)));
    };
    // One from before has only how it was written, and counts for that as it did then.
    const answered = app.arrangement.answered?.[by]?.find((one) => {
      const [was, written = was, had] = one.split(".");
      return was === shown || (written === text && (!had || kept(one) || [...there].every((x, i) => x <= had[i]!)));
    });
    const told: Told = { name: s.name, says: "", faults: lines(s) };
    now.told.push(told);
    // Another page for everything else that is suggested under that name, so that it never takes the place of one that was kept.
    const id = `offer-${by}-${shown}`;
    const walls = app.arrangement.pages.filter((p) => p.layout === "free");
    const onto = s.to === undefined ? undefined : walls.find((p) => same(p.name, s.to!));
    const lies = new Set(answered ? [] : leaves(onto?.root ?? null).flatMap((l) => l.tabs.map(stuff)));
    const some: Leaf[] = [];
    const places: Record<string, NonNullable<Thing["at"]>> = {};
    const frames: Thing[] = [];
    for (const [i, thing] of s.things.entries()) {
      const sheet = sheets[i]!;
      let leaf = `${id}-${hash(JSON.stringify(sheet))}`;
      // Twice in different places is meant so.
      if (thing.at && s.lay === WALL && some.some((l) => l.id === leaf)) leaf += `-${i}`;
      const bad = (why: string) => void told.faults.push(`line ${thing.line}: ${why}`);
      const there = (/^frame(\s|$)/.test(thing.what) && onto && !answered && (onto.data?.free as unknown as Free | undefined)?.areas.some((a) => same(a.name, named(thing)))) || false;
      if (there) bad("a frame with this name is on the wall already");
      else if (/^frame(\s|$)/.test(thing.what)) thing.at && s.lay === WALL ? frames.push(thing) : bad(`a frame needs a page with lay: ${WALL}, and a place, such as: - frame Hotels at 0 0 900 500`);
      else if (typeof sheet === "string") bad(sheet);
      else if (some.some((l) => l.id === leaf) || lies.has(stuff(sheet))) bad("this is on the page already");
      else {
        some.push({ t: "leaf", id: leaf, on: 0, tabs: [{ id: leaf, ...sheet }] });
        if (thing.at && s.lay === WALL) places[leaf] = thing.at;
        else if (thing.at) bad(`"at" is only for a page with lay: ${WALL}, so the place is not used`);
      }
    }
    if (answered) {
      told.says = kept(answered) ? "is kept. It belongs to the person now, and changes in the file no longer reach it" : "is not wanted. Do not suggest it again unless you are asked to";
      continue;
    }
    if (s.to !== undefined && !onto) {
      told.says = `is not shown to the person, since no wall in the open space is called "${s.to}". There are: ${walls.map((p) => p.name).join(", ").slice(0, 300) || "none"}`;
      continue;
    }
    if (!some.length) {
      told.says = "is not shown to the person, since there is nothing on it";
      continue;
    }
    told.says = `is shown to the person, who has not answered${kept() ? ". Another page with this name, from before, is kept" : ""}`;
    if (onto) {
      const free = walled(some, places, frames, onto);
      const all = lays["even grid"]!(some);
      now.list.push({ by, mark, why: s.why, onto, page: { ...onto, id, name: s.name, root: onto.root ? neat({ t: "row", size: [0.5, 0.5], kids: [onto.root, all] }) : all, data: { ...onto.data, free: free as unknown as Json } } });
    } else now.list.push({ by, mark, why: s.why, page: {
      id,
      name: s.name,
      layout: s.lay === WALL ? "free" : "tidy",
      root: (lays[s.lay] ?? lays["one large"]!)(some),
      ...(s.lay === WALL && { data: { free: walled(some, places, frames) as unknown as Json } }),
    } });
  }
  // The very same as before, unless something in it is another: this is asked with every change of a note.
  return JSON.stringify(now) === JSON.stringify(before) ? before : (before = now);
});

/** "Same as before" is a name. */
const named = ({ what, form }: Thing) => plain(what.slice(5) + (form ? ` as ${form}` : ""), 60);
/** What has a place lies there. The others come where there is room. `onto`: a wall with things on it, which stay where they are. */
function walled(some: Leaf[], places: Record<string, NonNullable<Thing["at"]>>, frames: Thing[], onto?: Page): Free {
  let free = (onto?.data?.free as unknown as Free | undefined) ?? { at: {}, areas: [] };
  for (const l of some) if (places[l.id]) {
    const [x, y, w, h] = places[l.id]!;
    free = put(free, { [l.id]: { x, y, w: Math.max(LEAST[0], w), h: Math.max(LEAST[1], h) } });
  }
  frames.forEach((f, i) => {
    const [x, y, w, h] = f.at!;
    const id = onto ? `${some[0]!.id}-frame-${i}` : `frame-${i}`;
    const was = free.areas;
    free = frame(free, id, { x, y, w: Math.max(200, w), h: Math.max(140, h) });
    const area = free.areas.at(-1)!;
    area.name = named(f);
    // What the person has stays where it belongs, also when an agent's frame lies around it.
    if (onto) {
      const has = area.has.filter((id) => some.some((l) => l.id === id));
      free = { ...free, areas: [...was.map((a) => ({ ...a, has: a.has.filter((id) => !has.includes(id)) })), { ...area, has }] };
    }
  });
  for (const l of some) if (!free.at[l.id]) free = put(free, { [l.id]: spot(free, roomy(l), (onto && extent(free)) || { x: 0, y: 0, w: 1200, h: 800 }) });
  if (onto) return free;
  // Begun in its upper left corner, where one looks first.
  const { x, y } = extent(free)!;
  for (const p of [...Object.values(free.at), ...free.areas]) [p.x, p.y] = [p.x - x + GAP, p.y - y + GAP];
  return free;
}

export const offers = {
  /** Those that wait for an answer. The one that is looked at stays as it is, also when the file has another by now. */
  get list() {
    const now = held();
    const i = all.list.findIndex((o) => o.by === now?.by);
    return !now ? all.list : i < 0 ? [...all.list, now] : all.list.with(i, now);
  },
  /** What the file has instead of the one that is looked at. */
  get newer() {
    const now = held();
    return all.list.find((o) => o.by === now?.by && o.page.id !== now.page.id);
  },
  /** Yes, just as it is. Changing anything on it is a yes too. */
  keep() {
    const offer = asked.get(app.page);
    if (!offer) return;
    const { page, onto } = offer;
    change(onto ? `Adding ${page.name} to ${onto.name}` : `Keeping the page ${page.name}`, (draft) => answer(draft, offer));
    say(onto ? `It is on ${onto.name} now.` : `${page.name} is your page now.`, undoing);
  },
  decline() {
    const offer = asked.get(app.page);
    if (!offer) return;
    const { page } = offer;
    change(`No to the page ${page.name}`, (draft) => {
      draft.pages = draft.pages.filter((p) => p.id !== page.id);
      answer(draft, offer);
    });
    go(null);
    say(`${page.name} is gone.${offer.onto ? ` ${offer.onto.name} is as it was.` : ""} You will not be asked about it again.`, undoing);
  },
};

/** The one that is open stays as it is while it is looked at, whatever happens to the file. */
let open: Offer | undefined;
/** How often it has been changed by what is no answer, such as bringing up a sheet. */
let turned = $state(0);
function held(id = app.page) {
  void turned;
  // A wall that has been changed meanwhile is shown as it is now, with what is suggested for it.
  if (open?.onto && !app.arrangement.pages.includes(open.onto)) return;
  return open?.page.id === id && !app.arrangement.answered?.[open.by]?.includes(open.mark) ? open : undefined;
}
asked.get = (id) => {
  const offer = held(id) ?? all.list.find((o) => o.page.id === id);
  if (offer && id === app.page) open = offer;
  return offer;
};
asked.hold = (page) => {
  if (open?.page.id !== page.id) return;
  open = { ...open, page };
  turned++;
};

/** The answer that the agent can read, in `.minna/pages.txt`. */
let timer: ReturnType<typeof setTimeout> | undefined;
let told: string | undefined;
async function tell() {
  clearTimeout(timer);
  const says = all.told.map(({ name, says, faults }) => [`${name}: ${says}.`, ...faults.slice(0, 20), ...(faults.length > 20 ? [`and ${faults.length - 20} more`] : [])].join("\n")).join("\n\n");
  const walls = says || notes.text(FILE) ? app.arrangement.pages.filter((p) => p.layout === "free" && !p.id.includes(":")).map(written) : [];
  const text = [says, ...(walls.length ? [`The walls of the person, as they lie now, written as in pages.md:`, ...walls] : [])].filter(Boolean).join("\n\n");
  if (text === told) return;
  told = text;
  await core.pluginReport(text && `Written by Minna ${new Date().toLocaleString("sv")}, about pages.md\n\n${text}\n`, "pages").catch((e) => {
    told = undefined; // the next one tries again
    console.error(e);
  });
}
export function start() {
  // Not before the notes are read, or it would say that they are missing.
  watch(() => [all, notes.text(FILE), notes.status.phase, app.arrangement.pages], () => {
    if (notes.text(FILE) === undefined || notes.status.phase !== "ready") return;
    clearTimeout(timer);
    timer = setTimeout(tell, 1000);
  });
  core.on("changed", ({ files }) => void (files.includes(FILE) && (told = undefined))); // it may still be nothing that can be read
  atEnd(tell);
}
