import { clamp, layout, type Rect } from "../page/tree.ts";
import type { Node } from "../types.ts";

/** Where things lie on the wall. Everything here is pure, and in the wall's own measure: pixels at 100%. */

/** A sheet's place, by its leaf's id. The highest `z` lies on top. */
export interface Place extends Rect { z: number }
/** A frame with a name. What is in `has` comes along when it is moved, and nothing else does. */
export interface Area extends Rect { id: string; name: string; has: string[] }
/** In `page.data.free`. */
export interface Free { at: Record<string, Place>; areas: Area[] }
/** What the window shows: the point in its upper left corner, and how close. */
export interface View { x: number; y: number; zoom: number }

type Size = [w: number, h: number];

/** Between things side by side, and from a frame to what lies in it. */
export const GAP = 16;
export const MARGIN = 24;
/** What a name needs above its frame. */
export const TAB = 44;
export const LEAST: Size = [180, 120];
const ZOOM: Size = [0.05, 2];

const middle = (r: Rect) => [r.x + r.w / 2, r.y + r.h / 2] as const;
const inside = (r: Rect, [x, y]: readonly [number, number]) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h;
export const apart = (a: Rect, b: Rect, gap: number) => a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y;
export const grown = (r: Rect, by: number, top = by): Rect => ({ x: r.x - by, y: r.y - top, w: r.w + 2 * by, h: r.h + by + top });
/** With the name on top. */
export const whole = (a: Area): Rect => ({ x: a.x, y: a.y - TAB, w: a.w, h: a.h + TAB });
export const top = (at: Record<string, Place>) => Math.max(0, ...Object.values(at).map((p) => p.z));
/** On top of all others, in the order given. Counted from 1 again now and then, or the sheets would end up over the names. */
function raised(at: Record<string, Place>, ids: string[]) {
  const over = { ...at };
  if (top(at) > 1000) Object.entries(at).sort(([, a], [, b]) => a.z - b.z).forEach(([id, p], i) => (over[id] = { ...p, z: i + 1 }));
  let z = top(over);
  for (const id of ids) over[id] = { ...over[id]!, z: ++z };
  return over;
}
export const raise = (free: Free, id: string): Free => ({ ...free, at: raised(free.at, [id]) });

/** The smallest box around all of them. null: there is nothing. */
export function around(some: Rect[]): Rect | null {
  if (!some.length) return null;
  const x = Math.min(...some.map((r) => r.x));
  const y = Math.min(...some.map((r) => r.y));
  return { x, y, w: Math.max(...some.map((r) => r.x + r.w)) - x, h: Math.max(...some.map((r) => r.y + r.h)) - y };
}
export const extent = (free: Free) => around([...Object.values(free.at), ...free.areas.map(whole)]);

// ------------------------------------------------------------------ looking

