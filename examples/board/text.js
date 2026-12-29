// A note as a board: its headings are columns, and the items of the lists below them are cards. Every change is made in the lines it is
// about, and all other lines stay as they are, byte for byte.

const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))??(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const UNDER = /^ {0,3}(=+|-+)[ \t]*$/;
const BOX = /^\[([ xX])\](?:[ \t]+|$)/;
// HTML that is a block of its own, until the next empty line. A tag among words is part of a paragraph.
const HTML = /^ {0,3}<(?:[!?]|(?:pre|script|style|textarea)(?:[\s>]|$)|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$))/i;
const TAG = /^ {0,3}<(?:\/[a-z][\w-]*\s*|[a-z][\w-]*(?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?)>\s*$/i;
const blank = (line) => !line?.trim();
/** Something begins here that is no more words of the paragraph above. */
const begins = (line) => ITEM.test(line) || HEADING.test(line) || FENCE.test(line) || RULE.test(line) || /^ {0,3}>/.test(line) || HTML.test(line);

const split = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const bare = (line) => line.replace(/\r?\n$/, "");
/** Without the first `n` columns, if they are only room. A tab goes to the next fourth. */
function dedent(line, n) {
  let [i, at] = [0, 0];
  while (at < n && /[ \t]/.test(line[i] ?? "")) at += line[i++] === "\t" ? 4 - (at % 4) : 1;
  return { rest: " ".repeat(Math.max(0, at - n)) + line.slice(i), room: at };
}

/** The end of the item that begins at `from`: all that is indented below it, and the words that go on in its last paragraph. */
function itemEnd(lines, from, inside, first) {
  let end = from + 1;
  let [fence, gap] = ["", false];
  let words = !begins(first);
  for (let i = from + 1; i < lines.length; i++) {
    const line = lines[i];
    if (blank(line)) {
      gap = true;
      continue;
    }
    const { rest, room } = dedent(line, inside);
    if (room < inside && (gap || fence || !words || begins(line))) break;
    const mark = FENCE.exec(rest.trimStart())?.[1];
    if (fence) fence = mark?.startsWith(fence) && !rest.trim().replaceAll(fence[0], "") ? "" : fence;
    else fence = mark ?? "";
    words = !fence && !mark && !HEADING.test(rest) && !RULE.test(rest);
    gap = false;
    end = i + 1;
  }
  return end;
}

/** `{ lines, columns: [{ title, level, at, from, to, cards: [{ from, to, text, done, key, … }] }] }`. Lines are counted from 0, and `to` is
 *  the one after. `done` is undefined for a card without a box, and `key` finds the same card again when others have changed the note. */
export function read(text) {
  const all = split(text);
  const lines = all.map(bare);
  const columns = [{ title: "", level: 0, at: -1, from: 0, to: 0, cards: [] }];
  const seen = new Map();
  let i = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) i = end + 1;
  }
  columns[0].from = i;
  const until = (ends) => {
    while (++i < lines.length && !ends(lines[i]));
  };
  let words = false; // in a paragraph
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE.exec(line)?.[1];
    const heading = HEADING.exec(line);
    const under = !words && !blank(line) && !begins(line) && !/^( {4}|\t)/.test(line) && UNDER.exec(lines[i + 1] ?? "")?.[1];
    const item = !RULE.test(line) && ITEM.exec(line);
    if (heading || under) {
      columns.at(-1).to = i;
      const from = i + (under ? 2 : 1);
      columns.push({ title: under ? line.trim() : (heading[2] ?? "").trim(), level: under ? (under[0] === "=" ? 1 : 2) : heading[1].length, at: i, from, to: 0, cards: [] });
      i = from;
      words = false;
    } else if (fence) {
      until((l) => FENCE.exec(l)?.[1].startsWith(fence) && !l.trim().replaceAll(fence[0], ""));
      i++;
      words = false;
    } else if (/^ {0,3}<!--/.test(line)) {
      if (!line.includes("-->")) until((l) => l.includes("-->"));
      i++;
      words = false;
    } else if (HTML.test(line) || (!words && TAG.test(line))) until(blank);
    else if (item && !(words && (!item[4] || !/^([-*+]|1[.)])$/.test(item[2])))) {
      const [, room, mark, space, rest] = item;
      const inside = room.length + mark.length + (rest && space.length < 5 ? space.length : 1);
      const box = BOX.exec(rest);
      const to = itemEnd(lines, i, inside, rest);
      const raw = all.slice(i, to).join("").trimEnd();
      const nth = (seen.get(raw) ?? 0) + 1;
      seen.set(raw, nth);
      columns.at(-1).cards.push({
        from: i,
        to,
        indent: room.length,
        inside,
        mark,
        box: box?.[0] ?? "",
        head: line.slice(0, line.length - rest.length + (box?.[0].length ?? 0)),
        done: box ? box[1] !== " " : undefined,
        text: [rest.slice(box?.[0].length ?? 0), ...lines.slice(i + 1, to).map((l) => dedent(l, inside).rest)].join("\n"),
        key: `${nth} ${raw}`,
      });
      i = to;
      words = false;
    } else {
      words = !blank(line) && !RULE.test(line) && !/^ {0,3}>/.test(line);
      i++;
    }
  }
  columns.at(-1).to = lines.length;
  // The only heading of the first level is the title of the note.
  const tops = columns.filter((c) => c.level === 1);
  const title = tops.length === 1 && columns[1] === tops[0] && columns.length > 2 ? tops[0] : undefined;
  return { lines: all, columns: columns.filter((c) => (c === columns[0] || c === title ? c.cards.length : true)) };
}

