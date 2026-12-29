import assert from "node:assert/strict";
import test from "node:test";
import { added, plain, quoted, short } from "../../examples/ask-agent/plain.js";

const read = (...pieces) => {
  const clean = plain();
  let all = "", last = "";
  for (const { done, line } of pieces.map(clean.add)) [all, last] = [all + done, line];
  return all + last;
};

test("what is written for a terminal becomes plain text", () => {
  for (const [from, to] of [
    ["\x1b[1;31mRed\x1b[0m and \x1b[38;5;12mblue\x1b[m\n", "Red and blue\n"],
    ["\x1b]0;a title\x07words\x1b]8;;https://a.test\x1b\\link\x1b]8;;\x1b\\", "wordslink"],
    ["10%\r50%\r\x1b[K100%\r\nready", "100%\nready"],
    ["\x1b[?25l\x1b[2J\x1b[Hscreen\x1b(B\x1b7\x1b8\x1b=", "screen"],
    ["\x9b31mold\x9b0m", "old"],
    ["ab\bc\0\x07\x0b\x7fd\te", "acd\te"],
    ["[not a sign] 1;2m é ✓ 🎉", "[not a sign] 1;2m é ✓ 🎉"],
  ]) {
    assert.equal(read(from), to, JSON.stringify(from));
    // The same however it is cut in pieces.
    assert.equal(read(...from), to, `${JSON.stringify(from)} letter by letter`);
  }
  assert.equal(read("half \x1b["), "half ");
  assert.equal(read("a line\r"), "a line", "it is written over only when something comes");
  assert.ok(read(`\x1b]${"x".repeat(9000)}`, " and on").endsWith(" and on"), "a sign that never ends takes nothing with it for ever");
});

test("a command is shown with nothing hidden in it", () => {
  for (const [from, to] of [["node", "node"], ["two words", '"two words"'], ['a"b', '"a\\"b"'], ["", '""'], ["a\u202egnp.exe", "a\\u{202e}gnp.exe"], ["zero\u200bwidth", "zero\\u{200b}width"],
    ["a\nb", "a\\u{a}b"], ["a\u00a0b", "a\\u{a0}b"], ["a\u3164b", "a\\u{3164}b"], ["é🎉å", "é🎉å"], ["\u{e0041}", "\\u{e0041}"]]) assert.equal(quoted(from), to);
});

test("of a line that cannot be broken only the end is shown", () => {
  assert.equal(short("a b\nc"), "a b\nc");
  assert.equal(short(`one ${"x".repeat(5000)}END two`), `one (3,003 letters are not shown) …${"x".repeat(1997)}END two`);
  const words = "word ".repeat(60_000);
  assert.equal(short(words), words);
});

test("an answer never lands in a block of code that was not closed", () => {
  for (const [from, to] of [["a\n", "a\n\nB\n"], ["", "\n\nB\n"], ["```js\nlet a\n", "```js\nlet a\n```\n\nB\n"], ["```\na\n```\n", "```\na\n```\n\nB\n"], ["~~~~\n```\n~~~\n", "~~~~\n```\n~~~\n~~~~\n\nB\n"], ["```one line```\n", "```one line```\n\nB\n"], ["````\n```\n", "````\n```\n````\n\nB\n"]]) assert.equal(added(from, " B "), to, from);
});