/** How far a view may go: everything stays in sight when it fits, otherwise the edges stop at the window's, with a margin. */
export function held(view: View, all: Rect | null, [w, h]: Size): View {
  if (!all) return view;
  const m = MARGIN / view.zoom;
  const along = (at: number, from: number, size: number, room: number) => {
    const ends = [from - m, from + size + m - room / view.zoom];
    return clamp(at, Math.min(...ends), Math.max(...ends));
  };
  return { ...view, x: along(view.x, all.x, all.w, w), y: along(view.y, all.y, all.h, h) };
}
/** In the middle in every direction where all of it fits. */
export function centred(view: View, all: Rect | null, size: Size): View {
  if (!all) return view;
  const [w, h] = [size[0] / view.zoom, size[1] / view.zoom];
  const m = (2 * MARGIN) / view.zoom;
  const { x, y } = held(view, all, size);
  return { ...view, x: all.w + m <= w ? all.x - (w - all.w) / 2 : x, y: all.h + m <= h ? all.y - (h - all.h) / 2 : y };
}
/** Closer or further away. What lies under the point `at` in the window stays there. */
export function zoomed(view: View, to: number, [x, y]: Size): View {
  const zoom = clamp(to, ...ZOOM);
  return { x: view.x + x / view.zoom - x / zoom, y: view.y + y / view.zoom - y / zoom, zoom };
}
/** As close as it can be with everything in sight. */
export function seeAll(all: Rect, size: Size): View {
  const zoom = clamp(Math.min((size[0] - 2 * MARGIN) / all.w, (size[1] - 2 * MARGIN) / all.h, 1), ...ZOOM);
  return centred({ x: 0, y: 0, zoom }, all, size);
}
/** `r` with some of what lies around it, and at least a piece of what is nearest, unless that is very far away. */
export function near(r: Rect, others: Rect[]): Rect {
  const all = around([r, ...others])!;
  const far = (o: Rect) => Math.max(o.x - r.x - r.w, r.x - o.x - o.w, o.y - r.y - r.h, r.y - o.y - o.h);
  const by = Math.max(r.w / 4, r.h / 4, Math.min(1200, Math.min(...others.map(far)) + 200));
  const [x, y] = [Math.max(all.x, r.x - by), Math.max(all.y, r.y - by)];
  return { x, y, w: Math.min(all.x + all.w, r.x + r.w + by) - x, h: Math.min(all.y + all.h, r.y + r.h + by) - y };
}
/** Moved as little as possible to bring `r` into sight. What is too large shows its upper left corner. */
export function shows(view: View, r: Rect, [w, h]: Size): View {
  const m = MARGIN / view.zoom;
  const along = (at: number, from: number, size: number, room: number) => Math.min(Math.max(at, from + size + m - room), from - m);
  return { ...view, x: along(view.x, r.x, r.w, w / view.zoom), y: along(view.y, r.y, r.h, h / view.zoom) };
}

// ------------------------------------------------------------------ places

/** The wall begins as the tidy page, floated apart. */
export function first(root: Node | null, [w, h]: Size): Record<string, Place> {
  const laid = Object.entries(layout(root, w - GAP - 1, h - GAP - 1).at);
  return Object.fromEntries(laid.map(([id, r], i) => [id, { x: r.x + GAP, y: r.y + GAP, w: r.w + 1 - GAP, h: r.h + 1 - GAP, z: i + 1 }]));
}
/** A free spot in line with something, as near the middle of `seen` as can be, in sight if there is one, and rather after what is there than before it. */
export function spot(free: Free, [w, h]: Size, seen: Rect): Rect {
  const taken = [...Object.values(free.at), ...free.areas.map(whole)];
  const [x, y] = middle(seen);
  const middles = { x: Math.round(x - w / 2), y: Math.round(y - h / 2) };
  const some = taken.flatMap((r) => [
    { x: r.x + r.w + GAP, y: r.y }, { x: r.x, y: r.y + r.h + GAP }, { x: r.x - w - GAP, y: r.y }, { x: r.x, y: r.y - h - GAP },
  ]);
  const all = around(taken);
  const over = (at: number, size: number, from: number, room: number) => Math.max(0, from - at, at + size - from - room);
  const hidden = (p: { x: number; y: number }) => over(p.x, w, seen.x, seen.w) + over(p.y, h, seen.y, seen.h);
  const far = (p: { x: number; y: number }) => Math.hypot(p.x - middles.x, p.y - middles.y) + 3 * hidden(p) + (all && (p.x < all.x || p.y < all.y) ? w + h : 0);
  const open = [middles, ...some].map((p) => ({ ...p, w, h })).filter((r) => taken.every((t) => apart(r, t, GAP)));
  return open.sort((a, b) => far(a) - far(b))[0] ?? { ...middles, w, h };
}

