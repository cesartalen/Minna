/**
 * Markdown to blocks and back without changing a byte. A file is front matter, blocks (pre + text + post, with sep
 * between them) and an end; put together they are the file again. The text of a block is a list of runs. A mark
 * remembers how it was written ("__" or "**"), so a paragraph is still itself after one letter in it has changed.
 */
export interface Run {
  t: string;
  /** The exact source, when it is not simply `t`: an escape, an odd line break, a picture. */
  e?: string;
  /** Bold, italic, struck out and code, as written. */
  b?: string;
  i?: string;
  s?: string;
  c?: string;
  /** A link's address with its brackets. */
  a?: string;
  /** The note that a [[link]] leads to, and after it "|" or "||" where `named` says so. */
  w?: string;
}
export type Mark = "b" | "i" | "s" | "c" | "a" | "w";
interface Cell { pre: string; text: string; live?: Live }
/** `text` as it is while it is written. A space can be bold here, but not in the file. */
interface Live { text: string; kind: Kind; rs: Run[] }
/** The |---| line belongs to the `post` of the first row. */
interface Row { cells: Cell[]; post: string }
/** raw: shown as its source, because it is something the editor does not know or could not write back exactly. */
export type Type = "p" | "h" | "li" | "quote" | "code" | "raw" | "hr" | "table";
export interface Block {
  type: Type;
  pre: string;
  text: string;
  post: string;
  sep: string;
  level?: number;
  depth?: number;
  ordered?: boolean;
  check?: boolean;
  rows?: Row[];
  live?: Live;
  /** Written here, and not as it was read. */
  fresh?: boolean;
}
export interface File { front: string; blocks: Block[]; end: string; eol: string }
/** What a new block is made from. */
export interface Plan { type: Type; rs?: Run[]; level?: number; depth?: number; ordered?: boolean; check?: boolean; cells?: Run[][][]; eol?: string }

