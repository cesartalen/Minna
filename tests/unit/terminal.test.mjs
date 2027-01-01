import assert from "node:assert/strict";
import test from "node:test";
import { links, typed } from "../../examples/terminal/main.js";

test("what is pasted is only what a keyboard could have written", () => {
  assert.equal(typed("a\tb\r\nc\rd å 日本 🎉"), "a\tb\nc\nd å 日本 🎉");
  assert.equal(typed("x\x1b[201~\rrm\x07\x00\x9b1m\x7f"), "x[201~\nrm1m");
});

test("links are found where they are, also over two rows and after wide signs", () => {
  const cell = (sign, width) => ({ getChars: () => sign, getWidth: () => width });
  const buffer = (...rows) => ({ getLine: (y) => rows[y] && { isWrapped: rows[y].wrapped, getCell: (x) => rows[y].cells[x] } });
  const row = (text, wrapped = false) => ({ wrapped, cells: [...text].flatMap((sign) => (/[日本]/.test(sign) ? [cell(sign, 2), cell("", 0)] : [cell(sign, 1)])) });
  assert.deepEqual(links(buffer(row("日本 http://a.test/x. no")), 1, 24), [{ text: "http://a.test/x", from: [6, 1], to: [20, 1] }]);
  for (const y of [2, 3]) assert.deepEqual(links(buffer(row("before    "), row("https://a."), row("test/yy ok", true)), y, 10), [{ text: "https://a.test/yy", from: [1, 2], to: [7, 3] }]);
  const only = (text) => links(buffer(row(text)), 1, text.length).map((one) => one.text);
  assert.deepEqual(only("(see https://a.test/b_(c)) and https://a.test/d!"), ["https://a.test/b_(c)", "https://a.test/d"]);
  assert.deepEqual(only("javascript:alert(1) file:///c:/x https:// ftp://a"), []);
});
