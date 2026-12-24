import type { Leaf, Node, Sheet } from "../types.ts";

/** A page is a tree of rows and columns. Everything here is pure: a changed tree is a new one, the old is never edited. */

export interface Rect { x: number; y: number; w: number; h: number }
export type Side = "left" | "right" | "top" | "bottom";
/** The smallest comfortable size of a leaf, heading included. */
export type Least = (leaf: Leaf) => [w: number, h: number];

type Branch = Exclude<Node, Leaf>;
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
export const clamp = (v: number, from: number, to: number) => Math.max(from, Math.min(to, v));
const level = (side: Side) => side === "left" || side === "right";

export const shown = (leaf: Leaf): Sheet => leaf.tabs[Math.min(leaf.on, leaf.tabs.length - 1)]!;
export const leaves = (n: Node | null): Leaf[] => (!n ? [] : n.t === "leaf" ? [n] : n.kids.flatMap(leaves));
export const find = (n: Node | null, id: string) => leaves(n).find((l) => l.id === id);

// ------------------------------------------------------------------ changing

/** No branch with one child, no row inside a row, and sizes that make 1. */
export function neat(n: Node | null): Node | null {
  if (!n || n.t === "leaf") return n;
  const kids: Node[] = [];
  const size: number[] = [];
  n.kids.forEach((kid, i) => {
    const k = neat(kid);
    if (!k) return;
    const own = n.size[i]!;
    if (k.t === n.t) {
      kids.push(...k.kids);
      size.push(...k.size.map((s) => own * s));
    } else {
      kids.push(k);
      size.push(own);
    }
  });
  const all = sum(size);
  return kids.length > 1 ? { t: n.t, size: size.map((s) => s / all), kids } : (kids[0] ?? null);
}

/** Every leaf through `change`; null takes it away. */
function each(n: Node | null, change: (leaf: Leaf) => Node | null): Node | null {
  if (!n || n.t === "leaf") return n && change(n);
  const kids = n.kids.map((kid) => each(kid, change));
  return neat({ ...n, size: n.size.filter((_, i) => kids[i]), kids: kids.filter((kid) => kid !== null) });
}

export const without = (n: Node | null, id: string) => each(n, (l) => (l.id === id ? null : l));

/** The room of `target` is divided. Without a target, that of the whole page. */
export function insert(n: Node | null, target: string | null, side: Side, leaf: Node): Node {
  if (!n) return leaf;
  const pair = (x: Node, share: number): Node => {
    const first = side === "left" || side === "top";
    return { t: level(side) ? "row" : "col", size: first ? [share, 1 - share] : [1 - share, share], kids: first ? [leaf, x] : [x, leaf] };
  };
  return target === null ? neat(pair(n, 0.34))! : each(n, (l) => (l.id === target ? pair(l, 0.5) : l))!;
}

/** Two leaves change places. */
export function swap(n: Node, a: string, b: string): Node {
  const [x, y] = [find(n, a), find(n, b)];
  return x && y ? each(n, (l) => (l === x ? y : l === y ? x : l))! : n;
}

/** One sheet, or with null all of them, goes to the leaf `to` and shows there. */
export function join(n: Node, from: string, sheet: string | null, to: string): Node {
  const goes = find(n, from)?.tabs.filter((s) => !sheet || s.id === sheet) ?? [];
  return from === to || !find(n, to) ? n : add(goes.reduce<Node | null>((n, s) => drop(n, s.id), n), to, goes)!;
}
/** More sheets in a leaf. The last of them shows. */
export const add = (n: Node | null, to: string, sheets: Sheet[]) =>
  each(n, (l) => (l.id === to ? { ...l, tabs: [...l.tabs, ...sheets], on: l.tabs.length + sheets.length - 1 } : l));

/** Takes away one sheet, and its leaf if it was alone there. */
export const drop = (n: Node | null, sheet: string) =>
  each(n, (l) => {
    const tabs = l.tabs.filter((s) => s.id !== sheet);
    if (tabs.length === l.tabs.length) return l;
    const on = tabs.indexOf(shown(l));
    return tabs.length ? { ...l, tabs, on: Math.max(0, on) } : null;
  });

/** The same arrangement with ids of its own. */
export const copy = (n: Node, uid: () => string): Node =>
  each(n, (l) => ({ ...l, id: uid(), tabs: l.tabs.map((s) => ({ ...s, id: uid() })) }))!;