const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?/;
const RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const STARTS = /^ {0,3}(#{1,6}([ \t]|$)|>|```|~~~|([-*_])([ \t]*\3){2,}[ \t]*$)/;
/** Front matter, and empty lines at the top. */
const FRONT = /^\uFEFF?(---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*)?(?:[ \t]*\r?\n)*/;
export const DEEPEST = 5;
/** A question or an answer. Each is a line, and a paragraph of its own although no empty line is between them. */
const ASKS = /^[ \t]*[QA]: /;
const width = (s: string) => s.replace(/\t/g, "    ").length;
const lined = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const bare = (line: string) => line.replace(/\r?\n$/, "");
const blank = (line: string | undefined) => line !== undefined && !line.trim();

/**
 * How deep an item stands, or a paragraph that belongs to one, by how far in those before it are. `list` remembers them
 * from one block to the next.
 */
export function depthIn(list: number[], { type, pre, text }: Block) {
  if (type === "li") {
    const w = width(/^[ \t]*/.exec(pre)![0]);
    while (list.length && list.at(-1)! > w) list.pop();
    if (!list.length || list.at(-1)! + 1 < w) list.push(w);
  } else if (type !== "p" || !/^[ \t]/.test(pre + text)) list.length = 0;
  return list.length ? Math.min(list.length - 1, DEEPEST) : undefined;
}

// ------------------------------------------------------------------ the steps of a list

const indent = (b: Block) => /^[ \t]*/.exec(b.type === "p" ? b.pre + b.text : b.pre)![0];
/** How far in the words of an item begin, box and all, which is where others look for what belongs to it. */
function inside({ pre }: Block) {
  const [, before, sign, space] = ITEM.exec(pre)!;
  const n = width(space!);
  return width(before!) + sign!.length + (n > 0 && n < 5 ? n : 1);
}
/** Reads a list from the top, as it is shown here and as every other program reads it. */
function reader(blocks: Block[] = [], list: number[] = [], open: number[] = []) {
  const read = (b: Block) => {
    const depth = depthIn(list, b);
    const w = width(indent(b));
    if (depth === undefined) return void (open.length = 0), { depth, alike: true };
    const was = open.length;
    while (open.length && w < open.at(-1)!) open.pop();
    const alike = w - (open.at(-1) ?? 0) < 4 && (b.type === "li" ? Math.min(open.length, DEEPEST) === depth : was === open.length);
    if (b.type === "li") open.push(inside(b));
    return { depth, alike };
  };
  blocks.forEach(read);
  return { read, open, list, state: () => JSON.stringify([list, open]), copy: () => reader([], [...list], [...open]) };
}
/** An item with this depth, in line with those above it, and its other lines with it. A step is four spaces, which holds below any sign. */
export function placed(b: Block, depth: number, above: Block[]): Block {
  const near = above.findLast((x) => (x.type === "li" ? x.depth! <= depth : x.depth === undefined));
  const parent = near?.type === "li" && near.depth! < depth;
  const at = near?.type !== "li" ? "" : indent(near) + (parent ? " ".repeat(Math.max(4, inside(near) - width(indent(near)))) : "");
  const next: Block = { ...b, depth, pre: at + b.pre.trimStart(), fresh: true };
  if (parent) next.pre = next.pre.replace(/\d+/, "1");
  if (at !== indent(b)) next.text = b.text.replace(new RegExp(`\\n[ \\t]{0,${inside(b)}}`, "g"), `\n${" ".repeat(inside(next))}`);
  return next;
}
/**
 * `some` as they can stand instead of `count` blocks at `i`, and after them those below that have to move, since what they
 * belonged to has. What others read wrongly already is left as it is.
 */
export function settled(blocks: Block[], i: number, count: number, some: Block[]): Block[] {
  let start = i;
  while (blocks[start - 1] && (blocks[start - 1]!.depth !== undefined || isEmpty(blocks[start - 1]!))) start--;
  const above = blocks.slice(start, i);
  // An empty paragraph parts a list here, but is not in the file.
  const [was, now, saved] = [reader(above), reader(above), reader(above.filter((b) => !isEmpty(b)))];
  const wrong = new Set<string>();
  for (const b of blocks.slice(i, i + count)) if (!was.read(b).alike) wrong.add(indent(b));
  const out: Block[] = [];
  const put = (b: Block, want?: number, free = false) => {
    const { depth, alike } = now.copy().read(b);
    const right = want ?? depth;
    if (b.type === "li" && (depth !== right || saved.copy().read(b).depth !== right || !(alike || free))) b = placed(b, right!, [...blocks.slice(0, start), ...above, ...out]);
    else if (b.pre && depth !== undefined && !alike && !free) b = { ...b, pre: " ".repeat(now.open.at(-1) ?? 0) };
    if (!isEmpty(b)) saved.read(b);
    out.push(now.read(b).depth === b.depth ? b : { ...b, depth, fresh: b.fresh || depth === undefined });
  };
  const came: { at: number; now: number }[] = []; // what came beside each other stays so
  for (const b of some) {
    const at = width(indent(b));
    while (came.length && came.at(-1)!.at > at) came.pop();
    const near = came.at(-1)?.at === at ? came.at(-1)!.now : undefined;
    const beside = [...above, ...out].some((x) => x.type === "li" && indent(x) === indent(b));
    put(b, near, beside || wrong.has(indent(b)));
    if (b.type !== "li") came.length = 0;
    else if (near === undefined) came.push({ at, now: out.at(-1)!.depth! });
  }
  let last = out.length;
  const levels: { was: number; now: number }[] = [];
  for (let k = i + count; blocks[k]?.depth !== undefined && (was.state() !== now.state() || saved.state() !== now.state()); k++) {
    const b = blocks[k]!;
    const { depth, alike } = was.read(b);
    let want: number | undefined;
    if (b.type === "li") {
      while (levels.length && levels.at(-1)!.was > depth!) levels.pop();
      const near = levels.at(-1);
      const deepest = Math.min(now.list.length, DEEPEST);
      want = near?.was === depth ? near!.now : Math.min(near ? near.now + depth! - near.was : depth!, deepest);
      if (near?.was !== depth) levels.push({ was: depth!, now: want });
    }
    put(b, want, !alike);
    if (out.at(-1) !== b) last = out.length;
  }
  return out.slice(0, last);
}

// ------------------------------------------------------------------ files and blocks

export function parse(src: string): File {
  const front = FRONT.exec(src)![0];
  const lines = lined(src.slice(front.length));
  const blocks: Block[] = [];
  let n = 0;
  const list: number[] = [];

  const more = (test: (line: string, next: string) => boolean) => {
    while (n < lines.length && test(lines[n]!, lines[n + 1] ?? "")) n++;
  };
  const goesOn = (line: string) => !blank(line) && !STARTS.test(bare(line)) && !ITEM.test(line);

  while (n < lines.length) {
    const from = n;
    const first = lines[n++]!;
    const line = bare(first);
    const b: Block = { type: "p", pre: "", text: "", post: "", sep: "" };
    let m: RegExpExecArray | null;
    let under = false; // a heading with a line under it
    if ((m = /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(line))) {
      b.type = "h";
      b.level = m[1]!.length;
      b.pre = m[0];
      b.post = /(?<![ \t])[ \t]+#+[ \t]*$/.exec(line.slice(b.pre.length))?.[0] ?? "";
    } else if ((m = /^([ \t]*)(`{3,}|~{3,})[^`]*$/.exec(line))) {
      const close = new RegExp(`^[ \\t]*${m[2]![0]}{${m[2]!.length},}[ \\t]*$`);
      more((l) => !close.test(bare(l)));
      b.type = "code";
      b.pre = first;
      if (n < lines.length) {
        const fence = bare(lines[n++]!);
        b.post = (n - from > 2 ? /\r?\n$/.exec(lines[n - 2]!)![0] : "") + fence;
      } else if (n - from === 1) {
        b.type = "raw";
        b.pre = "";
      }
    } else if (/^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/.test(line)) {
      b.type = "hr";
      b.pre = line;
    } else if ((m = ITEM.exec(line))) {
      b.type = "li";
      b.pre = m[0];
      b.ordered = /\d/.test(m[2]!);
      if (m[4]) b.check = /x/i.test(m[4]);
      more((l) => goesOn(l) && !ITEM.test(bare(l)));
    } else if (/^ {0,3}>/.test(line)) {
      b.type = "quote";
      b.pre = /^ {0,3}> ?/.exec(line)![0];
      more((l) => /^ {0,3}>/.test(l));
    } else if (/\|/.test(line) && n < lines.length && /\|/.test(lines[n]!) && RULE.test(bare(lines[n]!))) {
      b.type = "table";
      more((l) => !blank(l) && /\|/.test(l));
    } else if (/^(\t| {4,})/.test(line) && !list.length) {
      b.type = "raw";
      more((l, next) => /^(\t| {4,})/.test(l) || (blank(l) && /^(\t| {4,})/.test(next)));
    } else if (/^ {0,3}(<[a-z!/?]|\[[^\]]+\]:|\$\$)/i.test(line)) {
      b.type = "raw";
      more((l) => !blank(l));
    } else {
      if (list.length) b.pre = /^[ \t]*/.exec(line)![0];
      more((l) => goesOn(l) && !(ASKS.test(l) && ASKS.test(lines[n - 1]!)));
      if (n - from > 1 && /^ {0,3}=+[ \t]*$/.test(bare(lines[n - 1]!))) b.level = 1;
      else if (n < lines.length && /^ {0,3}-+[ \t]*$/.test(bare(lines[n]!))) {
        b.level = 2;
        n++;
      }
      under = !!b.level;
      if (under) b.type = "h";
    }
    const depth = depthIn(list, b);
    if (depth !== undefined) b.depth = depth;

    const body = lines.slice(from, n).join("");
    const tail = /(\r?\n)?$/.exec(body)![0];
    const whole = body.slice(0, body.length - tail.length);
    if (under) b.post = /\r?\n[^\n]*$/.exec(whole)![0];
    b.sep = tail;
    while (blank(lines[n])) b.sep += lines[n++];
    if (b.type !== "hr") b.text = whole.slice(b.pre.length, whole.length - b.post.length);
    if (b.type === "table") b.rows = rows(whole);
    blocks.push(b);
  }
  let end = blocks.at(-1)?.sep ?? "";
  if (blocks.length) blocks.at(-1)!.sep = "";
  if (blocks[0] && isEmpty(blocks[0])) end = source(blocks.pop()!); // spaces and nothing else
  if (!blocks.length) blocks.push({ type: "p", pre: "", text: "", post: "", sep: "" });
  return { front, blocks, end, eol: /\r\n/.test(src) ? "\r\n" : "\n" };
}

