// What stands in the margin of a PDF is an ordinary note, with one line of a list for each:
//
//   ---
//   pdf: "[[Manual.pdf]]"
//   ---
//   # Notes on Manual
//
//   - [[Manual.pdf#page=3&at=12,45|Page 3]] “the chosen words” What somebody thinks of them.
//
// `at` is how far from the left and from the top of the page, in hundredths. Words that are found on the page are marked there, and the
// note stands beside them: then `at` can be left out. More lines of the same note are indented deeper than its "-". What it says begins
// on such a line if it begins with a quotation mark, and no words were chosen. Signs that end a link are written as %5D and the like.

const LINE = /^(\s*)[-*+]\s+\[\[([^\]|#]+)#([^\]|]*)(?:\|[^\]]*)?\]\]\s*(?:“([^”]*)”|"([^"]*)")?[ \t]*(.*)$/;

export const encode = (path) => path.replace(/%(?=[\da-f]{2})|[#|[\]]/gi, encodeURIComponent);
export const decode = (link) => link.replace(/%(?:25|23|7c|5b|5d)/gi, decodeURIComponent);

/** "page=3&at=12,45" */
export function place(text) {
  const has = new URLSearchParams(text);
  const at = (has.get("at") ?? "").split(",").map(Number);
  return { page: Math.trunc(+has.get("page")) || 0, at: at.length === 2 && at.every((n) => n >= 0 && n <= 100) ? at : undefined };
}

const deep = (line) => /^\s*/.exec(line)[0].length;
/** The notes in `text` on the file that `isIt` says yes to. `raw` is what they are written as, from the line `line` on. */
export function read(text, isIt) {
  const lines = text.split(/\r?\n/), all = [];
  for (let i = 0; i < lines.length; i++) {
    const m = LINE.exec(lines[i]);
    if (!m || !isIt(decode(m[2].trim()))) continue;
    const { page, at } = place(m[3]);
    if (page < 1) continue;
    const line = i, own = m[1].length, words = [m[6]];
    for (;;) {
      // An empty line belongs to it when more of it follows.
      let k = i + 1;
      while (k < lines.length && !lines[k].trim()) k++;
      if (k === lines.length || deep(lines[k]) <= own || LINE.test(lines[k])) break;
      while (i < k) words.push(lines[++i].slice(own).replace(/^(?: {1,2}|\t)/, "").trimEnd());
    }
    all.push({ page, at, quote: m[4] ?? m[5] ?? "", text: tidy(words.join("\n")), raw: lines.slice(line, i + 1).join("\n"), line });
  }
  return all;
}
/** Without empty lines around it. */
export const tidy = (text) => text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();

const flat = (s) => s.replace(/\s+/g, " ").trim();
/** Words that are chosen on a page, as one line. A word that was divided at the end of a line is whole again. */
export const chosen = (s) => flat(s.replace(/(\p{Ll})-\s*\n\s*(?=\p{Ll})/gu, "$1")).replace(/[“”]/g, '"').replace(/\[(?=\[)/g, "[ ");

/** `was`: what it was written as, whose place in a list it keeps. */
export function write({ page, at, quote, text }, name, was = "") {
  const [, own, sign] = /^(\s*)([-*+]\s+)/.exec(was) ?? ["", "", "- "];
  const link = `[[${encode(name)}#page=${page}${at ? `&at=${at.map(Math.round)}` : ""}|Page ${page}]]`;
  const words = tidy(text).split(/\r?\n/).map((s, i) => (i && s.trim() ? `${own}  ${s.trimEnd()}` : s.trimEnd()));
  if (!quote && /^\s*["“]/.test(words[0])) words[0] = `\n${own}  ${words[0].trimStart()}`;
  return own + sign + [link, quote && `“${quote}”`, words.join("\n")].filter(Boolean).join(" ").replace(/ \n/, "\n");
}

export const begin = (name, title) => `---\npdf: "[[${encode(name)}]]"\n---\n# Notes on ${title}\n\n`;
/** `text` with all links to one file leading to another. */
export const moved = (text, from, to) => text.replace(/\[\[([^\]|#]+)(?=[\]|#])/g, (all, link) => (decode(link.trim()) === from ? `[[${encode(to)}` : all));

/** `text` with `was` written as `next`, a new one where its page comes, or `was` gone. Nothing if there is nothing to do.
 *  If `was` is not there just as it was, somebody else has changed it: theirs stays, and `next` is one of its own. */
export function put(text, was, next, name, isIt) {
  const lines = text.split("\n"), all = read(text, isIt); // a "\r" stays at the end of its line
  const there = was && all.find((n) => n.raw === was.raw);
  if (!next && !there) return;
  const line = next && write(next, name, there?.raw);
  if (there && line === there.raw) return;
  const splice = (from, count, above = "", below = "") => {
    const cr = /\r$/.test(lines[from - 1] ?? lines[0]) || (from === lines.length && /\r$/.test(lines[from - 2] ?? "")) ? "\r" : "";
    if (cr && from === lines.length && from) lines[from - 1] = lines[from - 1].replace(/\r?$/, cr);
    lines.splice(from, count, ...(line ? (above + line + below).split("\n").map((s) => s + cr) : []));
    lines.push(lines.pop().replace(/\r$/, ""));
  };
  if (there) splice(there.line, there.raw.split("\n").length);
  else {
    const y = (n) => n.at?.[1] ?? 0;
    const after = all.find((n) => !deep(n.raw) && (n.page > next.page || (n.page === next.page && y(n) > y(next)))), last = all.at(-1);
    if (after) splice(after.line, 0);
    else if (last) {
      let to = last.line + last.raw.split("\n").length;
      // Not in the midst of a list that somebody has around it, whose lines would be taken for its own.
      for (let k = to; k < lines.length && (!lines[k].trim() || deep(lines[k])); k++) if (lines[k].trim()) to = k + 1;
      splice(to, 0);
    }
    else {
      let end = lines.length;
      while (end && !lines[end - 1].trim()) end--;
      splice(end, lines.length - end, "\n", "\n");
    }
  }
  const done = lines.join("\n");
  return done === text ? undefined : done;
}

/** The words of a page, made of `parts` { str, hasEOL }, as they are looked for: small letters, one space, no divided words.
 *  `where` has the part and the place in it of each letter. */
export function fold(parts) {
  let text = "";
  const where = [];
  const add = (s, i, k) => {
    for (const c of s) for (let n = 0; n < c.length; n++) where.push([i, k]);
    text += s;
  };
  parts.forEach(({ str, hasEOL }, i) => {
    for (let k = 0; k < str.length; k++) {
      const c = str[k].replace(/[“”]/, '"');
      if (/\s/.test(c)) text && !text.endsWith(" ") && add(" ", i, k);
      else if (c === "[" && text.endsWith("[ ")) (text = text.slice(0, -1)), where.pop(), add(c, i, k); // see `chosen`
      else add(c.toLowerCase(), i, k);
    }
    if (!hasEOL || !text) return;
    const next = parts.slice(i + 1).find((p) => p.str.trim())?.str.trim()[0] ?? "";
    if (/\p{Ll}-$/u.test(text) && /\p{Ll}/u.test(next)) {
      text = text.slice(0, -1);
      where.pop();
    } else if (!text.endsWith(" ")) add(" ", i, str.length);
  });
  return { text, where };
}
export const folded = (s) => fold([{ str: s.trim() }]).text;

/** Where `words`, folded, begin in `text`. */
export function seek(text, words) {
  const all = [];
  if (words) for (let i = text.indexOf(words); i >= 0; i = text.indexOf(words, i + words.length)) all.push(i);
  return all;
}
