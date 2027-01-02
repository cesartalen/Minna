import type { Day, Note } from "../types.ts";

/** What the forms say about a note, made from its text and nothing else. */

const SENTENCE = /(?<=[.?!…])\s+/;
const first = (n: Note) => n.start.split(SENTENCE)[0]!;
/** One line about a note. */
export const said = (n: Note) => soft(n.gist || first(n));
/** What there is to say when that line has room below it: whole sentences only, since `start` ends in the middle of one. */
export function more(n: Note) {
  const all = n.start.split(SENTENCE);
  if (n.start.length >= 198 && !/[.?!…]$/.test(n.start)) all.pop();
  return soft((n.gist ? all : all.slice(1)).join(" "));
}

/** The paragraphs of a text to be read: no front matter, title, questions, pictures or marks. */
export function prose(text: string): string[] {
  const blocks = text.replace(/^---\r?\n[^]*?\n---\r?\n/, "").split(/\r?\n\s*\r?\n/);
  return blocks.flatMap((block) => {
    const lines = block.split(/\r?\n/).filter((line) => !/^\s*(#|Q: |A: |!\[|```|\||-{3,}\s*$)| :: /.test(line));
    // A list keeps its lines, other lines belong together.
    const list = lines.some((line) => /^\s*([-*+]|\d+\.) /.test(line));
    const plain = lines.map((line) => bare(line.replace(/^\s*([-*+>] (\[.\] )?)?/, "").trim())).filter(Boolean);
    return (list ? plain : plain.length ? [plain.join(" ")] : []).map((p) => soft(p));
  });
}
/** What a note tells besides its title, which is its first line when it has no heading. */
export function told(n: Note, text = "") {
  const all = prose(text);
  const title = soft(n.title);
  if (n.untitled && all[0]?.startsWith(title)) all[0] = all[0].slice(title.length).trim();
  return all.filter(Boolean);
}
/** A line without marks for links and weight. */
const bare = (line: string) =>
  line
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, (_, name: string) => name.split("/").pop()!)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)(.+?)\1/g, "$2")
    .replace(/(^|\W)[*_](\S[^*_]*)[*_](?=\W|$)/g, "$1$2");

/** As many whole paragraphs as fit in a number of words, at least one. */
export function opening(paragraphs: string[], words: number) {
  let left = words;
  const some = paragraphs.filter((p, i) => (left -= p.split(" ").length) >= 0 || !i);
  return { some, all: some.length === paragraphs.length };
}

export interface Line { who: string; text: string; me: boolean }
/** Conversations: quotations where every line begins with a name in bold. By the heading above them. */
export function talks(text: string): Record<string, Line[]> {
  const found: Record<string, Line[]> = {};
  let when = "";
  for (const line of text.split(/\r?\n/)) {
    when = /^##+ +(.+)/.exec(line)?.[1]?.trim() ?? when;
    const [, who, words] = /^> *\*\*([^*:]+):?\*\*:? *(.+)/.exec(line) ?? [];
    if (who && words) (found[when] ??= []).push({ who, text: words, me: /^(you|me|i)$/i.test(who) });
  }
  return found;
}

const VOWEL = "aeiouyàáâãäåæèéêëìíîïòóôõöøœùúûüýаеёиоуыэюяіїєαεηιουωάέήίόύώ";
/** Up to a vowel, or two consonants that belong together, before the next one. */
const SYLLABLE = new RegExp(`[^${VOWEL}]*[${VOWEL}]+(?:[^${VOWEL}]*$|[^${VOWEL}]*?(?=(?:sch[lr]?|ck|[cpst]h[lr]?|[bcdfgkptv][lr]|[^${VOWEL}])[${VOWEL}]))`, "giu");
/** Words with more letters than this can be broken between syllables, with a hyphen and never with less than three letters alone. */
export const soft = (text: string, letters = 15) =>
  text.replace(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]{8,}/gu, (word) =>
    word.length > letters ? (word.match(SYLLABLE) ?? [word]).reduce((done, next, i, all) => done + (/(^|\u00AD).{1,2}$/.test(done) || (i === all.length - 1 && next.length < 3) ? "" : "\u00AD") + next) : word,
  );