function rows(src: string): Row[] {
  const out: Row[] = [];
  lined(src).forEach((line, i) => {
    if (i === 1) return void (out[0]!.post += line);
    const eol = /(\r?\n)?$/.exec(line)![0];
    const s = line.slice(0, line.length - eol.length);
    const cells: Cell[] = [];
    let at = 0;
    while (at < s.length) {
      const over = (j: number) => {
        while (s[j] === " " || s[j] === "\t") j++;
        return j;
      };
      let from = over(at);
      if (s[from] === "|") from = over(from + 1);
      else if (at) break;
      if (from >= s.length && at) break; // the closing pipe
      let to = from;
      while (to < s.length && s[to] !== "|") to = skip(s, to);
      to = Math.min(to, s.length);
      while (to > from && /[ \t]/.test(s[to - 1]!)) to--;
      cells.push({ pre: s.slice(at, from), text: s.slice(from, to) });
      at = to;
    }
    if (!cells.length) cells.push({ pre: "", text: "" });
    out.push({ cells, post: s.slice(at) + eol });
  });
  return out;
}

/** A paragraph that has lost its list is no longer indented, or it would be code. `pre` stays, for when the list comes back. */
export const source = (b: Block) =>
  b.rows && b.type === "table" ? b.rows.map((r) => r.cells.map((c) => c.pre + c.text).join("") + r.post).join("") : (b.type === "p" && b.depth === undefined ? "" : b.pre) + b.text + b.post;