/** A spot in a frame, in line with something there and as near the middle of `by` as can be. Where there is no room the frame has to grow: rather to the right and downwards. */
export function spotIn(free: Free, id: string, [w, h]: Size, by: Rect): Rect {
  const area = free.areas.find((a) => a.id === id)!;
  const [mine, others] = [true, false].map((is) => Object.entries(free.at).flatMap(([x, p]) => (area.has.includes(x) === is ? [p] : []))) as [Place[], Place[]];
  // What lies on the frame without belonging to it does not move when it grows.
  const taken = [...mine, ...others.filter((p) => !apart(p, area, 0))];
  const some = taken.flatMap((r) => [
    { x: r.x + r.w + GAP, y: r.y }, { x: r.x, y: r.y + r.h + GAP }, { x: r.x - w - GAP, y: r.y }, { x: r.x, y: r.y - h - GAP },
  ]);
  const open = [{ x: area.x + MARGIN, y: area.y + MARGIN }, ...some].map((p) => ({ ...p, w, h })).filter((r) => taken.every((t) => apart(r, t, GAP)));
  const [x, y] = middle(by);
  const far = (r: Rect) => {
    const [a, b] = middle(r);
    const [left, up, right, down] = [area.x - r.x, area.y - r.y, r.x + r.w - area.x - area.w, r.y + r.h - area.y - area.h].map((d) => Math.max(0, d)) as [number, number, number, number];
    return Math.hypot(a - x, b - y) + (left || up || right || down ? 1e5 : 0) + 3 * (left + up) + right + down;
  };
  return open.sort((a, b) => far(a) - far(b))[0] ?? { x: area.x + area.w, y: area.y + MARGIN, w, h };
}
/** The frame that one looks at: more than half of what is seen is in it. */
export const areaSeen = (areas: Area[], seen: Rect) =>
  areas.find((a) => Math.max(0, Math.min(a.x + a.w, seen.x + seen.w) - Math.max(a.x, seen.x)) * Math.max(0, Math.min(a.y + a.h, seen.y + seen.h) - Math.max(a.y, seen.y)) > (seen.w * seen.h) / 2);

/** Only what is on the page. */
export function kept(free: Free, ids: Set<string>): Free {
  const at = Object.fromEntries(Object.entries(free.at).filter(([id]) => ids.has(id)));
  return { at, areas: free.areas.map((a) => ({ ...a, has: a.has.filter((id) => ids.has(id)) })) };
}