/** Where something is let go: on a side of a sheet or, without `id`, of the page; in a sheet's place; or together with it. */
export interface Spot { id?: string; at: Side | "swap" | "with" | "all" }
/** What is held: its tree, the leaf it comes from, and which sheet of that leaf if not all. */
export interface Load { root: Node; from: string | null; sheet: string | null }
/** The page after letting go. */
export function land(n: Node | null, { root, from, sheet }: Load, { id, at }: Spot): Node {
  if (!n || at === "all") return root;
  if (at === "swap") return swap(n, from!, id!);
  if (at === "with") return from ? join(n, from, sheet, id!) : add(n, id!, leaves(root).flatMap((l) => l.tabs))!;
  return insert(sheet ? drop(n, sheet) : from ? without(n, from) : n, id ?? null, at, root);
}

const same = (n: Node[]) => n.map(() => 1 / n.length);
const branch = (t: "row" | "col", kids: Node[], size = same(kids)) => neat({ t, size, kids })!;
/** Ready-made layouts for one or more leaves. */
export const layouts: Record<string, (l: Leaf[]) => Node> = {
  "Side by side": (l) => branch("row", l),
  "One large": ([first, ...rest]) => (rest.length ? branch("row", [first!, branch("col", rest)], [0.62, 0.38]) : first!),
  "Large on top": ([first, ...rest]) => (rest.length ? branch("col", [first!, branch("row", rest)], [0.58, 0.42]) : first!),
  "Even grid": (l) => {
    const across = Math.ceil(Math.sqrt(l.length));
    const rows = Array.from({ length: Math.ceil(l.length / across) }, (_, i) => branch("row", l.slice(i * across, (i + 1) * across)));
    return branch("col", rows);
  },
};
export const even = (n: Node | null): Node | null => (!n || n.t === "leaf" ? n : { ...n, size: same(n.kids), kids: n.kids.map((kid) => even(kid)!) });

/** Everything on the way down to a leaf becomes `by` times as large. */
export function grow(n: Node, id: string, by: number): Node {
  if (n.t === "leaf") return n;
  const at = n.kids.findIndex((kid) => find(kid, id));
  if (at < 0) return n;
  const size = n.size.map((s, i) => (i === at ? s * by : s));
  return { ...n, size: size.map((s) => s / sum(size)), kids: n.kids.map((kid, i) => (i === at ? grow(kid, id, by) : kid)) };
}

// ------------------------------------------------------------------ laying out

export interface Border {
  /** Where the branch is in the tree, and which two of its children the border lies between. */
  path: number[];
  a: number;
  b: number;
  /** All that stand in the same line, and their sizes now. */
  line: { ids: number[]; px: number[] };
  axis: "x" | "y";
  /** Its line in the page, and where the first of the two begins. */
  x: number;
  y: number;
  length: number;
  from: number;
  /** The sizes of the two now, and the least they go down to. */
  px: [number, number];
  min: [number, number];
}
export interface Laid { at: Record<string, Rect>; borders: Border[]; w: number; h: number }

const roomy: Least = () => [260, 200];

/** In proportion, but nobody goes under their least. */
export function share(space: number, size: number[], min: number[]): number[] {
  const out: number[] = [];
  const fixed = new Set<number>();
  for (;;) {
    const free = space - sum([...fixed].map((i) => min[i]!));
    const all = sum(size.filter((_, i) => !fixed.has(i)));
    let more = false;
    size.forEach((s, i) => {
      if (fixed.has(i)) return;
      out[i] = (free * s) / all;
      if (out[i]! < min[i]! - 0.5 && fixed.size < size.length - 1) {
        fixed.add(i);
        out[i] = min[i]!;
        more = true;
      }
    });
    if (!more) return out;
  }
}

/**
 * Rectangles for a page `W` wide and at least `H` high, with a line of one pixel between them. Below a comfortable size
 * rows wrap and the page grows, so nothing is squeezed. A leaf in `shut` is only its heading, `head` high,
 * and then there are no borders, since the lines lie elsewhere than in the page's own tree.
 */