/** Whether two blocks are still two with only a line break between them. */
function apart(a: Block, b: Block) {
  if (a.type === "li" && b.type === "li") return true;
  const s = source(a);
  const { blocks } = parse(`${a.depth === undefined ? "x" : "- x"}\n\n${s}\n${source(b)}`);
  return blocks.length > 2 && source(blocks[1]!) === s;
}
/** An empty paragraph is a place to write, and not in the file. */
export const isEmpty = (b: Block) => b.type === "p" && !source(b).trim();
/** What is read back from this has the same blocks, without the empty paragraphs. */
export function stringify({ front, blocks, end, eol }: File) {
  const all = blocks.filter((b) => !isEmpty(b));
  let out = "";
  all.forEach((b, i) => {
    out += source(b);
    const next = all[i + 1];
    if (!next) return;
    if (b.type === "code" && !b.post) out += eol + /[`~]+/.exec(b.pre)![0]; // it went on to the end of the file
    const breaks = b.sep.split("\n").length - 1;
    // Only right after its question is it an answer.
    const answers = (b.fresh || next.fresh) && b.type === "p" && next.type === "p" && /(^|\n)Q: .*$/.test(b.text) && /^A: /.test(next.text);
    // An empty item, or one that begins at another number than 1, would be part of the words above it.
    const quiet = (b.fresh || next.fresh) && next.type === "li" && b.text.trim() && (b.type === "p" || (b.type === "li" && next.depth! > b.depth!)) && (/^[ \t]*(\r?\n|$)/.test(next.text) || (next.ordered && !/^\s*1\D/.test(next.pre)));
    out += answers ? eol : quiet && breaks < 2 ? eol + eol : breaks > 1 || (breaks && apart(b, next)) ? b.sep : b.type === "li" && next.type === "li" ? eol : eol + eol;
  });
  // A line at the very top must not be the beginning of front matter.
  if (/^---/.test(out) && FRONT.exec(front + out)![0] !== front) out = out.replace("---", "***");
  return front + out + end;
}

// ------------------------------------------------------------------ text

/** Where the runs of ` begin, by how long they are, in the last few texts that were asked about: found once, however many there are. */
const ticked: { s: string; at: Map<number, number[]> }[] = [];
/** The first run of just `n` of them from `i`, or -1. */
function ticksFrom(s: string, n: number, i: number) {
  let known = ticked.find((x) => x.s === s);
  if (!known) {
    known = { s, at: new Map() };
    for (const { 0: run, index } of s.matchAll(/`+/g)) {
      const same = known.at.get(run.length);
      if (same) same.push(index);
      else known.at.set(run.length, [index]);
    }
    ticked.unshift(known);
    ticked.length = Math.min(ticked.length, 4);
  }
  const all = known.at.get(n) ?? [];
  let [from, to] = [0, all.length];
  while (from < to) {
    const half = (from + to) >> 1;
    if (all[half]! < i) from = half + 1;
    else to = half;
  }
  return all[from] ?? -1;
}
/** One step to the right: over an escaped letter, a piece of code or a [[link]] as a whole. */
export function skip(s: string, i: number) {
  if (s[i] === "\\") return i + 2;
  if (s[i] === "`") {
    let n = 1;
    while (s[i + n] === "`") n++;
    const j = ticksFrom(s, n, i + n);
    return j < 0 ? i + n : j + n;
  }
  if (s[i] === "[" && s[i + 1] === "[") {
    const j = s.indexOf("]]", i);
    if (j > 0 && !s.slice(i, j).includes("\n")) return j + 2;
  }
  return i + 1;
}

/** `s` with each sign written anew, but not in code, in a [[link]] or after a \\. */
export function stepped(s: string, write: (sign: string, at: number) => string) {
  const out: string[] = [];
  for (let i = 0, to; i < s.length; i = to) {
    to = skip(s, i);
    out.push(to === i + 1 ? write(s[i]!, i) : s.slice(i, to));
  }
  return out.join("");
}

/** Where the mark opened before `i` ends, or -1. A scanner and no regular expression: those can take minutes on hostile text. */
function closing(s: string, i: number, mark: string) {
  const letter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  let one = false; // a single star is open in what is bold
  for (let j = i; j < s.length; ) {
    if (!s.startsWith(mark, j)) {
      if (mark === "**" && s[j] === "*" && !/\s/.test((one ? s[j - 1] : s[j + 1]) ?? " ")) one = !one;
      j = skip(s, j);
    } else if (mark === "*" && s[j + 1] === "*") {
      // One star ends it, and two begin what is bold.
      if (j > i && s[j + 2] === "*" && !/\s/.test(s[j - 1]!)) return j;
      const k = s.indexOf("**", j + 2);
      j = k < 0 ? j + 2 : k + 2;
    } else if (mark === "**" && s[j + 2] === "*" && one) [j, one] = [j + 1, false];
    else if (j > i && !/\s/.test(s[j - 1]!) && !(mark[0] === "_" && letter(s[j + mark.length]))) return j;
    else j += mark.length;
  }
  return -1;
}

/** None of these looks through the same letters again for each place where it could begin: hostile text would take minutes. */
const PIECES = new RegExp(
  [
    "(\\\\[!-/:-@\\[-`{-~])",
    "(&(?:amp|lt|gt|quot|nbsp|#32|#9);)",
    "(`+)", // the end is found by `ticksFrom`
    "(!\\[(?:(?!!\\[)[^\\]\\n])*\\]\\((?:(?!!\\[)[^)\\n])*\\)|!\\[\\[(?:(?!\\[\\[)[^\\]\\n])+\\]\\])",
    "\\[\\[((?:(?!\\[\\[)[^\\]|\\n])+)(?:\\|((?:(?!\\[\\[)[^\\]\\n])+))?\\]\\]",
    '\\[((?:\\\\.|[^\\\\[\\]\\n])+)\\](\\([^()\\s]*(?:\\([^()\\s]*\\)[^()\\s]*)*(?:[ \\t]+"[^"\\n]*")?\\))',
    "(\\*\\*|~~|\\*|(?<![\\p{L}\\p{N}_])(?:__|_))(?=\\S)",
    "(\\r?\\n)",
  ].join("|"),
  "gu",
);
const ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&nbsp;": "\u00a0", "&#32;": " ", "&#9;": "\t" };
export const MARKS: Mark[] = ["b", "i", "s", "c", "a", "w"];
/** The note alone, as it is written in a link. In a table the sign after it may be escaped. */
export const linked = (w: string) => w.replace(/\\?\|+$/, "").replace(/\\$/, "");
/** What a link without a name of its own shows: the name of the note, and not the folders it lies in. */
const leaf = (note: string) => (note.includes("://") ? note : note.replace(/^[^#]*\/(?=[^\s/])/, ""));
/**
 * `w` as it has to be for what the link shows. "a/b|" is [[a/b]], which shows "b", and "a|" + "|" is [[a|a]]. Everything else is
 * written from what is shown: [[a]], or [[a/b|c]].
 */
function named(r: Run): Run {
  if (!r.w) return r;
  const to = r.w.replace(/\|+$/, "");
  const [as, short] = [r.w.slice(to.length), leaf(to)];
  const now = r.t === to && (as === "||" || short !== to) ? "||" : r.t === short && short !== to && as === "|" ? "|" : "";
  return now === as ? r : { ...r, w: to + now };
}
/** A [[link]], as it is written. */
const written = ({ t, w }: Run) => (w!.endsWith("||") ? `[[${w!.slice(0, -1)}${t}]]` : w!.endsWith("|") ? `[[${w!.slice(0, -1)}]]` : w === t ? `[[${w}]]` : `[[${w}|${t}]]`);
const same = (x: Run, y: Run) => MARKS.every((k) => x[k] === y[k]);
/** Adds a run, joined with the one before when nothing tells them apart. */
export function push(out: Run[], r: Run) {
  const last = out.at(-1);
  if (last && !r.e && !last.e && !r.c && same(last, r)) last.t += r.t;
  else if (r.t || r.e) out.push(r);
}

/** A picture is one letter wide. */
export const PICTURE = "\ufffc";
/** Lines after the first in a quote or a list item begin with something that is not text. */
const goingOn: Partial<Record<Kind, RegExp>> = { quote: /^ {0,3}> ?/, li: /^[ \t]+/ };
/** `far`: where the words of the item begin. */
const newline = (kind: Kind, eol: string, far = "  ") => eol + (kind === "quote" ? "> " : kind === "li" ? far : "");
export type Kind = Type | "cell";

export function runs(text: string, kind: Kind, eol = "\n", far?: string): Run[] {
  const out: Run[] = [];
  if (kind === "code" || kind === "raw") {
    for (const t of text.split(/(\r?\n)/)) push(out, /\n/.test(t) ? { t: "\n", ...(t !== eol && { e: t }) } : { t });
    return out;
  }
  const plain = newline(kind, eol, far);
  const inner = (s: string, marks: Omit<Run, "t">) => {
    let at = 0;
    const endless = new Set<string>(); // a mark with no end is not looked for twice
    let next = 0;
    for (let x; (PIECES.lastIndex = next), (x = PIECES.exec(s)); next = Math.max(at, next)) {
      let all = x[0];
      let mark = x[9];
      const [, escaped, entity, ticks, picture, note, name, label, address, , line] = x;
      if (ticks) {
        // As many of them as there are at the end, in the same line.
        const from = x.index + ticks.length;
        let [n, to] = [ticks.length, -1];
        for (; n; n--) {
          to = ticksFrom(s, n, from);
          if (to > 0 && !/[\n\r\u2028\u2029]/.test(s.slice(from, to))) break;
        }
        next = from;
        if (!n) continue;
        push(out, { ...marks, t: s.slice(at, from - n) });
        push(out, { ...marks, t: s.slice(from, to), c: "`".repeat(n) });
        at = to + n;
        continue;
      }
      // Three stars: what ends first is innermost.
      if (mark === "**" && s[x.index + 2] === "*" && !marks.i) {
        const [two, one] = [closing(s, x.index + 2, "**"), closing(s, x.index + 1, "*")];
        if (two >= 0 && one > two && closing(s.slice(0, two), x.index + 3, "*") < 0 && s[two + 2] !== "*") all = mark = "*";
      }
      next = x.index + all.length;
      const k = mark && (mark === "~~" ? "s" : mark.length === 2 ? "b" : "i");
      const from = x.index + all.length;
      const to = !mark || !k || marks[k] || endless.has(mark) ? -1 : closing(s, from, mark);
      if (mark && to < 0) {
        endless.add(mark);
        continue;
      }
      push(out, { ...marks, t: s.slice(at, x.index) });
      at = from;
      if (escaped) push(out, { ...marks, t: escaped[1]!, e: escaped });
      else if (entity) push(out, { ...marks, t: ENTITY[entity]!, e: entity });
      else if (picture) push(out, { ...marks, t: PICTURE, e: picture });
      else if (note) push(out, { ...marks, t: name || leaf(note), w: note + (name ? (name === note ? "||" : "") : leaf(note) === note ? "" : "|") });
      else if (label) inner(label, { ...marks, a: address! });
      else if (mark && k) {
        inner(s.slice(from, to), { ...marks, [k]: mark });
        at = to + mark.length;
      } else {
        const indent = goingOn[kind]?.exec(s.slice(at))?.[0] ?? "";
        at += indent.length;
        push(out, line + indent === plain ? { ...marks, t: "\n" } : { ...marks, t: "\n", e: line + indent });
      }
    }
    push(out, { ...marks, t: s.slice(at) });
  };
  inner(text, {});
  return out;
}

const ORDER = ["a", "b", "i", "s"] as const;
type Open = [mark: (typeof ORDER)[number], as: string];
const isBreak = (r: Run) => r.t === "\n";
function write(rs: Run[], escape = false) {
  let out = "";
  const open: Open[] = [];
  const close = () => {
    const [k, as] = open.pop()!;
    out += k === "a" ? `]${as}` : as;
  };
  // Spaces at the edge of bold or italic must be outside the marks.
  const parts = rs.flatMap((r) => ((r.b || r.i || r.s) && !r.c && !r.e ? r.t.split(/^(\s+)|(?<!\s)(\s+)$/).filter(Boolean).map((t) => ({ ...r, t })) : [r]));
  parts.forEach((r, i) => {
    let want = ORDER.flatMap((k): Open[] => (r[k] ? [[k, r[k]]] : []));
    if (!r.t.trim() && !r.c && (!r.e || isBreak(r))) {
      const [p, q] = [parts[i - 1], parts[i + 1]];
      // It goes on over a space, but does not begin there.
      want = want.filter(([k, as]) => p?.[k] === as && q?.[k] === as && p.t.trim() && q.t.trim() && open.some((o) => o[0] === k));
      const stays = open.findIndex(([k]) => !want.some((w) => w[0] === k));
      if (stays >= 0) want = want.filter(([k]) => open.findIndex((o) => o[0] === k) < stays);
    }
    let kept = 0;
    while (kept < open.length && want.some(([k, as]) => k === open[kept]![0] && as === open[kept]![1])) kept++;
    while (open.length > kept) close();
    // The marks that last longest are outermost.
    const until = ([k, as]: Open) => {
      let j = i;
      while (parts[j + 1]?.[k] === as) j++;
      return j;
    };
    for (const mark of want.filter(([k]) => !open.some((o) => o[0] === k)).sort((x, y) => until(y) - until(x))) {
      out += mark[0] === "a" ? "[" : mark[1];
      open.push(mark);
    }
    if (r.e) out += r.e;
    else if (r.w) out += written(r);
    else if (r.c) {
      const ticks = r.t.match(/`+/g) ?? [];
      const fence = ticks.some((t) => t.length === r.c!.length) ? "`".repeat(ticks.reduce((most, t) => Math.max(most, t.length), 0) + 1) : r.c;
      out += fence + r.t + fence;
    } else out += escape ? r.t.replace(/[\\*_`~[\]]|&(?=(?:amp|lt|gt|quot|nbsp|#32|#9);)/g, "\\$&") : r.t;
  });
  while (open.length) close();
  return out;
}

export const letters = (rs: Run[]) => rs.map((r) => r.t).join("");
/** Spaces at the beginning of a line in a list item belong to its place there. */
const said = (rs: Run[], kind: Kind) => letters(rs).replace(kind === "li" ? /(?<=\n)[ \t]+/g : /^$/, "");
/** Every letter with its marks, to compare what two lists of runs mean. */
function meaning(rs: Run[], kind: Kind) {
  let s = "";
  for (const r of rs) {
    const marks = `${r.b ? "b" : ""}${r.i ? "i" : ""}${r.s ? "s" : ""}${r.c ? "c" : ""}${r.a ?? ""}${r.w ?? ""}\u0001`;
    for (const letter of r.t) s += letter + (/\s/.test(letter) ? "\u0001" : marks);
  }
  return kind === "li" ? s.replace(/(\n\u0001)([ \t]\u0001)+/g, "$1") : s;
}

export const END = 1e9;
export function cut(rs: Run[], from: number, to = END) {
  const out: Run[] = [];
  let at = 0;
  for (const r of rs) {
    const [s, e] = [Math.max(from - at, 0), Math.min(to - at, r.t.length)];
    if (e > s) out.push(e - s === r.t.length ? r : { ...r, t: r.t.slice(s, e) });
    at += r.t.length;
  }
  return out;
}
/**
 * Runs as they can be written, with every letter still there. A break stands in no link and no code, and what would end
 * a link's name or a piece of code stands beside it. Runs that nothing tells apart are one.
 */
function fit(rs: Run[], kind: Kind) {
  const out: Run[] = [];
  const add = (r: Run) => {
    const last = out.at(-1);
    if (r.c && last?.c && !last.e) r = { ...r, c: last.c };
    if (last && !r.e && !last.e && same(last, r)) last.t += r.t;
    else if (r.t) out.push({ ...r });
  };
  // An empty line ends a paragraph for whoever reads the file, and no mark goes over it.
  if (kind === "p" || kind === "li") for (const { 0: gap, index } of [...letters(rs).matchAll(/\n(?:\s*\n)+/g)]) rs = [...cut(rs, 0, index), { t: gap }, ...cut(rs, index + gap.length)];
  const oneLine = kind === "h" || kind === "cell";
  for (let r of rs) {
    if (r.t === PICTURE && r.e) r = { ...r, a: undefined, w: undefined, c: undefined };
    if (oneLine && r.t.includes("\n")) r = { ...r, t: r.t.replace(/\n/g, " "), e: undefined };
    if (r.w) r = { ...r, a: undefined, c: undefined };
    const apart = r.w ? /([\]\n]+)/ : r.c ? /(\n|^`+|(?<!`)`+$)/ : r.a ? /(\n)/ : null;
    if (!apart) add(r);
    else r.t.split(apart).forEach((t, i) => add(i % 2 ? { ...r, t, w: undefined, c: undefined, a: undefined } : { ...r, t }));
  }
  return out.map(named);
}

/** Something between $$ and $$, which is a formula for others who read the file, and its own source here. */
export const isFormula = (t: string) => /^\$\$(?!\$)/.test(t) && /[^\s$]\s*\$\$$/.test(t) && !/\n\s*\n/.test(t);
/** A paragraph that was written as a formula, sign for sign: an escape in it would be a part of the formula. Otherwise nothing. */
export function formula(b: Block, eol: string): Block | undefined {
  const rs = b.type === "p" && b.depth === undefined && b.live && /^\\?\$\$/.test(b.text) ? b.live.rs : [];
  // One that was escaped in the file is meant to be seen as it is.
  if (rs.some((r) => r.e && !isBreak(r)) || !isFormula(letters(rs))) return;
  return { type: "raw", pre: "", text: write(rs).replace(/\r?\n/g, eol), post: "", sep: b.sep, fresh: true };
}
/** What was typed, also the signs that made something bold. */
export { write as signs };
const BLOCKISH = /^( {4}| {0,3}(\t|#{1,6}([ \t]|$)|>|```|~~~|[-*+][ \t]|(\+|\d+[.)])([ \t]|$)|([-*_])([ \t]*\6)*[ \t]*$|=+[ \t]*$|<[a-z!/?]|\$\$|\[[^\]]+\]:|\[[ x]\]([ \t]|$)|[-:|][-:| \t]*$))/i;
const shield = (line: string) =>
  !BLOCKISH.test(line) ? line : /^( {4}| *\t)/.test(line) ? (line[0] === "\t" ? "&#9;" : "&#32;") + line.slice(1) : line.replace(/^( *)(\d+)?/, "$1$2\\");
const isMore = (line: string) => STARTS.test(line) || ITEM.test(line) || /^ {0,3}(<[a-z!/?]|\[(\\.|[^\\\]])+\]:|(-+|=+)[ \t]*$)/i.test(line);
/** A line must not become another kind of block, nor a cell end too early. */
function guard(s: string, kind: Kind) {
  const all = (test: (b: Block, i: number) => boolean) => parse(`x\n\n${kind === "li" ? "- " : kind === "h" ? "# " : ""}${s}`).blocks.slice(1).every((b, i, some) => test(b, i) && (i === some.length - 1 || /\n\s*\n/.test(b.sep)));
  if (kind === "cell") return stepped(s, (sign) => (sign === "|" ? "\\|" : sign));
  if (kind === "h") return all((b) => !b.post) ? s : s.replace(/(?<!#)#+[ \t]*$/, "\\$&");
  if (kind === "quote" || all((b, i) => (kind === "li" && !i ? b.type === "li" && b.check === undefined : b.type === "p"))) return s;
  return s.split(kind === "li" ? /(\r?\n[ \t]*)/ : /(\r?\n)/).map(shield).join("");
}
/** Whether a cell is still one cell, whatever is in the next. */
const holds = (s: string) => {
  const { cells } = rows(`|${s}|\` \`\` ${s.match(/`+/g)?.join(" ") ?? ""} ]]|`)[0]!;
  return cells.length === 2 && cells[0]!.text === s.trim();
};
const BREAK = { quote: /^\r?\n {0,3}> ?$/, li: /^\r?\n[ \t]*$/ };
/** Runs as Markdown. It is read back to check it: escapes are added only when the text would otherwise mean something else. */
export function inline(rs: Run[], kind: Kind, eol = "\n", far?: string) {
  // Written once more it must be the same, or it would not be itself after the next letter.
  for (let s = once(rs, kind, eol, far), i = 0; ; i++) {
    const again = once(runs(s, kind, eol, far), kind, eol, far);
    if (again === s || i > 3) return s;
    s = again;
  }
}
function once(rs: Run[], kind: Kind, eol: string, far?: string) {
  if (kind === "code" || kind === "raw") return rs.map((r) => r.e || r.t.replace(/\n/g, eol)).join("");
  const plain = newline(kind, eol, far);
  const fits = kind === "quote" || kind === "li" ? BREAK[kind] : /^\r?\n$/;
  rs = fit(rs, kind)
    .map((r) => (isBreak(r) && r.e && !fits.test(r.e) ? { ...r, e: undefined } : r)) // moved here from another kind of block
    .flatMap((r) => (r.e || plain === "\n" ? [r] : r.t.split(/(\n)/).filter(Boolean).map((t) => ({ ...r, t, ...(t === "\n" && { e: plain }) }))));

  const want = meaning(rs, kind);
  const only = (i: string, ...kept: Mark[]) => rs.map(({ t, e, ...r }) => ({ t, e, ...Object.fromEntries(kept.map((k) => [k, k === "b" ? r.b && "**" : k === "i" ? r.i && i : r[k]])) }));
  const tries = [() => write(rs), () => write(rs, true), () => write(only("*", ...MARKS)), () => write(only("_", ...MARKS), true), () => write(only("*", ...MARKS), true)];
  for (const attempt of tries) {
    const s = guard(attempt(), kind);
    if (meaning(runs(s, kind, eol), kind) === want && (kind !== "cell" || holds(s))) return s;
  }
  // Marks that cannot be written together: the letters matter most.
  const all = said(rs, kind);
  for (const kept of [["b", "s", "c", "a", "w"], ["c", "a", "w"], ["w"]] as Mark[][]) {
    const s = guard(write(only("*", ...kept), true), kind);
    if (said(runs(s, kind, eol), kind) === all && (kind !== "cell" || holds(s))) return s;
  }
  return guard(write(only("*"), true), kind);
}

export const cells = (b: Block): (Block | Cell)[] => (b.rows ? b.rows.flatMap((r) => r.cells) : b.type === "hr" ? [] : [b]);
export const farIn = (b: Block) => (b.type === "li" ? " ".repeat(inside(b)) : undefined);
export const kind = (b: Block): Kind => (b.type === "table" ? "cell" : b.type);
export function textOf(b: Block, c = 0, eol = "\n"): Run[] {
  const it = cells(b)[c];
  if (!it) return [];
  const k = kind(b);
  if (it.live?.text !== it.text || it.live.kind !== k) it.live = { text: it.text, kind: k, rs: runs(it.text, k, eol, farIn(b)) };
  return it.live.rs;
}
/** The block with another text in it, or in one of its cells. */
export function withText(b: Block, c: number, some: Run[], eol = "\n"): Block {
  const k = kind(b);
  const rs = fit(some, k);
  let text = inline(rs, k, eol, farIn(b));
  // Words in an item or a quote that look like a list or a heading are one to others, though not here.
  const parts = (s: string) => s.split(k === "li" ? /(\r?\n[ \t]*)/ : /(\r?\n {0,3}> ?)/);
  if ((k === "li" || k === "quote") && !parts(b.text).some(isMore)) {
    const words = parts(text).map((s) => (isMore(s) ? shield(s) : s)).join("");
    if (meaning(runs(words, k, eol), k) === meaning(runs(text, k, eol), k)) text = words; // or a mark would be a word
  }
  const now = runs(text, k, eol, farIn(b));
  const shown = meaning(now, k) === meaning(rs, k) ? rs : letters(now) === letters(rs) ? now : rs.map(({ t, e }) => ({ t, e }));
  const live: Live = { text, kind: k, rs: shown };
  if (b.rows) {
    let n = 0;
    return { ...b, rows: b.rows.map((r) => ({ ...r, cells: r.cells.map((x) => (n++ === c ? { ...x, text, live } : x)) })) };
  }
  const next: Block = { ...b, text, live, fresh: true };
  if (/^(li|h)$/.test(b.type) && /\S$/.test(b.pre)) next.pre += " "; // others may have taken the last space of an empty line
  if (b.type === "code") {
    if (text && b.post && !/^\r?\n/.test(b.post)) next.post = eol + b.post;
    // The fence is longer than any in the text.
    const mark = /[`~]+/.exec(b.pre)![0];
    const ends = (text.match(new RegExp(`^[ \\t]*${mark[0]}{3,}(?=[ \\t]*\\r?$)`, "gm")) ?? []).map((x) => x.trim().length);
    const fence = mark[0]!.repeat(Math.max(mark.length, ...ends.map((n) => n + 1)));
    if (fence !== mark) [next.pre, next.post] = [b.pre.replace(mark, fence), next.post.replace(/[`~]+/, fence)];
  }
  // A heading with a line under it, or signs after it, which not every text can have.
  if (b.type === "h" && b.post) {
    const again = parse(`x\n\n${source(next)}`).blocks[1];
    if (again?.level !== b.level || again?.text !== text) return { ...make({ type: "h", level: b.level, rs, eol }), sep: b.sep };
  }
  return next;
}

// ------------------------------------------------------------------ new blocks

/** A new block, written the way Minna writes. */
export function make({ type, rs = [], level = 1, depth = 0, ordered = false, check, cells = [], eol = "\n" }: Plan): Block {
  const b: Block = { type, pre: "", text: "", post: "", sep: "" };
  if (type === "h") Object.assign(b, { level, pre: `${"#".repeat(level)} ` });
  if (type === "li") Object.assign(b, { depth, ordered, pre: `${"    ".repeat(depth)}${ordered ? "1." : "-"} ${check === undefined ? "" : check ? "[x] " : "[ ] "}`, ...(check !== undefined && { check }) });
  if (type === "quote") b.pre = "> ";
  if (type === "hr") b.pre = "***";
  if (type === "code") Object.assign(b, { pre: "```" + eol, post: eol + "```" });
  if (type === "table") {
    const wide = Math.max(...cells.map((r) => r.length));
    b.rows = cells.map((r, i) => ({
      cells: Array.from({ length: wide }, (_, j) => ({ pre: j ? " | " : "| ", text: inline(r[j] ?? [], "cell") })),
      post: ` |${i ? "" : `${eol}|${" --- |".repeat(wide)}`}${i < cells.length - 1 ? eol : ""}`,
    }));
    return b;
  }
  return type === "hr" ? b : withText(b, 0, rs, eol);
}

/** A table with another row or column, or one less. Only the lines it must touch are written anew. null: nothing is left of it. */
export function reshape(b: Block, what: "row" | "column", at: number, add: boolean): Block | null {
  const all = b.rows!;
  const eol = /\r?\n/.exec(all[0]!.post)![0];
  if (what === "row") {
    const rows = structuredClone(all);
    if (add) {
      const before = rows[at - 1]!;
      rows.splice(at, 0, { cells: rows[0]!.cells.map((_, j) => ({ pre: j ? " | " : "| ", text: "" })), post: ` |${at < rows.length ? eol : ""}` });
      if (!before.post.endsWith("\n")) before.post += eol;
    } else {
      if (!at) return null; // without its first row it is no table
      rows.splice(at, 1);
      const last = rows.at(-1)!;
      if (at === rows.length) last.post = bare(last.post);
    }
    return { ...b, rows };
  }
  if (!add && all[0]!.cells.length < 2) return null;
  const text = all.map((r) => r.cells.map((c) => runs(c.text, "cell")));
  for (const r of text) add ? r.splice(at, 0, []) : r.splice(at, 1);
  const rule = all[0]!.post.split("\n")[1]!.match(/:?-+:?/g) ?? [];
  add ? rule.splice(at, 0, "---") : rule.splice(at, 1);
  const made = make({ type: "table", cells: text, eol });
  made.rows![0]!.post = ` |${eol}| ${rule.join(" | ")} |${all.length > 1 ? eol : ""}`;
  return { ...made, sep: b.sep };
}
