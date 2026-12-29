import { layouts, type Rect } from "../page/tree.ts";
import { plain } from "../page/offers.ts";
import { head } from "../page/sheets.ts";
import { uid } from "../state.svelte.ts";
import type { Leaf, Sheet } from "../types.ts";
import { web } from "../write/html.ts";
import { keepPicture } from "../write/links.ts";
import { around, type Area, type Free, GAP } from "./wall.ts";

/** What is put on a wall together, with places of its own that begin anywhere. */
export interface Load { leaves: Leaf[]; free: Free }

/** What was copied on a wall. The clipboard has only its mark, since any page on the web can write there, and a sheet can be a plugin's. */
let copied: (Load & { mark: string }) | undefined;
export const MARK = "text/x-minna-wall";
export const keepCopy = (load: Load) => (copied = { ...load, mark: uid() }).mark;

/** The same once more, under other names. */
export function again({ leaves, free }: Load): Load {
  const ids = new Map([...leaves, ...free.areas].map(({ id }) => [id, uid()]));
  const as = (id: string) => ids.get(id)!;
  return {
    leaves: leaves.map((l) => ({ ...l, id: as(l.id), tabs: l.tabs.map((s) => ({ ...s, id: uid() })) })),
    free: { at: Object.fromEntries(leaves.map((l) => [as(l.id), free.at[l.id]!])), areas: free.areas.map((a): Area => ({ ...a, id: as(a.id), has: a.has.filter((id) => ids.has(id)).map(as) })) },
  };
}

const CARD = [300, 150] as const;
/** Pictures and addresses that are pasted or dropped, side by side. undefined: there are none. Nothing is fetched: a title is only what came along. */
export function brought(data: DataTransfer): Promise<Load | undefined> | undefined {
  if (copied && data.getData(MARK) === copied.mark) return Promise.resolve(again(copied));
  const files = [...data.files];
  const lines = (data.getData("text/uri-list") || data.getData("text/plain")).split(/[\r\n]+/).filter((l) => l.trim() && !l.startsWith("#"));
  const links = lines.map((l) => web(l.trim()));
  if (files.length) return Promise.all(files.map(pictured)).then(row);
  if (!links.length || links.length > 100 || !links.every(Boolean)) return;
  // Read as a page of its own, which loads nothing.
  const said = new DOMParser().parseFromString(data.getData("text/html"), "text/html").querySelectorAll("a");
  return Promise.resolve(row(links.map((address) => {
    const title = plain([...said].find((a) => web(a.href) === address)?.textContent ?? "", 200);
    return [{ form: "web", data: { address, ...(title && !web(title) && { title }) } }, CARD[0], CARD[1]];
  })));
}
type Thing = [sheet: Omit<Sheet, "id">, w: number, h: number];
async function pictured(file: File): Promise<Thing | undefined> {
  const kept = await keepPicture("", file);
  if (!kept) return;
  // As large as it is, as long as something else has room beside it.
  const { width, height } = await createImageBitmap(file).catch(() => ({ width: 400, height: 300 }));
  const by = Math.min(1, 420 / width, 560 / height);
  return [{ form: "picture", data: { picture: kept.picture, ...(kept.title && { title: kept.title }) } }, Math.max(180, Math.round(width * by)), Math.max(80, Math.round(height * by)) + head()];
}
function row(all: (Thing | undefined)[]): Load | undefined {
  const some = all.filter((x) => !!x);
  const free: Free = { at: {}, areas: [] };
  let x = 0;
  const leaves = some.map(([sheet, w, h]): Leaf => {
    const id = uid();
    free.at[id] = { x, y: 0, w, h, z: 0 };
    x += w + GAP;
    return { t: "leaf", id, on: 0, tabs: [{ id: uid(), ...sheet }] };
  });
  return leaves.length ? { leaves, free } : undefined;
}
export const asOne = ({ leaves }: Load) => (leaves.length > 1 ? layouts["Even grid"]!(leaves) : leaves[0]!);
export const box = ({ free }: Load): Rect => around(Object.values(free.at))!;
