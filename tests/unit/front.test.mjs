import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "./load.mjs";

const { set } = await load("front.ts");

test("one thing is changed in front matter, and nothing else", () => {
  const at = "57.6, 18.2", line = `location: ${at}`;
  for (const [from, to] of [
    ["# A\n", `---\n${line}\n---\n# A\n`],
    ["", `---\n${line}\n---\n`],
    ["A\r\nB", `---\r\n${line}\r\n---\r\nA\r\nB`],
    ["\ufeffA", `\ufeff---\n${line}\n---\nA`],
    ["\ufeff---\nx: 1\n---\nA", `\ufeff---\nx: 1\n${line}\n---\nA`],
    ["---\ndate: 2026-01-01\n---\n# A\nlocation: here\n", `---\ndate: 2026-01-01\n${line}\n---\n# A\nlocation: here\n`],
    ["---\r\nlocation: 1, 2\r\ntitle: A\r\n---\r\nB\r\n", `---\r\n${line}\r\ntitle: A\r\n---\r\nB\r\n`],
    ["---\nlocation:\n  - 1\n  - 2\nx: 1\n---\nB", `---\n${line}\nx: 1\n---\nB`],
    ["---\nlocation:\n- 1\n- 2\n---\nB", `---\n${line}\n---\nB`],
    ["---\nLocation : 1, 2\nx: 1\n---\nB", `---\nLocation${line.slice(8)}\nx: 1\n---\nB`],
    ['---\n"location": 1, 2\n---\nB', `---\n${line}\n---\nB`],
    ["---\nlocation: |\n  Grandma's $& house\n\n  Visby\nx: 1\n---\nB", `---\n${line}\nx: 1\n---\nB`],
    ["---\r\nlocation: >-\r\n\r\n  a\r\n\r\nx: 1\r\n---\r\nB", `---\r\n${line}\r\n\r\nx: 1\r\n---\r\nB`],
    ["---\nlocations: here\n---\nB", `---\nlocations: here\n${line}\n---\nB`],
    ["---\nlocation: 1\nx: 1\nlocation: 2\n---\nB", `---\n${line}\nx: 1\n---\nB`],
    ["---\n---\nB", `---\n${line}\n---\nB`],
    ["---\nlocation: 1\n---", `---\n${line}\n---`],
    ["---\nno end\n", `---\n${line}\n---\n---\nno end\n`],
  ]) {
    assert.equal(set(from, "location", at), to, JSON.stringify(from));
    assert.equal(set(to, "location", at), to, "the same again is no change");
  }
});

test("it is taken away with all that belongs to it, and with the last one the lines around it", () => {
  for (const text of ["# A\n", "", "A\r\nB", "\ufeffA", "---\nno end\n", "---\nx: 1\n---\nA"]) assert.equal(set(set(text, "read", true), "read", null), text, JSON.stringify(text));
  assert.equal(set("---\nread:\n  - a\nx: 1\nread: b\n---\nA", "read", undefined), "---\nx: 1\n---\nA");
});

test("a value is written so that it is read back as it was", () => {
  for (const [value, line] of JSON.parse(readFileSync("tests/front.json", "utf8"))) assert.equal(set("", "x", value), `---\n${line}\n---\n`);
  assert.equal(set("", "x", "two\r\n  lines"), "---\nx: two lines\n---\n");
  assert.throws(() => set("", "a: b", 1), { code: "name" });
  assert.throws(() => set("", "", 1), { code: "name" });
});