export function layout(root: Node | null, W: number, H: number, comfort: Least = roomy, shut?: { ids: Set<string>; head: number }): Laid {
  const out: Laid = { at: {}, borders: [], w: W, h: H };
  if (!root) return out;
  // Asked once for each leaf, since the answer depends on what is in it.
  const asked = new Map(leaves(root).map((l) => [l, comfort(l)]));
  const least = (l: Leaf) => asked.get(l)!;
  const closed = (n: Node): boolean => !!shut && leaves(n).every((l) => shut.ids.has(l.id));

  const wide = (n: Node): number =>
    n.t === "leaf" ? least(n)[0] : n.t === "row" ? sum(n.kids.map(wide)) + n.kids.length - 1 : Math.max(...n.kids.map(wide));
  /** How a row breaks when the window is narrow. */
  function lines(kids: Node[], w: number) {
    const lines: number[][] = [[]];
    let at = 0;
    kids.forEach((kid, i) => {
      const x = Math.min(w, wide(kid));
      if (at && at + x > w + 0.5) {
        lines.push([]);
        at = 0;
      }
      lines.at(-1)!.push(i);
      at += x + 1;
    });
    return lines;
  }
  const across = (n: Branch, line: number[], w: number) =>
    share(w - line.length + 1, line.map((i) => n.size[i]!), line.map((i) => Math.min(w, wide(n.kids[i]!))));
  const tall = (n: Node, w: number): number => {
    if (n.t === "leaf") return closed(n) ? shut!.head : least(n)[1];
    if (n.t === "col") return sum(n.kids.map((kid) => tall(kid, w))) + n.kids.length - 1;
    return sum(lines(n.kids, w).map((line) => lineTall(n, line, w) + 1)) - 1;
  };
  const lineTall = (n: Branch, line: number[], w: number) => {
    const ws = across(n, line, w);
    return Math.max(...line.map((i, j) => tall(n.kids[i]!, ws[j]!)));
  };
  /** Heights: what is shut takes just its own, unless all of it is. */
  const down = (space: number, size: number[], min: number[], fixed: boolean[]) => {
    if (fixed.every(Boolean)) return min;
    const open = size.flatMap((_, i) => (fixed[i] ? [] : [i]));
    const got = share(space - sum(min.filter((_, i) => fixed[i])), open.map((i) => size[i]!), open.map((i) => min[i]!));
    return min.map((m, i) => (fixed[i] ? m : got[open.indexOf(i)]!));
  };

  function place(n: Node, x: number, y: number, w: number, h: number, path: number[]) {
    if (n.t === "leaf") {
      const [l, t] = [Math.round(x), Math.round(y)];
      out.at[n.id] = { x: l, y: t, w: Math.round(x + w) - l, h: Math.round(y + h) - t };
      return;
    }
    const run = (ids: number[], sizes: number[], min: number[], axis: "x" | "y", x: number, y: number, w: number, h: number) => {
      ids.forEach((i, j) => {
        const s = sizes[j]!;
        const next = ids[j + 1];
        const kid = n.kids[i]!;
        if (axis === "x") place(kid, x, y, s, h, [...path, i]);
        else place(kid, x, y, w, s, [...path, i]);
        if (next !== undefined && !shut)
          out.borders.push({
            path, a: i, b: next, line: { ids, px: sizes }, axis, x: axis === "x" ? x + s : x, y: axis === "x" ? y : y + s, length: axis === "x" ? h : w,
            from: axis === "x" ? x : y, px: [s, sizes[j + 1]!], min: [min[j]!, min[j + 1]!],
          });
        if (axis === "x") x += s + 1;
        else y += s + 1;
      });
    };
    if (n.t === "col") {
      const min = n.kids.map((kid) => tall(kid, w));
      return run(n.kids.map((_, i) => i), down(h - n.kids.length + 1, n.size, min, n.kids.map(closed)), min, "y", x, y, w, h);
    }
    const ls = lines(n.kids, w);
    const min = ls.map((line) => lineTall(n, line, w));
    const hs = down(h - ls.length + 1, ls.map((line) => line.length), min, ls.map((line) => line.every((i) => closed(n.kids[i]!))));
    ls.forEach((line, i) => {
      run(line, across(n, line, w), line.map((i) => Math.min(w, wide(n.kids[i]!))), "x", x, y, w, hs[i]!);
      y += hs[i]! + 1;
    });
  }
  const t = tall(root, W);
  // A page that has to grow anyway gets some air too.
  out.h = t > H + 0.5 ? Math.round(shut?.ids.size ? t : Math.max(H, t * 1.18)) : H;
  place(root, 0, 0, W, out.h, []);
  return out;
}

/** What is shut lies in a line of headings above the rest of its row, so its width goes to the others too. */
export function aside(n: Node, shut: Set<string>): Node {
  if (n.t === "leaf") return n;
  const kids = n.kids.map((kid) => aside(kid, shut));
  const [closed, open]: [Node[], Node[]] = [[], []];
  kids.forEach((kid) => (leaves(kid).every((l) => shut.has(l.id)) ? closed : open).push(kid));
  if (n.t === "col" || !closed.length || !open.length) return { ...n, kids };
  const size = n.size.filter((_, i) => open.includes(kids[i]!));
  const row = (some: Node[], size?: number[]): Node => (some.length > 1 ? branch("row", some, size) : some[0]!);
  return { t: "col", size: [0.5, 0.5], kids: [row(closed.flatMap(leaves)), row(open, size)] };
}

