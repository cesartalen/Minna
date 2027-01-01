/**
 * Where a place in a text is after a change. What the editor itself did is known, letter by letter. What came from
 * outside is compared word by word, and a place that is in doubt is gone rather than guessed at.
 * A text is its lines here: paragraphs, and the cells of tables. Places are counted as if each ended in a line break.
 */
import { hunks } from "./versions.ts";

/** At `at`, `del` letters gave way to `ins` new ones. `line`: whole lines, so what stood there is after them. */
export interface Splice { at: number; del: number; ins: number; line?: boolean }
export interface Moved { n: number; o: number; gone: boolean }
type Move = (n: number, o: number, after?: boolean) => Moved;

const words = new Intl.Segmenter(undefined, { granularity: "word" });
const signs = new Intl.Segmenter();
/** Line by line, since each piece holds a copy of all that was given: 100 KB at once took ten seconds and gigabytes. */
const parts = (by: Intl.Segmenter, s: string) => s.split(/(?<=\n)/).flatMap((line) => Array.from(by.segment(line), (x) => x.segment));
/** Never inside what is seen as one sign, such as a flag, or a letter with its accent: the end of it, or its beginning. */
export function whole(s: string, o: number, early = false) {
  if (o <= 0 || o >= s.length || !/[^\0-\u02ff]/.test(s.slice(o - 1, o + 1))) return o;
  const { index, segment } = signs.segment(s).containing(o)!;
  return index === o || early ? index : index + segment.length;
}

const joined = (lines: string[]) => lines.map((t) => `${t}\n`).join("");
/** The same change the other way. */
export function back(how: Splice[]) {
  let by = 0;
  return how.map(({ at, del, ins }) => {
    const other = { at: at + by, del: ins, ins: del };
    by += ins - del;
    return other;
  });
}
/** Two changes after each other as one. */
export function both(a: Splice[], b: Splice[]): Splice[] {
  if (!a.length || !b.length) return a.length ? a : b;
  const by = (some: Splice[]) => some.reduce((n, x) => n + x.ins - x.del, 0);
  const at = Math.min(a[0]!.at, b[0]!.at);
  const last = b.at(-1)!;
  const end = Math.max(a.at(-1)!.at + a.at(-1)!.del + by(a), last.at + last.del);
  return [{ at, del: end - by(a) - at, ins: end + by(b) - at }];
}
/** Whether this is all that was done. */
export function explains(how: Splice[], old: string[], now: string[]) {
  const [a, b] = [joined(old), joined(now)];
  let [from, to] = [0, 0];
  for (const { at, del, ins } of [...how, { at: a.length, del: 0, ins: 0 }]) {
    if (at < from || a.slice(from, at) !== b.slice(to, to + at - from)) return false;
    to += at - from + ins;
    from = at + del;
  }
  return to === b.length;
}

