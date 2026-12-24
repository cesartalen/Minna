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
  /** The note that a [[link]] leads to. */
  w?: string;
}
export type Mark = "b" | "i" | "s" | "c" | "a" | "w";
export interface Cell { pre: string; text: string; live?: Live }
/** `text` as it is while it is written. A space can be bold here, but not in the file. */
interface Live { text: string; kind: Kind; rs: Run[] }
/** The |---| line belongs to the `post` of the first row. */
export interface Row { cells: Cell[]; post: string }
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

export const source = (b: Block) =>
  b.rows && b.type === "table" ? b.rows.map((r) => r.cells.map((c) => c.pre + c.text).join("") + r.post).join("") : b.pre + b.text + b.post;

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
    out += answers ? eol : breaks > 1 || (breaks && apart(b, next)) ? b.sep : b.type === "li" && next.type === "li" ? eol : eol + eol;
  });
  // A line at the very top must not be the beginning of front matter.
  if (/^---/.test(out) && FRONT.exec(front + out)![0] !== front) out = out.replace("---", "***");
  return front + out + end;
}

// ------------------------------------------------------------------ text

/** One step to the right: over an escaped letter, a piece of code or a [[link]] as a whole. */
function skip(s: string, i: number) {
  if (s[i] === "\\") return i + 2;
  if (s[i] === "`") {
    let n = 1;
    while (s[i + n] === "`") n++;
    const fence = "`".repeat(n);
    for (let j = s.indexOf(fence, i + n); j > 0; ) {
      let k = n;
      while (s[j + k] === "`") k++;
      if (k === n) return j + n;
      j = s.indexOf(fence, j + k);
    }
    return i + n;
  }
  if (s[i] === "[" && s[i + 1] === "[") {
    const j = s.indexOf("]]", i);
    if (j > 0 && !s.slice(i, j).includes("\n")) return j + 2;
  }
  return i + 1;
}

/** Where the mark opened before `i` ends, or -1. A scanner and no regular expression: those can take minutes on hostile text. */
function closing(s: string, i: number, mark: string) {
  const letter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  for (let j = i; j < s.length; ) {
    if (!s.startsWith(mark, j)) j = skip(s, j);
    else if (mark === "*" && s[j + 1] === "*") {
      const k = s.indexOf("**", j + 2);
      j = k < 0 ? j + 2 : k + 2;
    } else if (mark === "**" && s[j + 2] === "*") j++;
    else if (j > i && !/\s/.test(s[j - 1]!) && !(mark[0] === "_" && letter(s[j + mark.length]))) return j;
    else j += mark.length;
  }
  return -1;
}

const PIECES = new RegExp(
  [
    "(\\\\[!-/:-@\\[-`{-~])",
    "(&(?:amp|lt|gt|quot|nbsp|#32|#9);)",
    "(`+)(?!`)(.+?)(?<!`)\\3(?!`)",
    "(!\\[[^\\]\\n]*\\]\\([^)\\n]*\\)|!\\[\\[[^\\]\\n]+\\]\\])",
    "\\[\\[([^\\]|\\n]+)(?:\\|([^\\]\\n]+))?\\]\\]",
    '\\[((?:\\\\.|[^\\\\[\\]\\n])+)\\](\\([^()\\s]*(?:\\([^()\\s]*\\)[^()\\s]*)*(?:[ \\t]+"[^"\\n]*")?\\))',
    "(\\*\\*|~~|\\*|(?<![\\p{L}\\p{N}_])(?:__|_))(?=\\S)",
    "(\\r?\\n)",
  ].join("|"),
  "gu",
);
const ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&nbsp;": "\u00a0", "&#32;": " ", "&#9;": "\t" };
export const MARKS: Mark[] = ["b", "i", "s", "c", "a", "w"];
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
const newline = (kind: Kind, eol: string) => eol + (kind === "quote" ? "> " : kind === "li" ? "  " : "");
export type Kind = Type | "cell";