const edit = (n: Node, path: number[], change: (n: Branch) => Node): Node => {
  if (n.t === "leaf") return n;
  const [at, ...rest] = path;
  return at === undefined ? change(n) : { ...n, kids: n.kids.map((kid, i) => (i === at ? edit(kid, rest, change) : kid)) };
};
/** The border moved, so that the first of its two sides is `first` pixels. The others in the line stay as they are seen. */
export const setBorder = (root: Node, b: Border, first: number): Node =>
  edit(root, b.path, (n) => {
    const both = b.px[0] + b.px[1];
    const to = clamp(first, Math.min(b.min[0], both / 2), both - Math.min(b.min[1], both / 2));
    // What is seen may be larger than its share, when somebody would else be smaller than their least.
    const share = sum(b.line.ids.map((i) => n.size[i]!)) / sum(b.line.px);
    const size = [...n.size];
    b.line.ids.forEach((i, j) => (size[i] = share * (i === b.a ? to : i === b.b ? both - to : b.line.px[j]!)));
    return { ...n, size };
  });
/** The border on a side of a leaf, the one after it first, and which way pulling it makes the leaf larger. */
export function borderOf(root: Node, borders: Border[], id: string, axis: "x" | "y") {
  for (const [kid, way] of [["a", 1], ["b", -1]] as const)
    for (const b of borders.filter((b) => b.axis === axis).reverse()) {
      const n = b.path.reduce<Node>((n, i) => (n as Branch).kids[i]!, root) as Branch;
      if (find(n.kids[b[kid]]!, id)) return { b, way };
    }
}

/** Puts a leaf where everybody is left most comfortable, preferably beside `near`. */
export function bestSpot(n: Node | null, leaf: Node, [w, h]: [w: number, h: number], near?: string, least?: Least): Node {
  let best: Node = leaf;
  let top = -Infinity;
  for (const x of leaves(n))
    for (const side of ["right", "bottom"] as const) {
      const tree = insert(n, x.id, side, leaf);
      const laid = layout(tree, w, h, least);
      const comfort = sum(Object.values(laid.at).map((r) => Math.min(1, r.w / 460) * Math.min(1, r.h / 340)));
      const score = comfort - (laid.h > h ? 1 : 0) + (x.id === near ? 0.3 : 0);
      if (score > top + 0.001) [top, best] = [score, tree];
    }
  return best;
}

// ------------------------------------------------------------------ moving with the keyboard

/** The nearest on that side of what lies at `id`. */
export function next(at: Record<string, Rect>, id: string, side: Side): string | undefined {
  const a = at[id];
  if (!a) return;
  const gap = (r: Rect) => ({ left: a.x - r.x - r.w, right: r.x - a.x - a.w, top: a.y - r.y - r.h, bottom: r.y - a.y - a.h })[side];
  const over = (r: Rect) =>
    level(side) ? Math.min(a.y + a.h, r.y + r.h) - Math.max(a.y, r.y) : Math.min(a.x + a.w, r.x + r.w) - Math.max(a.x, r.x);
  return Object.entries(at)
    .filter(([key, r]) => key !== id && gap(r) >= -2 && over(r) > 8)
    .sort(([, r], [, q]) => gap(r) - gap(q) || over(q) - over(r))[0]?.[0];
}
/** Who lies beside whom, without the sizes. */
export const shape = (n: Node | null): string => (!n ? "" : n.t === "leaf" ? n.id : `${n.t}(${n.kids.map(shape)})`);
/** One step past the neighbour on that side, or out along the page's edge. null: it is there already. */
export function step(root: Node, at: Record<string, Rect>, id: string, side: Side): Node | null {
  const leaf = find(root, id);
  const rest = without(root, id);
  if (!leaf || !rest) return null;
  const to = next(at, id, side);
  const kin = (n: Node): boolean => n.t !== "leaf" && ((n.t === (level(side) ? "row" : "col") && [id, to].every((x) => n.kids.some((k) => k.t === "leaf" && k.id === x))) || n.kids.some(kin));
  const back = ({ left: "right", right: "left", top: "bottom", bottom: "top" } as const)[side];
  let moved: Node;
  if (!to) moved = insert(rest, null, side, leaf);
  else if (kin(root)) moved = swap(root, id, to);
  else if (level(side)) moved = insert(rest, to, at[to]!.h > at[id]!.h * 1.3 ? back : "bottom", leaf);
  else moved = insert(rest, to, at[to]!.w > at[id]!.w * 1.3 ? back : "right", leaf);
  return shape(moved) === shape(root) ? null : moved;
}

/** The tree as parts of whatever box it is drawn in, from 0 to 1, for a small picture of it. */
export function boxes(n: Node | null, x = 0, y = 0, w = 1, h = 1): [Leaf, Rect][] {
  if (!n) return [];
  if (n.t === "leaf") return [[n, { x, y, w, h }]];
  let at = 0;
  return n.kids.flatMap((kid, i) => {
    const from = at;
    const size = n.size[i]!;
    at += size;
    return n.t === "row" ? boxes(kid, x + from * w, y, size * w, h) : boxes(kid, x, y + from * h, w, size * h);
  });
}