/** The area that something let go of here would belong to: the one it is in as long as it lies there, else the topmost. */
export const areaAt = (areas: Area[], r: Rect, id = "") => {
  const some = areas.filter((a) => inside(a, middle(r)));
  return some.find((a) => a.has.includes(id)) ?? some.at(-1);
};
/** A frame always shows around what is in it. */
const hugged = (a: Area, at: Record<string, Place>): Area => {
  const has = around(a.has.flatMap((id) => at[id] ?? []));
  return has ? { ...a, ...around([a, grown(has, MARGIN)])! } : a;
};
/** Sheets put down at new places. This is the only way in to an area, and out of it. `into` is one it was pointed at, however little room it has. */
export function put(free: Free, some: Record<string, Rect>, into?: string): Free {
  const over = Object.entries(some).sort(([a], [b]) => (free.at[a]?.z ?? 0) - (free.at[b]?.z ?? 0));
  const laid = Object.fromEntries(over.map(([id, r]) => [id, { x: r.x, y: r.y, w: r.w, h: r.h, z: 0 }]));
  const at = raised({ ...free.at, ...laid }, over.map(([id]) => id));
  const areas = free.areas.map((a) => {
    const has = [...a.has.filter((id) => !some[id]), ...over.flatMap(([id, r]) => ((into ?? areaAt(free.areas, r, id)?.id) === a.id ? [id] : []))];
    return hugged({ ...a, has }, at);
  });
  return { at, areas };
}
/** An area and all that belongs to it. */
export function moveArea(free: Free, id: string, dx: number, dy: number): Free {
  const area = free.areas.find((a) => a.id === id);
  if (!area) return free;
  const mine = area.has.flatMap((id) => (free.at[id] ? [[id, free.at[id]!] as const] : [])).sort(([, a], [, b]) => a.z - b.z);
  const moved = Object.fromEntries(mine.map(([id, p]) => [id, { ...p, x: p.x + dx, y: p.y + dy }]));
  return { at: raised({ ...free.at, ...moved }, Object.keys(moved)), areas: free.areas.map((a) => (a === area ? { ...a, x: a.x + dx, y: a.y + dy } : a)) };
}
/** Sheets and areas together. What is in one of these areas stays in it, and the other sheets are put down where they come. */
export function moveAll(free: Free, ids: Set<string>, dx: number, dy: number): Free {
  const some = free.areas.filter((a) => ids.has(a.id));
  const inner = new Set(some.flatMap((a) => a.has));
  for (const a of some) free = moveArea(free, a.id, dx, dy);
  const loose = Object.entries(free.at).filter(([id]) => ids.has(id) && !inner.has(id));
  return put(free, Object.fromEntries(loose.map(([id, p]) => [id, { ...p, x: p.x + dx, y: p.y + dy }])));
}
/** What a frame pulled around them chooses: the sheets it touches, and the areas that it is all around, with what is in them. */
export function caught(free: Free, r: Rect): string[] {
  const areas = free.areas.filter((a) => r.x <= a.x && r.y <= a.y && r.x + r.w >= a.x + a.w && r.y + r.h >= a.y + a.h);
  return [...Object.entries(free.at).flatMap(([id, p]) => (apart(p, r, 0) ? [] : [id])), ...areas.map((a) => a.id)];
}
/** A frame can be made larger, and smaller as far as what is in it allows. */
export const sizeArea = (free: Free, id: string, w: number, h: number): Free => ({
  ...free,
  areas: free.areas.map((a) => (a.id === id ? hugged({ ...a, w: Math.max(200, w), h: Math.max(140, h) }, free.at) : a)),
});
/** A new frame. The sheets it is pulled around belong to it from now on. */
export function frame(free: Free, id: string, r: Rect): Free {
  const has = Object.entries(free.at).flatMap(([id, p]) => (inside(r, middle(p)) ? [id] : []));
  const others = free.areas.map((a) => ({ ...a, has: a.has.filter((id) => !has.includes(id)) }));
  return { ...free, areas: [...others, hugged({ x: r.x, y: r.y, w: r.w, h: r.h, id, name: "", has }, free.at)] };
}

/** Room for a new frame and its name: what lies beside it moves away just enough, and all that lies further out moves along. `was` is the frame before it grew. */
export function parted(free: Free, id: string, was?: Rect): Free {
  const area = free.areas.find((a) => a.id === id);
  const core = area && (was ?? around(area.has.flatMap((id) => free.at[id] ?? [])));
  if (!core) return free;
  const need = whole(area);
  const ways = [
    (r: Rect) => (r.x + r.w <= core.x ? [need.x - GAP - r.x - r.w, 0] : null),
    (r: Rect) => (r.x >= core.x + core.w ? [need.x + need.w + GAP - r.x, 0] : null),
    (r: Rect) => (r.y + r.h <= core.y ? [0, need.y - GAP - r.y - r.h] : null),
    (r: Rect) => (r.y >= core.y + core.h ? [0, need.y + need.h + GAP - r.y] : null),
  ];
  for (const way of ways) {
    const kept = new Set(free.areas.flatMap((a) => a.has));
    const loose = Object.entries(free.at).filter(([id, p]) => !kept.has(id) && way(p));
    const others = free.areas.filter((a) => a.id !== id && way(whole(a)));
    const close = [...loose.map(([, p]) => p), ...others.map(whole)].filter((r) => !apart(r, need, GAP)).map((r) => way(r)!);
    if (!close.length) continue;
    const [dx, dy] = close.reduce((a, b) => (Math.hypot(...a) > Math.hypot(...b) ? a : b)) as [number, number];
    free = { ...free, at: { ...free.at, ...Object.fromEntries(loose.map(([id, p]) => [id, { ...p, x: p.x + dx, y: p.y + dy }])) } };
    for (const a of others) free = moveArea(free, a.id, dx, dy);
  }
  return free;
}

