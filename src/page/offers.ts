import type { Page, Sheet } from "../types.ts";
import type { Free } from "../wall/wall.ts";
import { layouts, leaves, type Rect } from "./tree.ts";

/**
 * Pages that an agent suggests, as written in `.minna/pages.md`. A line that cannot be understood affects only itself.
 *   ## Going to Lisbon
 *   why: You leave on Friday.
 *   lay: one large
 *   - [[People and places/A week in Lisbon]]
 *   - part:italian as phrasebook
 *   - [Tram 28](https://example.org/tram)
 *   - ![[pictures/2026-12-29.png]]
 * On a wall every thing can have a place: `- form:night at 0 0 420 360`. `- frame Hotels at 0 0 900 500` has what lies there in it.
 * `add to: Planning` puts them on that wall of the person's, between what is there.
 * `written` is a wall as it is, in the same way.
 */
export interface Thing { line: number; what: string; form?: string; at?: [x: number, y: number, w: number, h: number] }
export interface Section { name: string; why: string; lay: string; /** The name of a wall that is there. */ to?: string; things: Thing[] }
/** What is told to the agent about a line. */
export interface Fault { line: number; section?: Section; why: string }

export const WALL = "wall";
/** By how they are written: "side by side". */
export const lays = Object.fromEntries(Object.entries(layouts).map(([name, make]) => [name.toLowerCase(), make]));
const [PAGES, THINGS, LINE, ALL] = [12, 24, 500, 100_000];
const ON_WALL = 100;
const [FAR, LARGE] = [20_000, 4_000];

/** On one line, without letters that are not seen or turn the direction of writing. */
export const plain = (text: string, most: number) => text.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, most).toWellFormed();

export function read(text: string): { list: Section[]; faults: Fault[] } {
  const list: Section[] = [];
  const faults: Fault[] = [];
  if (text.length > ALL) return { list, faults: [{ line: 1, why: `the file is longer than ${ALL} letters, so nothing in it is read` }] };
  let now: Section | undefined;
  let skips = false;
  const names = new Set<string>();
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  for (const [i, whole] of lines.entries()) {
    const line = i + 1;
    const l = whole.trim();
    const bad = (why: string) => void faults.push({ line, section: now, why });
    const head = /^##(?!#)\s*(.*)$/.exec(l.slice(0, LINE));
    if (head) {
      const name = plain(head[1]!, 60);
      now = undefined;
      skips = true;
      if (!name) bad("a page needs a name after ##");
      else if (names.has(name.toLowerCase())) bad(`there is a page called "${name}" above already`);
      else if (list.length === PAGES) bad(`at most ${PAGES} pages are read`);
      else {
        skips = false;
        names.add(name.toLowerCase());
        list.push((now = { name, why: "", lay: "one large", things: [] }));
      }
      continue;
    }
    if (skips || !l || (!now && l.startsWith("#"))) continue;
    if (!now) {
      bad("a page begins with a line such as: ## Going to Lisbon");
      skips = true; // once is enough
      continue;
    }
    if (l.length > LINE) bad("the line is too long");
    else if (/^[-*]\s/.test(l)) {
      const [, what, form, x, y, w, h] = /^[-*]\s+(.+?)(?:\s+as\s+([\w/-]+))?(?:\s+at\s+(-?\d+)[\s,]+(-?\d+)[\s,]+(\d+)[\s,]+(\d+))?$/.exec(l) ?? [];
      const at = [x, y, w, h].map(Number) as [number, number, number, number];
      const most = now.lay === WALL ? ON_WALL : THINGS;
      if (now.things.length === most) bad(`at most ${THINGS} things on a page, and ${ON_WALL} if a line before them says lay: ${WALL}`);
      else if (!what) bad("nothing after the -");
      else if (!x) now.things.push({ line, what, form });
      else if (Math.abs(at[0]) > FAR || Math.abs(at[1]) > FAR || at[2] > LARGE || at[3] > LARGE) bad(`a place is at most ${FAR} from the middle and ${LARGE} wide and high`);
      else now.things.push({ line, what, form, at });
    } else {
      const [, key, value = ""] = /^(why|lay|add to):\s*(.*)$/i.exec(l) ?? [];
      if (key?.toLowerCase() === "why") now.why = plain(value, 200);
      else if (!key) bad("not understood. A line is why:, lay:, add to: or begins with -");
      else if (key.toLowerCase() === "add to") [now.to, now.lay] = [plain(value, 60), WALL];
      else if (now.to !== undefined) bad("what is added to a wall lies as the wall does");
      else if (value.toLowerCase() === WALL || Object.hasOwn(lays, value.toLowerCase())) now.lay = value.toLowerCase();
      else bad(`lay is one of: ${[...Object.keys(lays), WALL].join(", ")}`);
    }
  }
  return { list, faults };
}

/** A wall as lines that `read` understands. */
export function written({ name, root, data }: Page) {
  const { at = {}, areas = [] } = (data?.free ?? {}) as unknown as Partial<Free>;
  const where = (r?: Rect) => (r ? ` at ${[r.x, r.y, r.w, r.h].map(Math.round).join(" ")}` : "");
  const what = ({ form, part, note, data }: Sheet) => {
    const { title, address, picture } = (data ?? {}) as Record<string, string | undefined>;
    if (part) return `part:${part}${form ? ` as ${form}` : ""}`;
    if (note) return `[[${note}]]`;
    if (address) return title ? `[${title}](${address})` : address;
    return picture ? `![${title ?? ""}](${encodeURI(picture).replaceAll(")", "%29")})` : `form:${form}`;
  };
  return [`## ${name}`, `lay: ${WALL}`, ...areas.map((a) => `- frame ${a.name}${where(a)}`), ...leaves(root).flatMap((l) => l.tabs.map((s) => `- ${what(s)}${where(at[l.id])}`))].join("\n");
}

/** Short, and the same each time. It tells texts apart, and guards nothing. */
export function hash(text: string) {
  let [a, b] = [5381, 52711];
  for (let i = 0; i < text.length; i++) {
    a = ((a * 33) ^ text.charCodeAt(i)) >>> 0;
    b = ((b * 31) ^ text.charCodeAt(i)) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}
