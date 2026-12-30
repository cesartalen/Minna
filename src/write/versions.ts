/** Two versions of one text: what differs, and both put together. */
import { parse, source, stringify, type Block } from "./md.ts";

/** `put` stands where a[from..to) was. `at` is where `put` is in b. */
interface Hunk { from: number; to: number; at: number; put: string[] }
/** What is there once on both sides, and in the same order: the longest such row. It splits what is too long to compare whole. */
function anchors(a: string[], b: string[]) {
  const once = (all: string[]) => {
    const at = new Map<string, number>();
    all.forEach((x, i) => at.set(x, at.has(x) ? -1 : i));
    return at;
  };
  const [inA, inB] = [once(a), once(b)];
  type Link = { i: number; j: number; before?: Link };
  const ends: Link[] = []; // the last of the best row of each length
  for (const [x, i] of inA) {
    const j = inB.get(x) ?? -1;
    if (i < 0 || j < 0) continue;
    let [low, high] = [0, ends.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (ends[mid]!.j < j) low = mid + 1;
      else high = mid;
    }
    ends[low] = { i, j, before: ends[low - 1] };
  }
  const out: [number, number][] = [];
  for (let link = ends.at(-1); link; link = link.before) out.push([link.i, link.j]);
  return out.reverse();
}
export function hunks(a: string[], b: string[]): Hunk[] {
  let s = 0;
  let e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  if (!x.length && !y.length) return [];
  if (x.length * y.length > 4e6) {
    const same = anchors(x, y);
    if (!same.length) return [{ from: s, to: s + x.length, at: s, put: y }];
    let [i, j] = [s, s];
    return [...same, [x.length, y.length] as const].flatMap(([p, q]) => {
      const [f, g] = [i, j];
      [i, j] = [s + p + 1, s + q + 1];
      return hunks(a.slice(f, s + p), b.slice(g, s + q)).map((h) => ({ ...h, from: h.from + f, to: h.to + f, at: h.at + g }));
    });
  }
  // The longest common sequence.
  const len = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) len[i]![j] = x[i] === y[j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  const out: Hunk[] = [];
  const equal = (i: number, j: number) => i < x.length && j < y.length && x[i] === y[j];
  for (let i = 0, j = 0; i < x.length || j < y.length; ) {
    if (equal(i, j)) {
      i++;
      j++;
      continue;
    }
    const [f, g] = [i, j];
    while ((i < x.length || j < y.length) && !equal(i, j)) if (j >= y.length || (i < x.length && len[i + 1]![j]! >= len[i]![j + 1]!)) i++;
      else j++;
    out.push({ from: s + f, to: s + i, at: s + g, put: y.slice(g, j) });
  }
  return out;
}
/** The same number of blocks on both sides: each is a change of its own. */
const each = (h: Hunk): Hunk[] => (h.to - h.from === h.put.length ? h.put.map((put, i) => ({ from: h.from + i, to: h.from + i + 1, at: h.at + i, put: [put] })) : [h]);

export const differences = (a: string[], b: string[]) => hunks(a, b).flatMap(each);

/** Which blocks in `a` are the same as, or an edited version of, a block in `b`. */
export function pairs(a: string[], b: string[]) {
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  for (const h of [...hunks(a, b), { from: a.length, to: a.length, at: b.length, put: [] }]) {
    while (i < h.from) out.push([i++, j++]);
    if (h.to - h.from === h.put.length) while (i < h.to) out.push([i++, j++]);
    i = h.to;
    j = h.at + h.put.length;
  }
  return out;
}

/** The same paragraph, changed on both sides. "" if it was taken away. `at`: which block `mine` is, or -1. */
export interface Clash { mine: string; theirs: string; at: number }
/**
 * Puts what others did since `base` into `mine`, by whole blocks. Where both changed the same block mine stays, and the
 * other version is in the answer.
 */
export function merge(base: string, mine: string, theirs: string): { text: string; clashes: Clash[] } {
  if (mine === base || mine === theirs) return { text: theirs, clashes: [] };
  if (theirs === base) return { text: mine, clashes: [] };
  const [was, file, other] = [parse(base).blocks.map(source), parse(mine), parse(theirs)];
  const A = differences(was, file.blocks.map(source));
  const others = other.blocks.map(source);
  const swaps: [from: number, count: number, put: Block[]][] = [];
  const found: { hit: Hunk; block: Block | undefined; theirs: string }[] = [];
  const crosses = (a: Hunk, h: Hunk) =>
    (a.from < h.to && h.from < a.to) || (a.from === h.from && a.to === h.to) || (a.from === a.to && a.from > h.from && a.from < h.to) || (h.from === h.to && h.from > a.from && h.from < a.to);
  for (const h of differences(was, others)) {
    const hit = A.find((a) => crosses(a, h));
    const shift = A.filter((a) => a.to <= h.from && a !== hit).reduce((n, a) => n + a.put.length - (a.to - a.from), 0);
    const put = other.blocks.slice(h.at, h.at + h.put.length);
    if (!hit) swaps.push([h.from + shift, h.to - h.from, put]);
    else if (hit.put.join("\0") !== h.put.join("\0")) found.push({ hit, block: hit.put.length ? file.blocks[hit.at] : undefined, theirs: stringify({ front: "", blocks: put, end: "", eol: other.eol }) });
  }
  // Last first, so that earlier places hold.
  for (const [from, count, put] of swaps.reverse()) file.blocks.splice(from, count, ...put);
  const clashes = found.map(({ hit, block, theirs }) => ({ mine: hit.put.join("\n\n"), theirs, at: block ? file.blocks.indexOf(block) : -1 }));
  for (const [i, j] of pairs(file.blocks.map(source), others)) file.blocks[i] = { ...file.blocks[i]!, sep: other.blocks[j]!.sep };
  return { text: stringify({ ...file, front: other.front, end: other.end, eol: other.eol }), clashes };
}

/** How many words only one of two texts has, wherever they are. */
export function apart(a: string, b: string) {
  const count = new Map<string, number>();
  for (const [text, by] of [[a, 1], [b, -1]] as const) for (const word of text.match(/\S+/g) ?? []) count.set(word, (count.get(word) ?? 0) + by);
  return [...count.values()].reduce((n, x) => n + Math.abs(x), 0);
}
/** Every paragraph in `mine` that is not in `theirs`, to be asked about. */
export function lacking(mine: string, theirs: string): Clash[] {
  const [a, b] = [theirs, mine].map((t) => parse(t).blocks.map(source)) as [string[], string[]];
  return differences(a, b).flatMap((h) => h.put.map((mine, i) => ({ mine, theirs: i ? "" : a.slice(h.from, h.to).join("\n\n"), at: h.at + i })));
}