export function runs(text: string, kind: Kind, eol = "\n"): Run[] {
  const out: Run[] = [];
  if (kind === "code" || kind === "raw") {
    for (const t of text.split(/(\r?\n)/)) push(out, /\n/.test(t) ? { t: "\n", ...(t !== eol && { e: t }) } : { t });
    return out;
  }
  const plain = newline(kind, eol);
  const inner = (s: string, marks: Omit<Run, "t">) => {
    let at = 0;
    const endless = new Set<string>(); // a mark with no end is not looked for twice
    for (const x of s.matchAll(PIECES)) {
      if (x.index < at) continue;
      const [all, escaped, entity, ticks, code, picture, note, name, label, address, mark, line] = x;
      const k = mark && (mark === "~~" ? "s" : mark.length === 2 ? "b" : "i");
      const from = x.index + all.length;
      const to = !k || marks[k] || endless.has(mark) ? -1 : closing(s, from, mark);
      if (k && to < 0) {
        endless.add(mark);
        continue;
      }
      push(out, { ...marks, t: s.slice(at, x.index) });
      at = from;
      if (escaped) push(out, { ...marks, t: escaped[1]!, e: escaped });
      else if (entity) push(out, { ...marks, t: ENTITY[entity]!, e: entity });
      else if (ticks) push(out, { ...marks, t: code!, c: ticks });
      else if (picture) push(out, { ...marks, t: PICTURE, e: picture });
      else if (note) push(out, { ...marks, t: name || note, w: note });
      else if (label) inner(label, { ...marks, a: address! });
      else if (k) {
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
  const parts = rs.flatMap((r) => ((r.b || r.i || r.s) && !r.c && !r.e ? r.t.split(/^(\s+)|(\s+)$/).filter(Boolean).map((t) => ({ ...r, t })) : [r]));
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
    else if (r.w) out += r.w === r.t ? `[[${r.w}]]` : `[[${r.w}|${r.t}]]`;
    else if (r.c) {
      const ticks = r.t.match(/`+/g) ?? [];
      const fence = ticks.some((t) => t.length === r.c!.length) ? "`".repeat(Math.max(...ticks.map((t) => t.length)) + 1) : r.c;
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
    const apart = r.w ? /([\]\n]+)/ : r.c ? /(\n|^`+|`+$)/ : r.a ? /(\n)/ : null;
    if (!apart) add(r);
    else r.t.split(apart).forEach((t, i) => add(i % 2 ? { ...r, t, w: undefined, c: undefined, a: undefined } : { ...r, t }));
  }
  return out;
}

const BLOCKISH = /^( {4}| {0,3}(\t|#{1,6}([ \t]|$)|>|```|~~~|[-*+][ \t]|(\+|\d+[.)])([ \t]|$)|([-*_])([ \t]*\6)*[ \t]*$|=+[ \t]*$|<[a-z!/?]|\$\$|\[[^\]]+\]:|\[[ x]\]([ \t]|$)|[-:|][-:| \t]*$))/i;
const shield = (line: string) =>
  !BLOCKISH.test(line) ? line : /^( {4}| *\t)/.test(line) ? (line[0] === "\t" ? "&#9;" : "&#32;") + line.slice(1) : line.replace(/^( *)(\d+)?/, "$1$2\\");
/** A line must not become another kind of block, nor a cell end too early. */
function guard(s: string, kind: Kind) {
  const all = (test: (b: Block, i: number) => boolean) => parse(`x\n\n${kind === "li" ? "- " : kind === "h" ? "# " : ""}${s}`).blocks.slice(1).every((b, i, some) => test(b, i) && (i === some.length - 1 || /\n\s*\n/.test(b.sep)));
  if (kind === "cell") return s.replace(/(\\.|\[\[[^\]]*\]\]|(`+)(?!`).*?(?<!`)\2(?!`))|\|/g, (_, whole) => whole || "\\|");
  if (kind === "h") return all((b) => !b.post) ? s : s.replace(/#+[ \t]*$/, "\\$&");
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
export function inline(rs: Run[], kind: Kind, eol = "\n") {
  // Written once more it must be the same, or it would not be itself after the next letter.
  for (let s = once(rs, kind, eol), i = 0; ; i++) {
    const again = once(runs(s, kind, eol), kind, eol);
    if (again === s || i > 3) return s;
    s = again;
  }
}
function once(rs: Run[], kind: Kind, eol: string) {
  if (kind === "code" || kind === "raw") return rs.map((r) => r.e || r.t.replace(/\n/g, eol)).join("");
  const plain = newline(kind, eol);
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
export const kind = (b: Block): Kind => (b.type === "table" ? "cell" : b.type);
export function textOf(b: Block, c = 0, eol = "\n"): Run[] {
  const it = cells(b)[c];
  if (!it) return [];
  const k = kind(b);
  if (it.live?.text !== it.text || it.live.kind !== k) it.live = { text: it.text, kind: k, rs: runs(it.text, k, eol) };
  return it.live.rs;
}
/** The block with another text in it, or in one of its cells. */
export function withText(b: Block, c: number, some: Run[], eol = "\n"): Block {
  const k = kind(b);
  const rs = fit(some, k);
  const text = inline(rs, k, eol);
  const now = runs(text, k, eol);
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
  if (type === "li") Object.assign(b, { depth, ordered, pre: `${"  ".repeat(depth)}${ordered ? "1." : "-"} ${check === undefined ? "" : check ? "[x] " : "[ ] "}`, ...(check !== undefined && { check }) });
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

// ------------------------------------------------------------------ from other places

export function safe(address: string) {
  try {
    return /^(https?|mailto):$/.test(new URL(address).protocol) ? address : "";
  } catch {
    return "";
  }
}
/** An address as it is written after a link's name. */
export const address = (url: string) => `(${url.replace(/\s/g, encodeURIComponent).replace(/\(/g, "%28").replace(/\)/g, "%29")})`;

const SKIPPED = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|IFRAME|OBJECT|EMBED|SVG|MATH|HEAD|TITLE|META|LINK|BUTTON|INPUT|SELECT|TEXTAREA|XML)$/i;
/** Goes on in the same word. Everything else stands apart from what is beside it. */
const INLINE = /^(A|ABBR|ACRONYM|B|BDI|BDO|BIG|CITE|CODE|DATA|DEL|DFN|EM|FONT|I|INS|KBD|LABEL|MARK|NOBR|Q|S|SAMP|SMALL|SPAN|STRIKE|STRONG|SUB|SUP|TIME|TT|U|VAR|WBR|.*:.*|SCRIPT|STYLE|TEMPLATE|NOSCRIPT|META|LINK)$/;
/** Apart, but in the same line. */
const BESIDE = /^(IMG|PICTURE|VIDEO|AUDIO|CANVAS|SVG|MATH|IFRAME|OBJECT|EMBED|BUTTON|INPUT|SELECT|TEXTAREA|RUBY|RB|RT|RP|.*-.*)$/i;
type Found = Plan & { rs: Run[]; /** Code by its look only, which one line of is just words. */ look?: boolean };
/** What is around the text that is being read. */
interface Around { type?: Type; depth?: number; ordered?: boolean; at?: Partial<Found> }

function trim(some: Run[], code: boolean) {
  const rs = some.map((r) => ({ ...r }));
  const first = code ? /^\s*\n/ : /^\s+/; // the first line of code may be indented
  while (rs[0] && !(rs[0].t = rs[0].t.replace(first, ""))) rs.shift();
  while (rs.length && !(rs.at(-1)!.t = rs.at(-1)!.t.replace(/\s+$/, ""))) rs.pop();
  return rs;
}

/**
 * HTML from a web page or another program. DOMParser makes a document that runs nothing and loads nothing, and only
 * text and marks we know leave it. Words that were apart stay apart. What put them there may not be in the HTML, such as
 * the style of a box around them, but then `plain` tells: the same words as plain text.
 */
export const fromHtml = (html: string, plain = "") =>
  collect(new DOMParser().parseFromString(html, "text/html").body, { text: plain.replace(/\s+/g, " ").toLowerCase(), at: 0 }).map(make);
function collect(root: Element, plain: { text: string; at: number }): Found[] {
  const out: Found[] = [];
  let now: Found | null = null;
  /** What comes next is apart from what was last. */
  let apart = false;
  const flush = () => {
    if (now) {
      const { look, ...it } = now;
      const rs = trim(it.rs, it.type === "code");
      if (rs.length) out.push({ ...it, rs, ...(look && !letters(rs).includes("\n") && { type: "p", rs: trim(rs, false) }) });
    }
    now = null;
  };
  const text = (t: string, marks: Omit<Run, "t">, c: Around) => {
    const type = c.type ?? "p";
    if (now && now.type !== type) flush();
    now ??= { type, ...c.at, rs: [] };
    const words = t.trim().replace(/\s+/g, " ").toLowerCase();
    const i = plain.text.slice(plain.at, plain.at + words.length + 999).indexOf(words);
    // Before a full stop it is only a box around a word.
    apart &&= !/^[.,;:!?)\]}]/.test(t);
    if (words && i >= 0) {
      apart ||= plain.text[plain.at + i - 1] === " ";
      plain.at += i + words.length;
    }
    if (type === "code") t = t.replace(/\u00a0/g, " ");
    else t = t.replace(/\s+/g, " ");
    const last = now.rs.at(-1)?.t ?? " ";
    if (apart && /\S$/.test(last) && /^\S/.test(t)) t = ` ${t}`;
    else if (type !== "code" && t[0] === " " && /\s$/.test(last)) t = t.slice(1);
    if (words) apart = false;
    if (t) now.rs.push({ ...marks, t });
  };
  /** In code a block is a line. */
  const line = () => {
    if (now?.type !== "code") flush();
    else if (now.rs.length && !now.rs.at(-1)!.t.endsWith("\n")) now.rs.push({ t: "\n" });
  };
  const walk = (el: Element, marks: Omit<Run, "t">, c: Around) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        if (n.nodeValue!.trim() || now) text(n.nodeValue!, marks, c);
        continue;
      }
      if (n.nodeType !== 1) continue;
      const e = n as HTMLElement;
      const tag = e.tagName;
      const written = e.getAttribute("style") ?? "";
      // The policy of the app leaves out styles that are written in HTML, but not those that are set.
      if (written && e.style) e.style.cssText = written;
      const { display, position, cssFloat, marginLeft, marginRight, fontWeight, fontStyle, fontFamily, whiteSpace } = e.style ?? {};
      const word = /mso-list:\s*(ignore|[^;]*level(\d))/i.exec(written); // Word's lists are paragraphs
      if (display === "none" || e.hidden || (word && !word[2])) continue;
      const beside = BESIDE.test(tag) || /^inline-/.test(display) || /absolute|fixed/.test(position) || /left|right/.test(cssFloat) || parseFloat(marginLeft) > 0 || parseFloat(marginRight) > 0;
      if (beside) apart = true;
      if (SKIPPED.test(tag)) continue;
      if (tag === "BR") {
        now?.rs.push({ t: "\n" });
        continue;
      }
      if (tag === "HR") {
        flush();
        out.push({ type: "hr", rs: [] });
        continue;
      }
      if (tag === "TABLE" && c.type !== "code") {
        const { caption, rows } = e as HTMLTableElement;
        flush();
        if (caption) walk(caption, marks, c);
        flush();
        const found = [...rows].map((r) => [...r.cells].map((x) => collect(x, plain)));
        const cells = found.map((r) => r.map((some) => some.flatMap((b) => (b.cells?.flat() ?? [b.rs]).flatMap((rs) => [{ t: " " }, ...rs]).slice(b === some[0] ? 1 : 0))));
        // A cell that is merged with others has its words in the first, and the others are empty.
        const ends: number[] = []; // the row where each column is free again
        [...rows].forEach((row, i) => {
          for (let j = 0, n = 0; n < row.cells.length; j++) {
            if (ends[j]! > i) cells[i]!.splice(j, 0, []);
            else {
              const { colSpan, rowSpan } = row.cells[n++]!;
              for (let k = 0; k < colSpan; k++) ends[j + k] = Math.max(ends[j + k] ?? 0, rowSpan ? i + rowSpan : END);
              if (n < row.cells.length) cells[i]!.splice(j + 1, 0, ...Array.from({ length: colSpan - 1 }, () => []));
              j += colSpan - 1;
            }
          }
        });
        const wide = Math.max(...cells.map((r) => r.length));
        if (cells.length > 1 && wide > 1) out.push({ type: "table", cells, rs: [] });
        // One row is a line, and one column is a line for each. With more than words in them they are only places on a page.
        else if (found.flat().some((some) => some[1] || (some[0]?.type ?? "p") !== "p")) out.push(...found.flat(2));
        else now = { type: c.type ?? "p", ...c.at, rs: cells.flat().filter((rs) => rs.length).flatMap((rs, i) => (i ? [{ t: wide > 1 ? " | " : "\n" }, ...rs] : rs)) };
        flush();
        continue;
      }
      const k = { ...marks };
      if ((/^(B|STRONG)$/.test(tag) && !/^(normal|[1-4]00)$/.test(fontWeight)) || (/^(bold|[6-9]00)$/.test(fontWeight) && !/^H/.test(tag))) k.b = "**";
      if (/^(I|EM|CITE)$/.test(tag) || fontStyle === "italic") k.i = "*";
      if (/^(S|DEL|STRIKE)$/.test(tag)) k.s = "~~";
      if (/^(CODE|KBD|SAMP)$/.test(tag) && c.type !== "code") k.c = "`";
      const url = tag === "A" && safe(e.getAttribute("href") ?? "");
      if (url) k.a = address(url);
      if (beside || (INLINE.test(tag) && /^(inline|contents|)$/.test(display))) {
        walk(e, k, c);
        if (beside) apart = true;
        continue;
      }
      const heading = /^H([1-6])$/.exec(tag);
      const look = whiteSpace === "pre" && /mono|consol|courier/i.test(fontFamily);
      let d = c;
      if (c.type === "code") d = c;
      else if (heading) d = { type: "h", at: { level: Number(heading[1]) } };
      else if (word) d = { type: "li", at: { depth: Math.min(Number(word[2]) - 1, DEEPEST), ordered: /^\s*(\(?\w{1,3}[.)])/.test(e.textContent!) } };
      else if (/^[UO]L$/.test(tag)) d = { ...c, depth: Math.min((c.depth ?? -1) + 1, DEEPEST), ordered: tag === "OL" };
      else if (tag === "LI") {
        const box = e.querySelector("input[type=checkbox], [aria-checked]") ?? (e.ariaChecked ? e : null);
        d = { ...c, type: "li", at: { depth: c.depth ?? 0, ordered: !!c.ordered, ...(box?.closest("li") === e && { check: box.matches("[checked], [aria-checked=true]") }) } };
      } else if (tag === "BLOCKQUOTE") d = { type: "quote" };
      else if (tag === "PRE" || look) d = { type: "code", at: { look: look && tag !== "PRE" } };
      if (tag === "PRE" || d.type !== "code") flush();
      else line();
      walk(e, k, d);
      line();
    }
  };
  walk(root, {}, {});
  flush();
  return out;
}

// ------------------------------------------------------------------ two versions of one text

/** `put` stands where a[from..to) was. `at` is where `put` is in b. */
export interface Hunk { from: number; to: number; at: number; put: string[] }
export function hunks(a: string[], b: string[]): Hunk[] {
  let s = 0;
  let e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  if (!x.length && !y.length) return [];
  if (x.length * y.length > 4e6) return [{ from: s, to: s + x.length, at: s, put: y }];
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

/** Where a place in the old text is in the new one. */
export function follow(a: string, b: string, at: number) {
  let s = 0;
  let e = 0;
  while (s < a.length && a[s] === b[s]) s++;
  while (e < Math.min(a.length, b.length) - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return at <= s ? at : at >= a.length - e ? at + b.length - a.length : Math.min(at, b.length - e);
}