/** A class for headlines: "tall" for letters that need more room above and below than ours, "high" for a capital with something on it. */
export const reach = (text: string) => (/[\u0590-\u109F\u1100-\u11FF\u2E80-\uFFEF]/.test(text) ? "tall" : /\p{Lu}\p{M}/u.test(text.normalize("NFD")) ? "high" : undefined);

/** The story to lead with: the newest that has enough to say, or a picture. If none has, the one that says most. */
export function lead(newestFirst: Note[]): Note | undefined {
  const some = newestFirst.slice(0, 6);
  const weight = (n: Note) => n.words - n.title.split(" ").length + (n.picture ? 200 : 0);
  const most = (list: Note[]) => list.reduce<Note | undefined>((a, b) => (a && weight(a) >= weight(b) ? a : b), undefined);
  const able = some.filter((n) => weight(n) >= 32);
  return able.length ? most(able.filter((n) => n.date === able[0]!.date)) : most(some);
}

/** Headlines get smaller the longer they are, from a number of letters on. Short ones may be larger, up to `most`. */
export const tight = (text: string, letters: number, most = 1) => Math.min(most, Math.sqrt(letters / text.length));

export const month = (day: Day) => day.slice(0, 7);
export function group<T>(list: T[], by: (x: T) => string): [name: string, list: T[]][] {
  const groups = new Map<string, T[]>();
  for (const x of list) {
    const name = by(x);
    const had = groups.get(name);
    if (had) had.push(x);
    else groups.set(name, [x]);
  }
  return [...groups];
}
export const pieces = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** How far into its year a day is, in percent. */
export const into = (day: Day) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return ((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 864e5 / (y % 4 ? 365 : 366)) * 100;
};
export const daysBetween = (a: Day, b: Day) => Math.round(Math.abs(Date.parse(a) - Date.parse(b)) / 864e5);

export interface Mark { note: Note; left: number; width: number; label: "" | "start" | "end" }
/** Landmarks in one year. A name is left out where it would run into another. */
export function marks(landmarks: Note[], year: string, today: Day, width: number): Mark[] {
  let free = 0;
  const px = (percent: number) => (percent / 100) * width;
  return landmarks.flatMap((note) => {
    const from = note.span!.from > `${year}-01-01` ? note.span!.from : `${year}-01-01`;
    const end = note.span!.to ?? today;
    const to = end < `${year}-12-31` ? end : `${year}-12-31`;
    if (from.slice(0, 4) !== year || to < from) return [];
    const [left, right] = [into(from), into(to)];
    const long = note.title.length * 7.8 + 12;
    const start = px(left) + long <= width;
    const [a, b] = start ? [px(left), px(left) + long] : [px(right) - long, px(right)];
    const label = a < free ? "" : start ? "start" : "end";
    if (label) free = b;
    return [{ note, left, width: Math.max(right - left, 0.4), label } satisfies Mark];
  });
}
/** The letter a word is found under: without its accent, and in Korean the first part of the sign. */
export function letter(term: string) {
  const [first = "#"] = /[\p{L}\p{N}]/u.exec(term.normalize("NFC"))?.[0].normalize("NFD").toUpperCase() ?? "";
  return "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"[first.charCodeAt(0) - 0x1100] ?? first;
}
/** By letter first, so that a word that begins with a picture stands among the others. */
export function alphabetical<T>(list: T[], term: (x: T) => string): [letter: string, list: T[]][] {
  const order = new Intl.Collator(undefined, { sensitivity: "base", ignorePunctuation: true });
  const found = list.map((x) => ({ x, by: term(x).replace(/^[^\p{L}\p{N}]+/u, ""), under: letter(term(x)) }));
  found.sort((a, b) => order.compare(a.under, b.under) || order.compare(a.by, b.by));
  return group(found, (f) => f.under).map(([c, some]) => [c, some.map((f) => f.x)]);
}
