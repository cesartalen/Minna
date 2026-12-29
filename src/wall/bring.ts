import { layouts, type Rect } from "../page/tree.ts";
import { plain } from "../page/offers.ts";
import { head, least } from "../page/sheets.ts";
import { app, say, uid } from "../state.svelte.ts";
import type { Leaf, Sheet } from "../types.ts";
import { web } from "../write/html.ts";
import { keepPicture } from "../write/links.ts";
import { type Area, type Free, GAP } from "./wall.ts";

/** What is put on a wall together, with places of its own that begin anywhere. */
export interface Load { leaves: Leaf[]; free: Free; /** What they need with those that come after them. */ room?: Rect; many?: number }

/** What was copied on a wall. The clipboard has only its mark, since any page on the web can write there, and a sheet can be a plugin's. */
let copied: { load: Promise<Load>; mark: string } | undefined;
export const MARK = "text/x-minna-wall";
export const keepCopy = (load: Promise<Load>) => (copied = { load, mark: uid() }).mark;

/** The same once more, under other names. */
export function again({ leaves, free }: Load): Load {
  const ids = new Map([...leaves, ...free.areas].map(({ id }) => [id, uid()]));
  const as = (id: string) => ids.get(id)!;
  return {
    leaves: leaves.map((l) => ({ ...l, id: as(l.id), tabs: l.tabs.map((s) => ({ ...s, id: uid() })) })),
    free: { at: Object.fromEntries(leaves.map((l) => [as(l.id), free.at[l.id]!])), areas: free.areas.map((a): Area => ({ ...a, id: as(a.id), has: a.has.filter((id) => ids.has(id)).map(as) })) },
  };
}

type Thing = [sheet: Omit<Sheet, "id">, w: number, h: number];
/** Pictures and addresses that are pasted or dropped, in one or more loads. undefined: there are none. Nothing is fetched: a title is only what came along. */
export function brought(data: DataTransfer): AsyncIterable<Load> | Promise<Load>[] | undefined {
  if (copied && data.getData(MARK) === copied.mark) return [copied.load.then(again)];
  const files = [...data.files];
  if (files.length) return pictures(files);
  const lines = (data.getData("text/uri-list") || data.getData("text/plain")).split(/[\r\n]+/).filter((l) => l.trim() && !l.startsWith("#"));
  const links = lines.map((l) => web(l.trim()));
  if (!links.length || links.length > 100 || !links.every(Boolean)) return;
  // Read as a page of its own, which loads nothing.
  const said = new DOMParser().parseFromString(data.getData("text/html"), "text/html").querySelectorAll("a");
  const [w, h] = least({ t: "leaf", id: "", on: 0, tabs: [{ id: "", form: "web" }] }).map(Math.round) as [number, number]; // a plugin's form may need more
  const all = links.map((address): Thing => {
    const title = plain([...said].find((a) => web(a.href) === address)?.textContent ?? "", 200);
    return [{ form: "web", data: { address, ...(title && !web(title) && { title }) } }, Math.max(300, w), Math.max(150, h)];
  });
  return [Promise.resolve(laid(all, 0, all.length))];
}
/** One is read at a time. Many come in a grid, about once a second. */
async function* pictures(files: File[]) {
  const many = files.length > FEW;
  let some: Thing[] = [];
  let [came, since] = [0, Date.now()];
  let no: string | undefined;
  for (const [i, file] of files.entries()) {
    const kept = await keepPicture("", file);
    if (kept) {
      // As large as it is, as long as something else has room beside it. Many are all the same.
      const { width, height } = (!many && (await createImageBitmap(file).catch(() => undefined))) || { width: 260, height: 195 };
      const by = Math.min(1, 420 / width, 560 / height);
      some.push([{ form: "picture", data: { picture: kept.picture, ...(kept.title && { title: kept.title }) } }, Math.max(180, Math.round(width * by)), Math.max(80, Math.round(height * by)) + head()]);
    } else no = app.message?.text;
    const last = i === files.length - 1;
    if (some.length && (last || (many && Date.now() - since > 1000))) {
      yield laid(some, came, files.length);
      [came, some, since] = [came + some.length, [], Date.now()];
      if (!last) say(`${came} of ${files.length} pictures are here, and more are coming.`);
    }
    if (last && came && (many || no)) say(`${came} of ${files.length} pictures are here. ${no ?? ""}`);
  }
}
const FEW = 3;
/** In rows, or a few side by side. The first of these is number `from` of `many`, which are all as large as each other. */
function laid(all: Thing[], from: number, many: number): Load {
  const free: Free = { at: {}, areas: [] };
  const across = many > FEW ? Math.ceil(Math.sqrt(many)) : many;
  let x = 0;
  const leaves = all.map(([sheet, w, h], i): Leaf => {
    const id = uid();
    const [col, row] = [(from + i) % across, Math.floor((from + i) / across)];
    free.at[id] = { x: many > FEW ? col * (w + GAP) : x, y: row * (h + GAP), w, h, z: 0 };
    x += w + GAP;
    return { t: "leaf", id, on: 0, tabs: [{ id: uid(), ...sheet }] };
  });
  const [, w, h] = all[0]!;
  return { leaves, free, many, ...(many > FEW && { room: { x: 0, y: 0, w: across * (w + GAP) - GAP, h: Math.ceil(many / across) * (h + GAP) - GAP } }) };
}
export const asOne = ({ leaves }: Load) => (leaves.length > 1 ? layouts["Even grid"]!(leaves) : leaves[0]!);
