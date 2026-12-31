// The table example reads and changes properties, and leaves all other lines as they are. A view's filters are words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join, read, split, write } from "../../examples/table/text.js";
import { clean, cleanAll, lay, names } from "../../examples/table/view.js";

const NOTE = `---
Title:   "One: two"
tags: [a, 'b, c', [[d, e]]]
people:
  - "[[Anna]]"
  - Bo
rating: 4
said: "a" and "b"
url: https://a.b/c
long: |
  over
  lines
empty:
---
# Text

rating: 1
`;
const each = (end) => NOTE.replaceAll("\n", end);

test("a property is read as somebody would write it", () => {
  for (const text of [NOTE, each("\r\n"), `\ufeff${NOTE}`]) {
    assert.equal(read(text, "title"), "One: two");
    assert.deepEqual(read(text, "TAGS"), ["a", "b, c", "[[d, e]]"]);
    assert.deepEqual(read(text, "people"), ["[[Anna]]", "Bo"]);
    assert.equal(read(text, "said"), '"a" and "b"');
    assert.equal(read(text, "url"), "https://a.b/c");
    assert.equal(read(text, "empty"), "");
    assert.equal(read(text, "none"), undefined);
  }
  assert.equal(read("---\nrating: 1\nno end", "rating"), undefined);
});

test("a change is made in its own lines, in the way they were written", () => {
  for (const end of ["\n", "\r\n"]) {
    const text = each(end);
    const is = (name, value, from, to) => {
      const next = write(text, name, value);
      assert.equal(next, text.replace(from.replaceAll("\n", end), to.replaceAll("\n", end)), name);
      const now = read(next, name);
      assert.deepEqual(now, Array.isArray(value) && !value.length ? now : value);
    };
    is("rating", "5", "rating: 4", "rating: 5");
    is("rating", "-5", "rating: 4", "rating: -5");
    is("rating", "", "rating: 4", "rating:");
    is("title", 'He said "no"', '"One: two"', '"He said \\"no\\""');
    is("title", "C:\\x", '"One: two"', "'C:\\x'");
    is("empty", "a: b", "empty:", 'empty: "a: b"');
    is("empty", "[[Anna]]", "empty:", 'empty: "[[Anna]]"');
    is("empty", "# it's", "empty:", 'empty: "# it\'s"');
    is("tags", ["a", "x, y"], "[a, 'b, c', [[d, e]]]", '[a, "x, y"]');
    is("people", ["Bo", "Cy: 1"], '  - "[[Anna]]"\n  - Bo\n', '  - Bo\n  - "Cy: 1"\n');
    is("people", [], '  - "[[Anna]]"\n  - Bo\n', "");
    is("new one", "1", "empty:\n", "empty:\nnew one: 1\n");
    for (const [name, value] of [["title", "One: two"], ["tags", ["a", "b, c", "[[d, e]]"]], ["people", ["[[Anna]]", "Bo"]], ["none", ""]]) assert.equal(write(text, name, value), text);
  }
  assert.throws(() => write(NOTE, "long", "x"), /Open the note/);
  assert.throws(() => write("---\na: 1\na: 2\n---\n", "a", "x"), /Open the note/);
  assert.throws(() => write(NOTE, "rating", "1\n---"), /one line/);
  assert.equal(write("# Text\n", "a", "1"), "---\na: 1\n---\n# Text\n");
  assert.equal(write("", "a", "1"), "---\na: 1\n---\n");
});

test("whatever is written is read back the same, and nothing else has changed", () => {
  const PIECES = ["a", " ", ":", "#", "-", "[", "]", ",", "'", '"', "\\", "{", "å", "0", "|", "@", "[[x]]", "."];
  let seed = 3;
  const any = (n) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  const word = () => Array.from({ length: 1 + any(5) }, () => PIECES[any(PIECES.length)]).join("").trim();
  const others = ["title", "said", "url", "rating"];
  for (let i = 0; i < 20000; i++) {
    const [name, value] = any(2) ? [["title", "rating", "empty", "new"][any(4)], word()] : [["tags", "people", "fresh"][any(3)], [word(), word()].filter(Boolean)];
    if (!value.length) continue;
    const next = write(NOTE, name, value);
    assert.deepEqual(read(next, name), value, JSON.stringify(next));
    if (Array.isArray(value)) assert.deepEqual(split(join(value)), value, "as it is written in a cell");
    for (const other of others) if (other !== name) assert.equal(read(next, other), read(NOTE, other));
    assert.ok(next.endsWith("---\n# Text\n\nrating: 1\n"));
  }
});