/** Which column it is now: the one in the same place, if it still has the name, else the first with that name. -1: none. */
export const where = (columns, at, title) => (columns[at]?.title === title ? at : columns.findIndex((c) => c.title === title));
export const find = (board, key) => {
  for (const column of board.columns) for (const card of column.cards) if (card.key === key) return { column, card };
};

/** Lets `run` change the lines, and gives the new text. `more`: how many cards there will then be more. A last line without an end stays so. */
function edit(text, more, run, moved = false) {
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  const whole = !text || text.endsWith("\n");
  const from = whole ? text : text + eol;
  const board = read(from);
  run(board, eol);
  const next = board.lines.join("");
  // Looked at again as a reader does, since a note can be odd in ways that nobody has thought of.
  const [was, now] = [read(from), read(next)];
  const texts = (b) => b.columns.flatMap((c) => c.cards.map((x) => x.text.replace(/\s+/g, " ").trim())).sort();
  const titles = (b) => b.columns.flatMap((c) => c.title || []);
  if (texts(now).length !== texts(was).length + more || (moved && `${texts(now)}` !== `${texts(was)}`) || titles(was).some((t, i) => t !== titles(now)[i])) throw new Error("the text of this note cannot take that change");
  return whole ? next : next.slice(0, -eol.length);
}
const between = ({ lines }, a, b) => (a && b && lines.slice(a.to, b.from).every(blank) ? lines.slice(a.to, b.from) : undefined);

function take(board, { cards }, card, eol) {
  const i = cards.indexOf(card);
  const [before, after] = [cards[i - 1], cards[i + 1]];
  const [from, to] = between(board, card, after) ? [card.from, after.from] : between(board, before, card) ? [before.to, card.to] : [card.from, card.to];
  // A line under words would make a heading of them.
  const keep = !blank(board.lines[from - 1]) && UNDER.test(bare(board.lines[to] ?? "")) ? [eol] : [];
  return board.lines.splice(from, to - from, ...keep);
}
/** Puts lines of a card in a column, before the card `next` or last. */
function put(board, column, next, chunk, eol) {
  const { lines } = board;
  const { cards } = column;
  const k = next ? cards.indexOf(next) : cards.length;
  const gap = between(board, cards[k - 1], next) ?? between(board, cards[0], cards[1]) ?? [];
  if (next) return void lines.splice(next.from, 0, ...chunk, ...gap);
  let [at, before] = [cards.at(-1)?.to, gap];
  if (at === undefined) {
    at = column.to;
    while (at > column.from && blank(lines[at - 1])) at--;
    before = at > column.from ? [eol] : [];
  }
  const after = blank(lines[at]) || begins(bare(lines[at])) ? [] : [eol];
  lines.splice(at, 0, ...before, ...chunk, ...after);
}
/** The lines moved in or out, so that a card is beside its neighbours and not inside one of them. */
const shift = (chunk, by) =>
  chunk.map((l) => {
    if (!by || blank(l)) return l;
    if (!/^ *\t/.test(l)) return by > 0 ? " ".repeat(by) + l : l.replace(new RegExp(`^ {0,${-by}}`), "");
    // Room before a tab changes nothing, so the tab becomes room.
    const { rest, room } = dedent(l, Infinity);
    return " ".repeat(Math.max(0, room + by)) + rest;
  });

