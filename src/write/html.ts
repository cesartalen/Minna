/** What is pasted from other places, as blocks. */
import { DEEPEST, END, letters, make, type Plan, type Run, stepped, stringify, type Type } from "./md.ts";

export function safe(address: string) {
  try {
    return /^(https?|mailto):$/.test(new URL(address).protocol) ? address : "";
  } catch {
    return "";
  }
}
/** An address that can be opened from a page: on the web, not too long, and with nothing that hides where it leads. Else "". */
export function web(address: string) {
  if (!/^https?:/i.test(address) || !safe(address)) return "";
  const { username, password, href } = new URL(address);
  return username || password || href.length > 2000 ? "" : href;
}
/** The address in what is written after a link's name, without the signs that Markdown needs. */
export function leads(as: string) {
  const [, angle, bare = ""] = /^\((?:<([^<>\n]*)>|(\S*?))(?:\s.*)?\)$/.exec(as) ?? [];
  return (angle ?? bare).replace(/\\([!-/:-@[-`{-~])|&#?\w+;/g, (all, sign?: string) => {
    if (sign) return sign;
    const box = document.createElement("textarea");
    box.innerHTML = all;
    return box.value;
  });
}
/** An address as it is written after a link's name. */
export const address = (url: string) => `(${url.replace(/\s/g, encodeURIComponent).replace(/\(/g, "%28").replace(/\)/g, "%29")})`;

const SKIPPED = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|IFRAME|OBJECT|EMBED|SVG|MATH|HEAD|TITLE|META|LINK|BUTTON|INPUT|SELECT|TEXTAREA|XML)$/i;
/** Goes on in the same word. Everything else stands apart from what is beside it. */
const INLINE = /^(A|ABBR|ACRONYM|B|BDI|BDO|BIG|CITE|CODE|DATA|DEL|DFN|EM|FONT|I|INS|KBD|LABEL|MARK|NOBR|Q|S|SAMP|SMALL|SPAN|STRIKE|STRONG|SUB|SUP|TIME|TT|U|VAR|WBR|.*:.*|SCRIPT|STYLE|TEMPLATE|NOSCRIPT|META|LINK)$/;
/** Apart, but in the same line. */
const BESIDE = /^(IMG|PICTURE|VIDEO|AUDIO|CANVAS|SVG|MATH|IFRAME|OBJECT|EMBED|BUTTON|INPUT|SELECT|TEXTAREA|RUBY|RB|RT|RP|.*-.*)$/i;
/** Is what it is wherever it stands. */
const BLOCK = /^(H[1-6]|P|[UO]L|LI|BLOCKQUOTE|PRE)$/;
type Found = Plan & { rs: Run[]; /** Code by its look only, which one line of is just words. */ look?: boolean };
/** What is around the text that is being read. */
interface Around { type?: Type; depth?: number; ordered?: boolean; at?: Partial<Found> }

function trim(some: Run[], code: boolean) {
  const rs = some.map((r) => ({ ...r }));
  const first = code ? /^\s*\n/ : /^\s+/; // the first line of code may be indented
  while (rs[0] && !(rs[0].t = rs[0].t.replace(first, ""))) rs.shift();
  while (rs.length && !(rs.at(-1)!.t = rs.at(-1)!.t.trimEnd())) rs.pop();
  return rs;
}

/** Cells in a row that merged ones are followed through, and cells in a table. Nobody reads a larger one, and a few signs of HTML can ask for millions. */
const WIDEST = 100, CELLS = 20_000;
/** Puts an empty cell in `cells` wherever one that is merged with others reaches, so that the rest stand in their columns. */
function spread(rows: HTMLTableRowElement[], cells: Run[][][]) {
  const ends: number[] = []; // the row where each column is free again
  rows.forEach((row, i) => {
    for (let j = 0, n = 0; n < row.cells.length && j < WIDEST; j++) {
      if (ends[j]! > i) {
        cells[i]!.splice(j, 0, []);
        continue;
      }
      const { colSpan, rowSpan } = row.cells[n++]!;
      for (let k = 0; k < colSpan; k++) ends[j + k] = Math.max(ends[j + k] ?? 0, rowSpan ? i + rowSpan : END);
      if (n < row.cells.length) cells[i]!.splice(j + 1, 0, ...Array.from({ length: Math.min(colSpan, WIDEST) - 1 }, () => []));
      j += colSpan - 1;
    }
  });
}

/**
 * HTML from a web page or another program. DOMParser makes a document that runs nothing and loads nothing, and only
 * text and marks we know leave it. Words that were apart stay apart. What put them there may not be in the HTML, such as
 * the style of a box around them, but then `plain` tells: the same words as plain text.
 */
export const fromHtml = (html: string, plain = "") =>
  collect(new DOMParser().parseFromString(html, "text/html").body, { text: plain.replace(/\s+/g, " ").toLowerCase(), at: 0 }).map(make);
/** Signs that nobody sees: they turn the direction of the text, or say something only to a program that reads it. */
export const UNSEEN = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;
const MOST = 200_000;
/** Words from a page on the web as Markdown, and whether all are there. Nothing in it is HTML, and not even a line that looks like one is a question to practise. */
export function asText(html: string, plain: string) {
  let fence = "";
  const parts: { code: boolean; lines: string[] }[] = [];
  const blocks = fromHtml(html.replace(UNSEEN, ""), plain.replace(UNSEEN, ""));
  for (const line of stringify({ front: "", blocks, end: "", eol: "\n" }).split("\n")) {
    const [, mark = "", more = ""] = /^(?:[\s>]|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    const code = !!(fence || mark);
    if (!fence) fence = mark;
    else if (mark.startsWith(fence) && !more.trim()) fence = "";
    if (parts.at(-1)?.code !== code) parts.push({ code, lines: [] });
    parts.at(-1)!.lines.push(line);
  }
  const all = parts.map(({ code, lines }) => {
    const text = lines.join("\n");
    if (code) return text;
    const words = text.replace(/ ::(?= )/g, " \\::").replace(/^((?:[\s>]|[-*+]\s|\d+[.)]\s|#+\s|\[[ x]\]\s)*[QA]):/gim, "$1\\:");
    return stepped(words, (sign, at) => (sign === "<" && /[a-z!/?]/i.test(words[at + 1] ?? "") ? "\\<" : sign));
  }).join("\n");
  if (all.length <= MOST) return { text: all, whole: true };
  // Between two paragraphs, or else between two lines.
  const end = all.lastIndexOf("\n\n", MOST);
  return { text: all.slice(0, end > 0 ? end : Math.max(all.lastIndexOf("\n", MOST), 0) || MOST), whole: false };
}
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
      const inline = INLINE.test(tag) && /^(inline|contents|)$/.test(display);
      const moved = /absolute|fixed/.test(position) || /left|right/.test(cssFloat) || parseFloat(marginLeft) > 0 || parseFloat(marginRight) > 0;
      const beside = BESIDE.test(tag) || (inline && moved) || (/^inline-/.test(display) && !BLOCK.test(tag));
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
        spread([...rows], cells);
        const wide = Math.max(...cells.map((r) => r.length));
        if (cells.length > 1 && wide > 1 && cells.length * wide <= CELLS) out.push({ type: "table", cells, rs: [] });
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
      if (beside || inline) {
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
