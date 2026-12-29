// The board example reads and changes the lines of a note, and nothing else in it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { add, addColumn, move, read, tick, where, write } from "../../examples/board/text.js";

const NOTE = `---
title: "Garden"
odd:   [ kept ]
---
# Garden

Words above.

## To do

- [ ] Dig  the bed
  with more words
  - a small one
- Buy seeds
lazy end

## Doing
## Done

Some words here.

\`\`\`
- no card
\`\`\`

* [x] Fence


End.
`;
const cards = (text) => read(text).columns.map((c) => [c.title, ...c.cards.map((x) => x.text)]);
const key = (text, words) => read(text).columns.flatMap((c) => c.cards).find((c) => c.text.startsWith(words)).key;

test("headings are columns, and items with all that is in them are cards", () => {
  assert.deepEqual(cards(NOTE), [["To do", "Dig  the bed\nwith more words\n- a small one", "Buy seeds\nlazy end"], ["Doing"], ["Done", "Fence"]]);
  assert.deepEqual(cards("# To do\n- a\n# Done\n1. b\n2. c\n"), [["To do", "a"], ["Done", "b", "c"]]);
  assert.deepEqual(cards("- a\n\n- b\n***\n- - -\n* * *\n"), [["", "a", "b"]]);
  assert.deepEqual(cards("Doing\n-----\n- a\n\n  under\n\nno\n12. no\n<!--\n- no\n-->\n"), [["Doing", "a\n\nunder"]]);
  assert.deepEqual(cards(""), []);
});

test("a card goes to another column and back, and the note is as it was", () => {
  for (const end of ["\n", "\r\n"])
    for (const last of [true, false]) {
      const note = NOTE.slice(0, last ? undefined : -1).replaceAll("\n", end);
      for (const words of ["Dig", "Buy"]) {
        const there = move(note, key(note, words), 1);
        assert.equal(cards(there)[1].length, 2);
        const back = words === "Dig" ? move(there, key(there, words), 0, key(there, "Buy")) : move(there, key(there, words), 0);
        assert.equal(back, note);
      }
    }
  const there = move(NOTE, key(NOTE, "Buy"), 2, key(NOTE, "Fence"));
  assert.equal(there, NOTE.replace("- Buy seeds\nlazy end\n", "").replace("* [x]", "- Buy seeds\nlazy end\n* [x]"));
  const order = move(NOTE, key(NOTE, "Buy"), 0, key(NOTE, "Dig"));
  assert.deepEqual(cards(order)[0].map((x) => x.slice(0, 3)), ["To ", "Buy", "Dig"]);
});

test("a tick is one letter, and other words are only in that card", () => {
  assert.equal(tick(NOTE, key(NOTE, "Dig")), NOTE.replace("[ ] Dig", "[x] Dig"));
  assert.equal(tick(NOTE, key(NOTE, "Fence")), NOTE.replace("[x] Fence", "[ ] Fence"));
  assert.equal(tick(NOTE, key(NOTE, "Buy")), NOTE.replace("- Buy", "- [x] Buy"));
  assert.equal(write(NOTE, key(NOTE, "Dig"), "Dig  deep\nwith more words\n- a small one"), NOTE.replace("Dig  the bed", "Dig  deep"));
  assert.equal(write(NOTE, key(NOTE, "Buy"), "Buy seeds\n## no heading\n\n- [ ] x"), NOTE.replace("lazy end", "  ## no heading\n\n  - [ ] x"));
  assert.equal(write(NOTE, key(NOTE, "Buy"), " "), NOTE.replace("- Buy seeds\nlazy end\n", ""));
  assert.equal(add(NOTE, 1, "New"), NOTE.replace("## Doing\n", "## Doing\n- [ ] New\n"));
  assert.equal(add(NOTE, 2, "New"), NOTE.replace("* [x] Fence\n", "* [x] Fence\n* [ ] New\n"));
  assert.equal(add("## A", 0, "one\ntwo"), "## A\n- one\n  two");
  assert.equal(add("1. a\n\n2. b\n", 0, "c"), "1. a\n\n2. b\n\n3. c\n");
  assert.equal(addColumn(NOTE, "Later"), `${NOTE}\n## Later\n`);
  assert.equal(addColumn("", "Later"), "## Later\n");
});

test("tags among words, tabs, code without an end and columns with one name", () => {
  assert.deepEqual(cards("<b>Now</b> and\n- a\n<div>\n- no\n\n- b\n\n<br/>\n- no\n"), [["", "a", "b"]]);
  const tabs = "## A\n- one\n\t- in\n\n## B\n   - two\n";
  assert.equal(move(tabs, key(tabs, "one"), 1), "## A\n\n## B\n   - two\n   - one\n       - in\n");
  assert.throws(() => addColumn("## A\n```\ncode", "B"), /no end/);
  const { columns } = read("## 1\n### To do\n- a\n## 2\n### To do\n- b\n");
  assert.deepEqual([where(columns, 3, "To do"), where(columns, 1, "To do"), where(columns, 0, "To do"), where(columns, 9, "x")], [3, 1, 1, -1]);
});

test("in notes of any kind a change leaves all other lines as they were", () => {
  let seed = 7;
  const any = (n) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  const PARTS = ["## A", "# B", "### C", "- one", "- [ ] two", "* three", "  - in", "   - odd", "    deep", "\tt", "words", "", "", "", "```", "~~~", "---", "***", "1. n", "2) m", "> q", "<div>", "<!-- c", "-->", "===", "- ", "- ```", "  ```", "-", "+ x  ", "| a |", "10. ten", "- # h", "      - far"];
  let [done, refused] = [0, 0];
  for (let i = 0; i < 20000; i++) {
    const eol = any(4) ? "\n" : "\r\n";
    const text = Array.from({ length: 1 + any(14) }, () => PARTS[any(PARTS.length)]).join(eol) + (any(3) ? eol : "");
    const board = read(text);
    const all = board.columns.flatMap((c) => c.cards);
    if (!all.length) continue;
    const card = all[any(all.length)];
    const column = any(board.columns.length);
    const others = board.columns[column].cards.filter((c) => c !== card);
    const next = others[any(others.length + 1)];
    const rest = (t, b, skip) => b.lines.filter((_, j) => !skip.some((c) => j >= c.from && j < c.to)).map((l) => l.trimEnd()).filter(Boolean);
    let after;
    try {
      after = move(text, card.key, column, next?.key);
    } catch (e) {
      assert.match(e.message, /cannot take/);
      refused++;
      continue;
    }
    done++;
    const now = read(after);
    const plain = (t) => t.split("\n").map((l) => l.trim()).join("\n").trim();
    const moved = now.columns.flatMap((c) => c.cards);
    assert.deepEqual(moved.map((c) => plain(c.text)).sort(), all.map((c) => plain(c.text)).sort(), JSON.stringify([text, after]));
    assert.deepEqual(rest(after, now, moved), rest(text, board, all), JSON.stringify([text, after]));
    assert.deepEqual(now.columns.map((c) => c.title).filter(Boolean), board.columns.map((c) => c.title).filter(Boolean), JSON.stringify([text, after]));
    assert.equal(after.endsWith("\n"), text.endsWith("\n"));
    if (/^(#|`|~|- |---|$)/.test(card.text)) continue; // a box makes other things of those
    const ticked = tick(text, card.key).split("\n");
    assert.deepEqual(text.split("\n").flatMap((l, j) => (l === ticked[j] ? [] : j)), [card.from]);
  }
  assert.ok(done > 5000 && refused < done / 50, `${done} done, ${refused} refused`);
});
