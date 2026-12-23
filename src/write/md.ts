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
export interface Cell { pre: string; text: string }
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
}
export interface File { front: string; blocks: Block[]; end: string; eol: string }
/** What a new block is made from. */
export interface Plan { type: Type; rs?: Run[]; level?: number; depth?: number; ordered?: boolean; check?: boolean; cells?: Run[][][]; eol?: string }

const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/;
const RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const STARTS = /^ {0,3}(#{1,6}[ \t]|>|```|~~~|([-*_])([ \t]*\2){2,}[ \t]*$)/;
export const DEEPEST = 5;
const width = (s: string) => s.replace(/\t/g, "    ").length;
const lined = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const bare = (line: string) => line.replace(/\r?\n$/, "");
const blank = (line: string | undefined) => line !== undefined && !line.trim();

// ------------------------------------------------------------------ files and blocks

export function parse(src: string): File {
  const front = /^\uFEFF?(---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*)?(?:[ \t]*\r?\n)*/.exec(src)![0];
  const lines = lined(src.slice(front.length));
  const blocks: Block[] = [];
  let n = 0;
  let list: number[] = []; // how far in the open list items are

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
    if ((m = /^ {0,3}(#{1,6})[ \t]+/.exec(line))) {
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
      const w = width(m[1]!);
      while (list.length && list.at(-1)! > w) list.pop();
      if (!list.length || list.at(-1)! + 1 < w) list.push(w);
      b.type = "li";
      b.pre = m[0];
      b.depth = Math.min(list.length - 1, DEEPEST);
      b.ordered = /\d/.test(m[2]!);
      if (m[4]) b.check = /x/i.test(m[4]);
      more(goesOn);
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
      if (/^[ \t]/.test(line) && list.length) {
        b.pre = /^[ \t]+/.exec(line)![0];
        b.depth = Math.min(list.length - 1, DEEPEST);
      }
      more(goesOn);
      if (n - from > 1 && /^ {0,3}=+[ \t]*$/.test(bare(lines[n - 1]!))) b.level = 1;
      else if (n < lines.length && /^ {0,3}-+[ \t]*$/.test(bare(lines[n]!))) {
        b.level = 2;
        n++;
      }
      under = !!b.level;
      if (under) b.type = "h";
    }
    if (b.type !== "li" && !(b.type === "p" && b.pre)) list = [];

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
  const end = blocks.at(-1)?.sep ?? "";
  if (blocks.length) blocks.at(-1)!.sep = "";
  else blocks.push({ type: "p", pre: "", text: "", post: "", sep: "" });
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

/** Blocks that need no empty line between them. */
const tight = (a: Block, b: Block) =>
  (a.type === "li" && b.type === "li") || a.type === "h" || a.type === "code" || a.type === "hr" || (b.type === "h" && /^ {0,3}#/.test(b.pre)) || b.type === "code" || b.type === "li" || (b.type === "hr" && !/^ {0,3}-/.test(b.pre));
function apart(a: Block, b: Block) {
  const s = source(a);
  const { blocks } = parse(`x\n\n${s}\n${source(b)}`);
  return blocks.length > 2 && source(blocks[1]!) === s;
}
export function stringify({ front, blocks, end, eol }: File) {
  let out = front;
  blocks.forEach((b, i) => {
    out += source(b);
    const next = blocks[i + 1];
    if (!next) return;
    const breaks = b.sep.split("\n").length - 1;
    const need = breaks > 1 || tight(b, next) || apart(b, next) ? 1 : 2;
    out += breaks >= need ? b.sep : b.type === "li" && next.type === "li" ? eol : eol + eol;
  });
  return out + end;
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
    "(&(?:amp|lt|gt|quot|nbsp);)",
    "(`+)(?!`)(.+?)(?<!`)\\3(?!`)",
    "(!\\[[^\\]\\n]*\\]\\([^)\\n]*\\)|!\\[\\[[^\\]\\n]+\\]\\])",
    "\\[\\[([^\\]|\\n]+)(?:\\|([^\\]\\n]+))?\\]\\]",
    '\\[((?:\\\\.|[^\\\\[\\]\\n])+)\\](\\([^()\\s]*(?:\\([^()\\s]*\\)[^()\\s]*)*(?:[ \\t]+"[^"\\n]*")?\\))',
    "(\\*\\*|~~|\\*|(?<![\\p{L}\\p{N}_])(?:__|_))(?=\\S)",
    "(\\r?\\n)",
  ].join("|"),
  "gu",
);
const ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&nbsp;": "\u00a0" };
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
    if (!r.t.trim() && !r.c && !r.e) {
      const [p, q] = [parts[i - 1], parts[i + 1]];
      want = want.filter(([k, as]) => p?.[k] === as && q?.[k] === as && p.t.trim() && q.t.trim());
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
    else if (r.c && !/^`|`$/.test(r.t)) {
      const ticks = r.t.match(/`+/g) ?? [];
      const fence = ticks.some((t) => t.length === r.c!.length) ? "`".repeat(Math.max(...ticks.map((t) => t.length)) + 1) : r.c;
      out += fence + r.t + fence;
    } else out += escape ? r.t.replace(/[\\*_`~[\]]/g, "\\$&") : r.t;
  });
  while (open.length) close();
  return out;
}

/** Every letter with its marks, to compare what two lists of runs mean. */
function meaning(rs: Run[]) {
  let s = "";
  for (const r of rs) {
    const marks = `${r.b ? "b" : ""}${r.i ? "i" : ""}${r.s ? "s" : ""}${r.c ? "c" : ""}${r.a ?? ""}${r.w ?? ""}\u0001`;
    for (const letter of r.t) s += letter + (/\s/.test(letter) ? "\u0001" : marks);
  }
  return s;
}

const BLOCKISH = /^ {0,3}(#{1,6}[ \t]|>|```|~~~|[-*+][ \t]|\d+[.)][ \t]|([-*_])([ \t]*\2){2,}[ \t]*$|=+[ \t]*$|-+[ \t]*$|<[a-z!/?]|\$\$)/i;
const BREAK = { quote: /^\r?\n {0,3}> ?$/, li: /^\r?\n[ \t]*$/ };
/** Runs as Markdown. It is read back to check it: escapes are added only when the text would otherwise mean something else. */
export function inline(rs: Run[], kind: Kind, eol = "\n") {
  if (kind === "code" || kind === "raw") return rs.map((r) => r.e || r.t.replace(/\n/g, eol)).join("");
  if (kind === "h") rs = rs.map((r) => (/\n/.test(r.t) ? { ...r, t: r.t.replace(/\n/g, " "), e: undefined } : r)); // one line
  const plain = newline(kind, eol);
  const fits = kind === "quote" || kind === "li" ? BREAK[kind] : /^\r?\n$/;
  rs = rs
    .map((r) => (r.t === "\n" && r.e && !fits.test(r.e) ? { ...r, e: undefined } : r)) // moved here from another kind of block
    .filter((r) => r.t)
    .flatMap((r) => (r.e || plain === "\n" ? [r] : r.t.split(/(\n)/).filter(Boolean).map((t) => ({ ...r, t, ...(t === "\n" && { e: plain }) }))));

  const want = meaning(rs);
  const styled = (i: string) => rs.map((r) => ({ ...r, b: r.b && "**", i: r.i && i }));
  const tries = [() => write(rs), () => write(styled("*")), () => write(styled("_"), true)];
  let s: string | undefined;
  for (const attempt of tries) {
    const out = attempt();
    if (meaning(runs(out, kind, eol)) !== want) continue;
    s = out;
    break;
  }
  s ??= write(styled("*"), true);
  if (kind === "cell") return s.replace(/\r?\n/g, " ").replace(/(\\.|\[\[[^\]]*\]\]|`[^`]*`)|\|/g, (_, whole) => whole || "\\|");
  if (kind !== "p") return s;
  // A line of a paragraph must not become another kind of block.
  return s.replace(/^( {4,}|\t)[ \t]*/, "").split(/(\r?\n)/).map((l) => (BLOCKISH.test(l) ? l.replace(/^( *)(\d+)?/, "$1$2\\") : l)).join("");
}

// ------------------------------------------------------------------ new blocks

/** A new block, written the way Minna writes. */
export function make({ type, rs = [], level = 1, depth = 0, ordered = false, check, cells = [], eol = "\n" }: Plan): Block {
  const b: Block = { type, pre: "", text: "", post: "", sep: "" };
  if (type === "h") Object.assign(b, { level, pre: `${"#".repeat(level)} ` });
  if (type === "li") Object.assign(b, { depth, ordered, pre: `${"  ".repeat(depth)}${ordered ? "1." : "-"} ${check === undefined ? "" : check ? "[x] " : "[ ] "}`, ...(check !== undefined && { check }) });
  if (type === "quote") b.pre = "> ";
  if (type === "hr") b.pre = "***";
  if (type === "code") {
    const ticks = rs.map((r) => r.t).join("").match(/`+/g) ?? [];
    const fence = "`".repeat(Math.max(3, ...ticks.map((x) => x.length + 1)));
    b.pre = fence + eol;
    b.post = eol + fence;
  }
  if (type === "table") {
    const wide = Math.max(...cells.map((r) => r.length));
    b.rows = cells.map((r, i) => ({
      cells: Array.from({ length: wide }, (_, j) => ({ pre: j ? " | " : "| ", text: inline(r[j] ?? [], "cell") })),
      post: ` |${i ? "" : `${eol}|${" --- |".repeat(wide)}`}${i < cells.length - 1 ? eol : ""}`,
    }));
  } else b.text = inline(rs, type, eol);
  return b;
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
const BLOCK = /^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE|PRE|TABLE|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|FIGURE|FIGCAPTION|DL|DT|DD|HR|NAV|ADDRESS|DETAILS|SUMMARY)$/;
type Found = Plan & { rs: Run[] };
/** What is around the text that is being read. */
interface Around { type?: Type; depth?: number; ordered?: boolean; at?: Partial<Plan> }

function trim(some: Run[]) {
  const rs = some.map((r) => ({ ...r }));
  while (rs[0] && !(rs[0].t = rs[0].t.replace(/^\s+/, ""))) rs.shift();
  while (rs.length && !(rs.at(-1)!.t = rs.at(-1)!.t.replace(/\s+$/, ""))) rs.pop();
  return rs;
}

/**
 * HTML from a web page or another program. DOMParser makes a document that runs nothing and loads nothing, and only
 * text and marks we know leave it.
 */
export const fromHtml = (html: string) => collect(new DOMParser().parseFromString(html, "text/html").body).map(make);
function collect(root: Element): Found[] {
  const out: Found[] = [];
  let now: Found | null = null;
  const flush = () => {
    const rs = now ? trim(now.rs) : [];
    if (now && rs.length) out.push({ ...now, rs });
    now = null;
  };
  const text = (t: string, marks: Omit<Run, "t">, c: Around) => {
    now ??= { type: c.type ?? "p", ...c.at, rs: [] };
    if (now.type !== "code") {
      t = t.replace(/[ \t\r\n\u00a0]+/g, " ");
      if (t[0] === " " && /\s$/.test(now.rs.at(-1)?.t ?? " ")) t = t.slice(1);
    }
    if (t) now.rs.push({ ...marks, t });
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
      const style = e.getAttribute("style") ?? "";
      if (SKIPPED.test(tag) || /display:\s*none|mso-list:\s*ignore/i.test(style) || e.hidden) continue;
      if (tag === "BR") {
        now?.rs.push({ t: "\n" });
        continue;
      }
      if (tag === "HR") {
        flush();
        out.push({ type: "hr", rs: [] });
        continue;
      }
      if (tag === "TABLE") {
        const cells = [...(e as HTMLTableElement).rows].map((r) => [...r.cells].map((x) => collect(x).flatMap((b, i) => (i ? [{ t: " " }, ...b.rs] : b.rs))));
        if (cells.length > 1 && cells[0]!.length > 1) {
          flush();
          out.push({ type: "table", cells, rs: [] });
          continue;
        }
      }
      const weight = /font-weight:\s*(\w+)/i.exec(style)?.[1] ?? "";
      const k = { ...marks };
      if ((/^(B|STRONG)$/.test(tag) && !/^(normal|[1-4]00)$/.test(weight)) || (/^(bold|[6-9]00)$/.test(weight) && !/^H/.test(tag))) k.b = "**";
      if (/^(I|EM|CITE)$/.test(tag) || /font-style:\s*italic/i.test(style)) k.i = "*";
      if (/^(S|DEL|STRIKE)$/.test(tag)) k.s = "~~";
      if (/^(CODE|KBD|SAMP)$/.test(tag) && c.type !== "code") k.c = "`";
      const url = tag === "A" && safe(e.getAttribute("href") ?? "");
      if (url) k.a = address(url);
      if (!BLOCK.test(tag)) {
        walk(e, k, c);
        continue;
      }
      flush();
      const heading = /^H([1-6])$/.exec(tag);
      const word = /mso-list:[^;]*level(\d)/i.exec(style); // Word's lists are paragraphs
      let d = c;
      if (heading) d = { type: "h", at: { level: Number(heading[1]) } };
      else if (word) d = { type: "li", at: { depth: Math.min(Number(word[1]) - 1, DEEPEST), ordered: /^\s*(\(?\w{1,3}[.)])/.test(e.textContent!) } };
      else if (/^[UO]L$/.test(tag)) d = { ...c, depth: Math.min((c.depth ?? -1) + 1, DEEPEST), ordered: tag === "OL" };
      else if (tag === "LI") d = { ...c, type: "li", at: { depth: c.depth ?? 0, ordered: !!c.ordered } };
      else if (tag === "BLOCKQUOTE") d = { type: "quote" };
      else if (tag === "PRE") d = { type: "code" };
      walk(e, k, d);
      flush();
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

/** The same paragraph, changed on both sides. "" if it was taken away. */
export interface Clash { mine: string; theirs: string }
/** Blocks `put` stand where blocks [from, to) were. */
export interface Swap { from: number; to: number; put: Block[] }
/**
 * Puts what others did since `base` into `mine`, by whole blocks. Where both changed the same block mine stays, and the
 * other version is in the answer. Whoever shows `mine` makes the changes: they come last first, so earlier places hold.
 */
export function weave(base: string[], mine: File, theirs: File, swap: (s: Swap) => void): Clash[] {
  const A = hunks(base, mine.blocks.map(source)).flatMap(each);
  const others = theirs.blocks.map(source);
  const swaps: Swap[] = [];
  const clashes: Clash[] = [];
  const crosses = (a: Hunk, h: Hunk) =>
    (a.from < h.to && h.from < a.to) || (a.from === h.from && a.to === h.to) || (a.from === a.to && a.from > h.from && a.from < h.to) || (h.from === h.to && h.from > a.from && h.from < a.to);
  for (const h of hunks(base, others).flatMap(each)) {
    const hit = A.find((a) => crosses(a, h));
    const shift = A.filter((a) => a.to <= h.from && a !== hit).reduce((n, a) => n + a.put.length - (a.to - a.from), 0);
    const put = theirs.blocks.slice(h.at, h.at + h.put.length);
    if (!hit) swaps.push({ from: h.from + shift, to: h.to + shift, put });
    else if (hit.put.join("\0") !== h.put.join("\0")) clashes.push({ mine: hit.put.join("\n\n"), theirs: stringify({ front: "", blocks: put, end: "", eol: theirs.eol }) });
  }
  for (const s of swaps.reverse()) swap(s);
  for (const [i, j] of pairs(mine.blocks.map(source), others)) {
    const { sep } = theirs.blocks[j]!;
    if (mine.blocks[i]!.sep !== sep) mine.blocks[i] = { ...mine.blocks[i]!, sep };
  }
  Object.assign(mine, { front: theirs.front, end: theirs.end, eol: theirs.eol });
  return clashes;
}
/** The same for texts that no editor shows. */
export function merge(base: string, mine: string, theirs: string): { text: string; clashes: Clash[] } {
  if (mine === base || mine === theirs) return { text: theirs, clashes: [] };
  if (theirs === base) return { text: mine, clashes: [] };
  const file = parse(mine);
  const clashes = weave(parse(base).blocks.map(source), file, parse(theirs), ({ from, to, put }) => void file.blocks.splice(from, to - from, ...put));
  return { text: stringify(file), clashes };
}

/** Where a place in the old text is in the new one. */
export function follow(a: string, b: string, at: number) {
  let s = 0;
  let e = 0;
  while (s < a.length && a[s] === b[s]) s++;
  while (e < Math.min(a.length, b.length) - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return at <= s ? at : at >= a.length - e ? at + b.length - a.length : Math.min(at, b.length - e);
}