test("several values are written in a cell with quotes only where they are needed", () => {
  const text = '---\nauthors: ["Doe, John", "Roe, Jane"]\nbelow:\n  - "Poe, E"\n  - \'It\'\'s, me\'\n---\n';
  assert.equal(join(read(text, "authors")), '"Doe, John", "Roe, Jane"');
  assert.equal(write(text, "authors", split(`${join(read(text, "authors"))}, Ann`)), text.replace('Jane"]', 'Jane", Ann]'));
  assert.equal(write(text, "below", split(`${join(read(text, "below"))}, Ann`)), text.replace("me'\n", "me'\n  - Ann\n"));
  assert.equal(join(["#a b", "[[c, d]]", "-e"]), "#a b, [[c, d]], -e");
  assert.deepEqual(cleanAll([{ name: "A" }, { name: "A" }, {}, { name: "A" }]).map((v) => v.name), ["A", "A (2)", "View 3", "A (3)"]);
});

test("a view is filtered, sorted and grouped, whatever somebody has written in it", () => {
  const note = (id, folder, meta) => ({ id, title: id, folder, date: "2026-12-01", words: 10, meta });
  const notes = [note("a", "Books", { rating: "10", tags: ["x", "y"] }), note("b", "Books/Old", { rating: "9", tags: ["y"] }), note("c", "Bookshop", { rating: "" }), note("d", "", { state: "Done" })];
  const ids = (view) => lay(notes, clean(view, 0)).map((g) => [g.name, g.notes.map((n) => n.id).join("")]);
  assert.deepEqual(ids({ sort: "rating" }), [["", "bacd"]]);
  assert.deepEqual(ids({ sort: "-rating" }), [["", "abcd"]]);
  assert.deepEqual(ids({ folder: "/books/" }), [["", "ab"]]);
  assert.deepEqual(ids({ group: "tags" }), [["x", "a"], ["y", "ab"], ["No tags", "cd"]]);
  for (const [filter, want] of [["rating > 9", "a"], ["Rating < 10", "b"], ["tags is y", "ab"], ["tags is not y", "cd"], ["state is done", "d"], ["rating is empty", "cd"], ["rating is not empty", "ab"], ["title contains A", "a"], ["nonsense", "abcd"], ["constructor is empty", "abcd"]])
    assert.deepEqual(ids({ filter: [filter] }), [["", want]], filter);
  for (const odd of [null, 7, "x", [], { columns: {}, filter: 3, sort: [], name: {} }]) assert.deepEqual(clean(odd, 1).columns, ["title"]);
  assert.deepEqual(names(notes), ["rating", "tags", "state"]);
});

test("Done and done are one group, called what most have written", () => {
  const notes = [["a", "done"], ["b", "Done"], ["c", "Done"], ["d", ["DONE", "Done"]], ["e", ""], ["f", "Döne"], ["g", []]].map(([id, status]) => ({ id, title: id, folder: "", date: "", words: 1, meta: { status } }));
  const ids = (some) => lay(some, clean({ group: "status" }, 0)).map((g) => [g.name, g.notes.map((n) => n.id).join("")]);
  const [done, other] = [["Done", "abcd"], ["Döne", "f"]];
  assert.deepEqual(new Map(ids(notes)), new Map([done, other, ["No status", "eg"]]));
  assert.deepEqual(ids(notes.slice(0, 2)), [["done", "ab"]], "as many of each: the first");
  assert.equal(ids(notes).at(-1)[0], "No status");
});
