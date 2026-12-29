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
// note stands beside them: then `at` can be left out. More lines of the same note are indented below it.

const LINE = /^\s*[-*+]\s+\[\[([^\]|#]+)#([^\]|]*)(?:\|[^\]]*)?\]\]\s*(?:“([^”]*)”|"([^"]*)")?[ \t]*(.*)$/;

/** "page=3&at=12,45" */
export function place(text) {
  const has = new URLSearchParams(text);
  const at = (has.get("at") ?? "").split(",").map(Number);
  return { page: Math.trunc(+has.get("page")) || 0, at: at.length === 2 && at.every((n) => n >= 0 && n <= 100) ? at : undefined };
}

/** The notes in `text` on the file that `isIt` says yes to. `raw` is what they are written as. */
export function read(text, isIt) {
  const lines = text.split(/\r?\n/), all = [];
  for (let i = 0; i < lines.length; i++) {
    const m = LINE.exec(lines[i]);
    if (!m || !isIt(m[1].trim())) continue;
    const { page, at } = place(m[2]);
    if (page < 1) continue;
    const from = i, words = [m[5]];
    while (/^\s+\S/.test(lines[i + 1] ?? "") && !LINE.test(lines[i + 1])) words.push(lines[++i].trim());
    all.push({ page, at, quote: m[3] ?? m[4] ?? "", text: words.join("\n").trim(), raw: lines.slice(from, i + 1).join("\n") });
  }
  return all;
}

const flat = (s) => s.replace(/\s+/g, " ").trim();
/** Words that are chosen on a page, as one line. A word that was divided at the end of a line is whole again. */
export const chosen = (s) => flat(s.replace(/(\p{Ll})-\s*\n\s*(?=\p{Ll})/gu, "$1")).replace(/[“”]/g, '"').replace(/\[\[/g, "[ [");

export function write({ page, at, quote, text }, name) {
  const link = `[[${name}#page=${page}${at ? `&at=${at.map(Math.round)}` : ""}|Page ${page}]]`;
  return [`- ${link}`, quote && `“${quote}”`, text.trim().split(/\s*\n\s*/).join("\n  ")].filter(Boolean).join(" ");
}

export const begin = (name, title) => `---\npdf: "[[${name}]]"\n---\n# Notes on ${title}\n\n`;

/** `text` with `was` written as `next`, a new one where its page comes, or `was` gone. Nothing if there is nothing to do. */
export function put(text, was, next, name, isIt) {
  const end = text.includes("\r\n") ? "\r\n" : "\n";
  const now = text.replace(/\r\n/g, "\n"), all = read(now, isIt);
  const there = was && (all.find((n) => n.raw === was.raw) ?? all.find((n) => n.page === was.page && n.quote === was.quote && `${n.at}` === `${was.at}`));
  const line = next && write(next, name);
  if (was && !there && !next) return;
  const lines = now.split("\n");
  const at = (raw) => {
    const some = raw.split("\n");
    return [lines.findIndex((_, i) => some.every((s, k) => lines[i + k] === s)), some.length];
  };
  if (there) lines.splice(...at(there.raw), ...(line ? line.split("\n") : []));
  else {
    const y = (n) => n.at?.[1] ?? 0;
    const after = all.find((n) => n.page > next.page || (n.page === next.page && y(n) > y(next)));
    if (after) lines.splice(at(after.raw)[0], 0, ...line.split("\n"));
    else if (all.length) {
      const [from, count] = at(all.at(-1).raw);
      lines.splice(from + count, 0, ...line.split("\n"));
    } else {
      while (lines.length && !lines.at(-1)) lines.pop();
      lines.push("", ...line.split("\n"), "");
    }
  }
  const done = lines.join("\n");
  return done === now ? undefined : done.replace(/\n/g, end);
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
      const c = str[k];
      if (/\s/.test(c)) text && !text.endsWith(" ") && add(" ", i, k);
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
