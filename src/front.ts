import type { Json } from "./core.ts";

/** A number, true, false or null, if these letters are one. 007 is a text, and so is a whole number with more digits than can be kept. */
function typed(s: string): string | number | boolean | null {
  if (/^(true|True|TRUE|false|False|FALSE)$/.test(s)) return /^t/i.test(s);
  if (/^(null|Null|NULL|~)$/.test(s)) return null;
  const n = /^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/.test(s) ? Number(s) : NaN;
  return Number.isFinite(n) && (Math.abs(n) <= Number.MAX_SAFE_INTEGER || /\D/.test(s.slice(1))) ? n : s;
}
/** What others take for a number. */
const NUMBER = /^[-+]?(\d+|0x[\da-f]+|0o[0-7]+|(\d+\.\d*|\.\d+|\d+(?=e))(e[-+]?\d+)?|\.inf|\.nan)$/i;

/** In quotes only when it would be read as something else without them, by Minna or by other programs that read YAML. `deep`: in several
 *  levels, where a text keeps its lines too. */
function quoted(value: unknown, listed = false, deep = false): string {
  if (deep && typeof value === "string" && /[\p{Cc}\u2028\u2029]/u.test(value)) return JSON.stringify(value).replace(/[\x7f-\x9f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const s = String(value).replace(/\s*[\r\n]\s*/g, " ");
  if (s && (typeof value !== "string" || (typed(s) === s && !NUMBER.test(s))) && s === s.trim() && !/^[-?:]( |$)|^[[\]{}&*!|>%@`"'#,]|: |:$| #|\t/.test(s) && !(listed && /[,[\]{}]|\? /.test(s))) return s;
  return s.includes("'") && !/["\\]/.test(s) ? `"${s}"` : `'${s.replaceAll("'", "''")}'`;
}

const plain = (x: Json): x is string | number | boolean | null => x === null || typeof x !== "object";
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_ -]*$/u;
/** What comes after the name, or after the "-" of a list. */
function written(value: Json, room: string, top = false): string {
  if (plain(value)) return ` ${quoted(value, false, !top)}`;
  if (Array.isArray(value)) {
    if (value.every(plain)) return ` [${value.map((v) => quoted(v, true, !top)).join(", ")}]`;
    return value.map((v) => `\n${room}-${under(written(v, `${room}  `), room)}`).join("");
  }
  const all = Object.entries(value);
  return all.length ? all.map(([k, v]) => `\n${room}${NAME.test(k) && k === k.trim() && typed(k) === k && !NUMBER.test(k) ? k : JSON.stringify(k)}:${written(v, `${room}  `)}`).join("") : " {}";
}
/** The first line of what lies in a list stands beside its "-". */
const under = (text: string, room: string) => (text.startsWith("\n") ? ` ${text.slice(room.length + 3)}` : text);

const FRONT = /^(\ufeff?)(---[ \t]*\r?\n)((?:[^]*?\r?\n)??)(---[ \t]*(?:\r?\n|$))/;

/** The text of a note with this in its front matter, and every other byte as it was. null, undefined: without it. A function gets what is
 *  there, as `read` gives it. */
export function set(text: string, key: string, value: Json | undefined | ((now: any) => Json | undefined)): string {
  if (typeof value === "function") {
    const now = read(text)[key.toLowerCase()];
    const was = JSON.stringify(now); // it may change what it is given
    value = value(now);
    if (JSON.stringify(value) === was) return text;
  }
  // Only what JSON has: no dates, holes or functions.
  value = value == null ? null : (JSON.parse(JSON.stringify(value) ?? "null") as Json);
  if (!NAME.test(key) || key !== key.trim()) throw { code: "name", message: `“${key}” cannot be a name in front matter` };
  const [all = "", mark = "", first, inside = "", last] = FRONT.exec(text) ?? [];
  const end = /\r?\n/.exec(text)?.[0] ?? "\n";
  const line = value === null ? null : `:${written(value, "  ", true)}`.replaceAll("\n", end);
  if (!first) {
    const [bom] = /^\ufeff?/.exec(text)!;
    return line === null ? text : `${bom}---${end}${key}${line}${end}---${end}${text.slice(bom.length)}`;
  }
  let there = false;
  // In any letters, in quotes or not, with all the lines that belong to it, and each time it is there.
  const now = inside.replace(new RegExp(`^(?:(${key})|(["'])${key}\\2)[ \\t]*:[^\\r\\n]*((?:(?:\\r?\\n[ \\t]*)*\\r?\\n(?:[ \\t]+\\S|-(?=[ \\t\\r\\n]))[^\\r\\n]*)*)(\\r?\\n)`, "gimu"), (_, own, _quote, _more, nl) => {
    if (line === null || there) return (there = true) && "";
    there = true;
    return `${own ?? key}${line}${nl}`;
  });
  const rest = text.slice(all.length);
  if (there) return now || line !== null ? mark + first + now + last + rest : mark + rest;
  return line === null ? text : `${mark}${first}${inside}${key}${line}${end}${last}${rest}`;
}

// ------------------------------------------------------------------ and back

const QUOTED = `"(?:[^"\\\\]|\\\\.)*"|'(?:[^']|'')*'`;
const KEY = new RegExp(`^((?:${QUOTED})[ \\t]*|[^\\s"'\\[\\]{},#&*!|>%@\`].*?):(?=[ \\t]|$)(.*)$`);
const SCALAR = new RegExp(QUOTED, "y");
/** `[[a]]`: a link, as Minna writes it, and no list in a list. */
const LINK = /\[\[(?!["'\]])[^[\]]*\]\]/y;
const wrong = (): never => {
  throw new Error("not read");
};
const room = (line: string) => line.length - line.trimStart().length;
const isItem = (line: string) => /^[ \t]*-([ \t]|$)/.test(line);
const SIGNS: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v", N: "\x85", _: "\xa0", L: "\u2028", P: "\u2029" };
const bare = (s: string) =>
  s[0] === "'" ? s.slice(1, -1).replaceAll("''", "'") : s.slice(1, -1).replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|(.))/gi, (_, x, u, U, one) => (one ? (SIGNS[one] ?? one) : String.fromCodePoint(parseInt(x ?? u ?? U, 16))));
/** Without " # a comment". */
const said = (s: string) => s.replace(/(^|[ \t])#.*$/, "").trim();
const from = (pairs: [string, Json][]) => Object.fromEntries(pairs) as { [key: string]: Json };

/** `[a, {b: c}]`, all of it. */
function flow(s: string): Json {
  let i = 0;
  const skip = () => { while (/\s/.test(s[i] ?? "")) i++; };
  const match = (what: RegExp) => {
    what.lastIndex = i;
    const found = what.exec(s)?.[0];
    if (found) i += found.length;
    return found;
  };
  const one = (named: boolean): Json => {
    skip();
    const text = match(SCALAR);
    if (text) return bare(text);
    const link = match(LINK);
    if (link) return link;
    if (s[i] === "[" || s[i] === "{") return many(s[i++] === "{");
    const start = i;
    while (i < s.length && !/[,[\]{}]/.test(s[i]!) && !(named && s[i] === ":" && /[\s,}]|$/y.test(s[i + 1] ?? " "))) i++;
    const plain = s.slice(start, i).trim();
    return plain ? typed(plain) : wrong();
  };
  const many = (named: boolean): Json => {
    const end = named ? "}" : "]";
    const list: Json[] = [], pairs: [string, Json][] = [];
    for (;;) {
      skip();
      if (s[i] === end) return i++, named ? from(pairs) : list;
      const first = one(named);
      skip();
      if (!named) list.push(first);
      else if (s[i] === ":") {
        i++;
        skip();
        pairs.push([String(first), s[i] === "," || s[i] === end ? null : one(false)]);
      } else pairs.push([String(first), null]);
      skip();
      if (s[i] === ",") i++;
      else if (s[i] !== end) wrong();
    }
  };
  const all = one(false);
  return said(s.slice(i)) ? wrong() : all;
}

/** What `|` and `>` begin. */
function long(how: string, lines: string[]): string {
  const [, sign, more] = /^([|>])([-+\d]*)/.exec(how)!;
  const first = lines.find((l) => l.trim());
  const n = Number(/\d/.exec(more!)?.[0] ?? 0) || (first ? room(first) : 0);
  let text = lines.map((l) => l.slice(Math.min(n, room(l)))).join("\n");
  const end = /\n*$/.exec(text)![0];
  text = text.slice(0, text.length - end.length);
  if (sign === ">") text = text.replace(/(\n+)(?=\S)/g, (nl) => (nl.length === 1 ? " " : nl.slice(1)));
  return more!.includes("-") || !text ? text : more!.includes("+") ? `${text}\n${end}` : `${text}\n`;
}

/** One text on several lines: a new line is a space, and an empty one a new line. */
function folded(first: string, more: string[]): string {
  let all = first, empty = 0;
  for (const line of more.map((l) => l.trim())) {
    if (!line) empty++;
    else {
      const on = all[0] === '"' && /(^|[^\\])(\\\\)*\\$/.test(all); // it goes on without a space
      all = (on ? all.slice(0, -1) : all) + ("\n".repeat(empty) || (on ? "" : " ")) + line;
      empty = 0;
    }
  }
  return all;
}

/** What stands after a name or a "-", and the lines below that belong to it. */
function value(first: string, more: string[], deep = 0): Json {
  const s = first.trim();
  const below = more.filter((l) => said(l));
  if (/^[|>][-+\d]*([ \t]+#.*)?$/.test(s)) return long(s, more);
  if (!said(s)) return below.length ? block(more, deep + 1) : null;
  LINK.lastIndex = 0;
  if (/^[[{]/.test(s) && !LINK.test(s)) return flow(folded(s, more));
  const all = folded(s, /^["']/.test(s) ? more : below);
  if (/^["']/.test(s)) {
    SCALAR.lastIndex = 0;
    const text = SCALAR.exec(all)?.[0];
    if (text && !said(all.slice(text.length))) return bare(text);
    return all; // "One" and "two"
  }
  return typed(said(s) === s ? all : said(s));
}

/** Nobody has more, and each costs as much as all that is in it. */
const DEEPEST = 100;
/** Empty, or only a comment. */
const isNothing = (line: string) => /^[ \t]*(#|$)/.test(line);
/** Lines that are all as deep as the first or deeper. */
function block(all: string[], deep: number): Json {
  if (deep > DEEPEST) return wrong();
  const lines = all.slice(all.findIndex((l) => !isNothing(l)));
  const n = room(lines[0]!);
  const listed = isItem(lines[0]!);
  if (!listed && !KEY.test(lines[0]!.trim())) return value(lines[0]!, lines.slice(1), deep);
  const list: Json[] = [], pairs: [string, Json][] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (isNothing(line)) {
      i++;
      continue;
    }
    if (room(line) !== n || isItem(line) !== listed) return wrong();
    const begin = i++;
    while (i < lines.length && (isNothing(lines[i]!) || room(lines[i]!) > n || (!listed && room(lines[i]!) === n && isItem(lines[i]!)))) i++;
    const more = lines.slice(begin + 1, i);
    if (listed) {
      const own = `${line.slice(0, n)} ${line.slice(n + 1)}`;
      list.push(isItem(own) || KEY.test(own.trim()) ? block([own, ...more], deep + 1) : value(own, more, deep));
    } else {
      const [, name = "", rest] = KEY.exec(line.trim()) ?? wrong();
      pairs.push([/^["']/.test(name) ? bare(name.trim()) : name.trim(), value(rest!, more, deep)]);
    }
  }
  return listed ? list : from(pairs);
}

/** All that is in the front matter, in its levels: texts, numbers, true, false, null, lists and objects. The names at the top are in small
 *  letters, as in `note.meta`. What cannot be understood is the text as it is written. */
export function read(text: string): { [name: string]: Json } {
  const lines = (FRONT.exec(text)?.[3] ?? "").split(/\r?\n/).slice(0, -1);
  const pairs = new Map<string, Json>();
  for (let i = 0; i < lines.length; ) {
    const [, , name, rest] = /^(["']?)([\p{L}\p{N}_][\p{L}\p{N}_ -]*)\1 ?:(?!\/\/)(.*)$/u.exec(lines[i++]!) ?? [];
    const begin = i;
    while (i < lines.length && (/^([ \t]|$)/.test(lines[i]!) || isItem(lines[i]!))) i++;
    const key = name?.trim().toLowerCase();
    if (!key || pairs.has(key)) continue;
    const more = lines.slice(begin, i);
    let is: Json;
    try {
      is = value(rest!, more);
    } catch {
      is = [rest, ...more].join("\n").trim();
    }
    pairs.set(key, is);
  }
  return from([...pairs]);
}
