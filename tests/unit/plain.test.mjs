import assert from "node:assert/strict";
import test from "node:test";
import { plain } from "../../examples/ask-agent/plain.js";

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