// ------------------------------------------------------------------ edges that line up

/** Which sides of a sheet are pulled. All four: it moves. */
export interface Sides { left?: boolean; right?: boolean; top?: boolean; bottom?: boolean }
export const ALL: Sides = { left: true, right: true, top: true, bottom: true };
/** A guide: a line at `at`, from the one to the other end of what is in line. */
export interface Guide { axis: "x" | "y"; at: number; from: number; to: number }

/** Pulled by dx and dy, and never smaller than the least. */
export function pulled(r: Rect, sides: Sides, dx: number, dy: number): Rect {
  const along = (at: number, size: number, d: number, first?: boolean, last?: boolean, least = 0) => {
    if (first && last) return [at + d, size] as const;
    if (last) return [at, Math.max(least, size + d)] as const;
    const by = first ? Math.min(d, size - least) : 0;
    return [at + by, size - by] as const;
  };
  const [x, w] = along(r.x, r.w, dx, sides.left, sides.right, LEAST[0]);
  const [y, h] = along(r.y, r.h, dy, sides.top, sides.bottom, LEAST[1]);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}
/** Holds on to the nearest edge of the others, or to a gap beside it, within `near`. */
export function snap(r: Rect, others: Rect[], sides: Sides, near: number): { r: Rect; guides: Guide[] } {
  const nearest = (axis: "x" | "y") => {
    const size = axis === "x" ? "w" : "h";
    const [first, last] = axis === "x" ? [sides.left, sides.right] : [sides.top, sides.bottom];
    const mine = [...(first ? [r[axis]] : []), ...(last ? [r[axis] + r[size]] : [])];
    let best: { d: number; at: number; o: Rect } | undefined;
    for (const o of others) {
      const [from, to] = [o[axis], o[axis] + o[size]];
      for (const v of mine)
        for (const at of [from, to, from - GAP, to + GAP]) if (Math.abs(at - v) < Math.abs(best?.d ?? near)) best = { d: at - v, at, o };
    }
    return best;
  };
  const [x, y] = [nearest("x"), nearest("y")];
  const now = pulled(r, sides, x?.d ?? 0, y?.d ?? 0);
  const guides: Guide[] = [];
  if (x) guides.push({ axis: "x", at: x.at, from: Math.min(now.y, x.o.y), to: Math.max(now.y + now.h, x.o.y + x.o.h) });
  if (y) guides.push({ axis: "y", at: y.at, from: Math.min(now.x, y.o.x), to: Math.max(now.x + now.w, y.o.x + y.o.w) });
  return { r: now, guides };
}

// ------------------------------------------------------------------ tidying up

interface Block extends Rect { id: string }
/** What differs less than this was meant to be in line, or side by side with one gap. */
const NEARLY = 40;

/** Groups of those whose edges nearly agree, first one first. */
function lines(some: Block[], axis: "x" | "y"): Block[][] {
  const all: Block[][] = [];
  for (const b of [...some].sort((a, b) => a[axis] - b[axis])) {
    const last = all.at(-1);
    if (last && b[axis] - last[0]![axis] <= NEARLY) last.push(b);
    else all.push([b]);
  }
  return all;
}
/**
 * Left edges that nearly agree make a column and top edges a row. Each column and row moves as one: exactly in line, after what
 * comes before it with one gap between them, and nowhere if there is nothing near. Sizes are kept.
 */