const WORD = /[\p{L}\p{N}\p{M}]/u;
/** `typing`: letters that go on with the word before a place are in front of it, so that nothing comes into that word. */
export function mover(old: string[], now: string[], how: Splice[] | null, typing = false, paired = false): Move {
  const find = how ? known(old, now, how, typing) : compared(old, now, paired);
  return (n, o, after = false) => {
    const to = find(Math.max(0, n), o, after);
    const t = now[to.n];
    return t === undefined ? { n: Math.max(0, now.length - 1), o: now.at(-1)?.length ?? 0, gone: true } : { ...to, o: whole(t, Math.min(to.o, t.length)) };
  };
}
function known(old: string[], now: string[], how: Splice[], typing: boolean): Move {
  const text = joined(now);
  const at = (x: number, gone: boolean): Moved => {
    let n = 0;
    while (n < now.length - 1 && x > now[n]!.length) x -= now[n++]!.length + 1;
    return { n, o: x, gone };
  };
  return (n, o, after) => {
    const line = old[n] ?? "";
    const start = old.slice(0, n).reduce((sum, t) => sum + t.length + 1, 0);
    const x = start + o;
    let by = 0;
    for (const { at: from, del, ins, line: lines } of how) {
      const to = from + del;
      if (from > x) break;
      // The whole line went, or it was empty and became part of the one before.
      if (del && from <= start && to >= start + Math.max(1, line.length)) return at(from + by, true);
      if (del && !line && to === x) return at(from + by + ins, true);
      if (x > to || (del && x === to)) by += ins - del;
      else if (x > from) return at(from + by + Math.min(x - from, ins), true);
      else if (!del && (after || lines || (typing && WORD.test(text[from + by - 1] ?? "") && WORD.test(String.fromCodePoint(text.codePointAt(from + by) ?? 32))))) by += ins;
      else break;
    }
    return at(x + by, false);
  };
}
/** Which of `a` is which of `b`. Read from the front, or from the back, which differs where the same stands more than once. */
function matches(a: string[], b: string[], fromBack: boolean) {
  const out = new Map<number, number>();
  const [x, y] = fromBack ? [a.toReversed(), b.toReversed()] : [a, b];
  let [i, j] = [0, 0];
  for (const h of [...hunks(x, y), { from: x.length, to: x.length, at: y.length, put: [] }]) {
    while (i < h.from) out.set(fromBack ? a.length - 1 - i++ : i++, fromBack ? b.length - 1 - j++ : j++);
    i = h.to;
    j = h.at + h.put.length;
  }
  return out;
}
function compared(old: string[], now: string[], paired: boolean): Move {
  const ways = [false, true].map((fromBack) => {
    if (!paired) return matches(old, now, fromBack);
    return new Map(old.flatMap((t, n) => (t === now[n] ? [[n, n] as const] : [])));
  });
  const cache = new Map<string, ReturnType<typeof reader>>();
  const read = (a: string, b: string) => cache.get(`${a}\0${b}`) ?? cache.set(`${a}\0${b}`, reader(a, b)).get(`${a}\0${b}`)!;
  return (n, o, after) => {
    const found = ways.map((way): Moved => {
      const same = way.get(n);
      if (same !== undefined) return { n: same, o, gone: false };
      // The lines between those that stand on both sides.
      let [from, to] = [n, n + 1];
      while (from > 0 && !way.has(from - 1)) from--;
      while (to < old.length && !way.has(to)) to++;
      let [a, b] = [from ? way.get(from - 1)! + 1 : 0, to < old.length ? way.get(to)! : now.length];
      if (paired || to - from === b - a) [from, to, a, b] = [n, n + 1, paired ? n : a + n - from, (paired ? n : a + n - from) + 1];
      const got = read(old.slice(from, to).join("\n"), now.slice(a, b).join("\n"))(old.slice(from, n).reduce((sum, t) => sum + t.length + 1, 0) + o, after!);
      let [k, x] = [a, got.at];
      while (k < b - 1 && x > now[k]!.length) x -= now[k++]!.length + 1;
      return b > a ? { n: k, o: x, gone: got.gone } : { n: Math.max(0, a - 1), o: a ? now[a - 1]!.length : 0, gone: true };
    });
    const [one, other] = found as [Moved, Moved];
    return { ...one, gone: one.gone || other.gone || one.n !== other.n || one.o !== other.o };
  };
}
/** Which lines may be one or another of those in `now`, since the same stands more than once. */
export function doubtful(old: string[], now: string[]) {
  const [one, other] = [matches(old, now, false), matches(old, now, true)];
  return old.flatMap((_, n) => (one.has(n) && one.get(n) !== other.get(n) ? [n] : []));
}
/** Follows a place from one text to another by the words beside it. */
function reader(a: string, b: string) {
  const [x, y] = [parts(words, a), parts(words, b)];
  const begins = (some: string[]) => {
    let n = 0;
    return [0, ...some.map((t) => (n += t.length))];
  };
  const [at, to] = [begins(x), begins(y)];
  const blank = (k: number) => !/\S/.test(x[k]!);
  const ways = [false, true].map((fromBack) => matches(x, y, fromBack));
  /** The word on one side of token `k`, or beyond the space there, stands and is still just there. */
  const stands = (way: Map<number, number>, k: number, by: 1 | -1) => {
    if (!x[k] || x[k] === "\n" || !way.has(k)) return false;
    return !blank(k) || (!!x[k + by] && x[k + by] !== "\n" && way.get(k + by) === way.get(k)! + by);
  };
  return (o: number, after: boolean) => {
    let k = at.findLastIndex((from) => from <= o);
    const inside = at[k] !== o;
    const found = ways.map((way) => {
      if (inside) {
        const same = way.get(k);
        if (same !== undefined) return to[same]! + o - at[k]!;
        // One word that became another: its beginning and its end may still be there.
        const near = [way.get(k - 1) ?? (k ? NaN : -1), way.get(k + 1) ?? (k + 1 < x.length ? NaN : y.length)] as const;
        if (near[1] - near[0] !== 2) return null;
        const j = near[0] + 1;
        const [s, t] = [parts(signs, x[k]!), parts(signs, y[j]!)];
        const n = parts(signs, x[k]!.slice(0, o - at[k]!)).length;
        let [head, tail] = [0, 0];
        while (head < s.length && s[head] === t[head]) head++;
        while (tail < s.length && tail < t.length && s.at(-1 - tail) === t.at(-1 - tail)) tail++;
        const some = [...(n <= head ? [n] : []), ...(s.length - n <= tail ? [t.length - (s.length - n)] : [])];
        return some.length && some.every((m) => m === some[0]) ? to[j]! + t.slice(0, some[0]).join("").length : null;
      }
      const left = stands(way, k - 1, -1) ? to[way.get(k - 1)! + 1]! : null;
      const right = stands(way, k, 1) ? to[way.get(k)!]! : null;
      return after ? (right ?? left) : (left ?? right);
    });
    const [one, other] = found;
    const sure = one !== null && one === other;
    if (sure) return { at: one!, gone: false };
    // As near as can be told, for a caret.
    let head = 0;
    while (head < o && a[head] === b[head]) head++;
    return { at: one ?? other ?? (head === o ? o : Math.max(0, Math.min(b.length, Math.max(head, b.length - (a.length - o))))), gone: true };
  };
}