/** Moves a card to a column, before the card with the key `next`, or last. */
export const move = (text, key, to, next) =>
  edit(text, 0, (board, eol) => {
    const { column, card } = find(board, key);
    const target = board.columns[to];
    const others = target.cards.filter((c) => c !== card);
    const before = others.find((c) => c.key === next);
    const near = before ?? others.at(-1);
    const own = board.lines.slice(card.from, card.to);
    const chunk = near ? shift(own, near.indent - card.indent) : own;
    const down = card.from < (before?.from ?? others.at(-1)?.to ?? target.to);
    // The one further down first, so that the lines above it are still where they were read.
    const go = [() => void take(board, column, card, eol), () => put(board, { ...target, cards: others }, before, chunk, eol)];
    // In one column the gaps around it are those of the others.
    if (column === target) {
      const i = column.cards.indexOf(card);
      if (column.cards[i + 1] === before) return;
    }
    (down ? go.reverse() : go).forEach((step) => step());
  }, true);

export const tick = (text, key) =>
  edit(text, 0, (board) => {
    const { card } = find(board, key);
    const { lines } = board;
    const { head, box, done } = card;
    const start = head.slice(0, head.length - box.length);
    const room = /\s$/.test(start) ? "" : " ";
    lines[card.from] = start + (box ? box.replace(/^\[.\]/, done ? "[ ]" : "[x]") : `${room}[x] `) + lines[card.from].slice(head.length);
  });

const chunkOf = (head, inside, text, eol, was = []) => {
  const [first, ...rest] = text.replace(/\s+$/, "").split("\n");
  const lead = /\s$/.test(head) ? head : `${head} `;
  return [lead + first + eol, ...rest.map((line) => was.find((w) => dedent(bare(w), inside).rest === line) ?? (line.trim() ? " ".repeat(inside) + line : "") + eol)];
};
/** Other words in a card. None at all takes it away. */
export const write = (text, key, words) =>
  edit(text, words.trim() ? 0 : -1, (board, eol) => {
    const { column, card } = find(board, key);
    if (!words.trim()) return void take(board, column, card, eol);
    board.lines.splice(card.from, card.to - card.from, ...chunkOf(card.head, card.inside, words, eol, board.lines.slice(card.from + 1, card.to)));
  });
/** A new card, last in the column, made as those that are there. */
export const add = (text, to, words) =>
  edit(text, 1, (board, eol) => {
    const column = board.columns[to];
    const all = board.columns.flatMap((c) => c.cards);
    const like = column.cards.at(-1) ?? all.find((c) => c.box) ?? all[0];
    const mark = like && column.cards.length ? like.mark.replace(/\d+/, (n) => +n + 1) : (like?.mark.replace(/\d+/, "1") ?? "-");
    const head = `${" ".repeat(column.cards.length ? like.indent : 0)}${mark} `;
    put(board, column, undefined, chunkOf(head + (like?.box ? "[ ] " : ""), head.length, words, eol), eol);
  });
/** A new column, last, with a heading like the others. */
export function addColumn(text, name) {
  const next = withColumn(text, name);
  if (read(next).columns.length <= read(text).columns.length) throw new Error("it ends in a block of code that has no end. Open the note and end it first");
  return next;
}
const withColumn = (text, name) =>
  edit(text, 0, (board, eol) => {
    const { lines, columns } = board;
    const level = columns.findLast((c) => c.level)?.level ?? 2;
    if (lines.length && !blank(lines.at(-1))) lines.push(eol);
    lines.push(`${"#".repeat(level)} ${name.trim()}${eol}`);
  });