function lined(some: Block[]): Block[] {
  const at = new Map(some.map((b) => [b.id, { ...b }]));
  const cols = lines(some, "x");
  // Two in the same row and the same column lie on top of each other: the later one gets a row of its own.
  const rows = lines(some, "y").flatMap((row) => {
    const own: Block[][] = [];
    for (const b of row) {
      const free = own.find((line) => !line.some((o) => cols.some((c) => c.includes(o) && c.includes(b))));
      if (free) free.push(b);
      else own.push([b]);
    }
    return own;
  });
  const overlap = (a: Block, b: Block, axis: "x" | "y", size: "w" | "h") => Math.min(a[axis] + a[size], b[axis] + b[size]) - Math.max(a[axis], b[axis]);
  const settle = (all: Block[][], axis: "x" | "y", size: "w" | "h", faces: (a: Block, b: Block) => boolean) => {
    all.forEach((line, i) => {
      const edges = line.map((b) => b[axis]).sort((a, b) => a - b);
      const now = edges[edges.length >> 1]!;
      const least = Math.max(...all.slice(0, i).flat().flatMap((a) => (line.some((b) => faces(a, b)) ? at.get(a.id)![axis] + a[size] + GAP : [])));
      for (const b of line) at.get(b.id)![axis] = now - least <= NEARLY ? least : now;
    });
  };
  // Side by side are those of one row, and those that share more of their height than of their width. The others are above each other.
  settle(cols, "x", "w", (a, b) => rows.some((row) => row.includes(a) && row.includes(b)) || (overlap(a, b, "y", "h") > 0 && overlap(a, b, "y", "h") >= overlap(a, b, "x", "w")));
  settle(rows, "y", "h", (a, b) => overlap(at.get(a.id)!, at.get(b.id)!, "x", "w") > -GAP);
  return some.map((b) => at.get(b.id)!);
}
const PLACE = "place ";
/** Edges in line and nothing on top of anything, with everything about where it was and as large as it was. Areas are in order inside too. */
export function straighten(free: Free): Free {
  // What has moved may nearly agree with something else, so it goes on until nothing moves. Once or twice is usual.
  for (let i = 0; i < 20; i++) {
    const now = straighter(free);
    if (JSON.stringify(now) === JSON.stringify(free)) break;
    free = now;
  }
  return free;
}
function straighter(free: Free): Free {
  const blocks = (ids: string[]): Block[] => ids.flatMap((id) => (free.at[id] ? [{ ...free.at[id]!, id }] : []));
  // A frame that is nearly around what is in it is so exactly.
  const near = (at: number, to: number, out: 1 | -1) => ((to - at) * out > -NEARLY ? to : at);
  const inner = new Map(free.areas.map((a) => [a.id, lined(blocks(a.has))]));
  const outer = free.areas.map((a): Block => {
    const has = around(inner.get(a.id)!);
    const { x, y, w, h } = has ? grown(has, MARGIN) : a;
    const [left, top] = [near(a.x, x, -1), near(a.y, y, -1)];
    return { ...whole({ ...a, x: left, y: top, w: near(a.x + a.w, x + w, 1) - left, h: near(a.y + a.h, y + h, 1) - top }), id: PLACE + a.id };
  });
  const owned = new Set(free.areas.flatMap((a) => a.has));
  const laid = new Map(lined([...outer, ...blocks(Object.keys(free.at).filter((id) => !owned.has(id)))]).map((b) => [b.id, b]));
  const areas = free.areas.map((a) => {
    const r = laid.get(PLACE + a.id)!;
    const from = outer.find((o) => o.id === r.id)!;
    for (const b of inner.get(a.id)!) laid.set(b.id, { ...b, x: b.x + r.x - from.x, y: b.y + r.y - from.y });
    return { ...a, x: r.x, y: r.y + TAB, w: r.w, h: r.h - TAB };
  });
  return { at: Object.fromEntries(Object.entries(free.at).map(([id, p]) => {
    const { x, y, w, h } = laid.get(id)!;
    return [id, { ...p, x, y, w, h }];
  })), areas };
}
