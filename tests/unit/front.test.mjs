import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "./load.mjs";

const { read, set } = await load("front.ts");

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

test("values in several levels are written as others read them, and read back with their types", () => {
  const value = { a: 1, b: "1", c: [{ x: "true", y: [1, [2, { z: null }]], "odd: key": "l1\nl2\u0085" }, [], {}, [["a"]], "[[L]]"], 4: "- a", e: {}, "-k": "", f: { g: 1.5, h: "1.50" } };
  const lines = `deep:
  "4": '- a'
  a: 1
  b: '1'
  c:
    - x: 'true'
      y:
        - 1
        - - 2
          - z: null
      "odd: key": "l1\\nl2\\u0085"
    - []
    - {}
    - - [a]
    - '[[L]]'
  e: {}
  "-k": ''
  f:
    g: 1.5
    h: '1.50'`;
  for (const [nl, before] of [["\n", "stars: 4\n"], ["\r\n", ""]]) {
    const from = `---${nl}${before.replaceAll("\n", nl)}x: 1${nl}---${nl}# A${nl}`;
    const to = set(from, "deep", value);
    assert.equal(to, from.replace(`x: 1${nl}`, `x: 1${nl}${lines.replaceAll("\n", nl)}${nl}`));
    assert.deepEqual(read(to).deep, value);
    assert.equal(set(to, "deep", null), from);
    assert.equal(set(to, "deep", 1), from.replace(`x: 1${nl}`, `x: 1${nl}deep: 1${nl}`), "nothing of the old one is left");
  }
  assert.equal(set("---\nx:\n  -\n    a: 1\n-\n  b\ny: 1\n---\n", "x", 2), "---\nx: 2\ny: 1\n---\n");
});

test("front matter is read with its levels and types, also as people and other programs write it", () => {
  const all = read(`---
Title: Plan # not this
# a comment
reminders:
  - at: 2026-10-14 # soon
    # inside
    say: "He said: \\"go\\""

  - at: 09:30
    days: [mon, 'tue, wed', {n: 1, "q":2}]
plain:
- a: 1
- b
none:
link: [[The house/Boiler]]
links: [[a]], [[b]]
many: [[[a]], "[[b]]"]
grid: [[1, 2], [3, 4]]
text: |
  one
    two

  # three
fold: >-
  a
  b

  c
quoted: "a
  b

  c \\
  d"
odd: {a: 1
said: "One" and "two"
url: https://a.b/c
a:b
"q k": 007
large: 12345678901234567890
stars: -4.50
stars: 5
last:
  deep: {deeper: true, no: }
  then: ~
__proto__: 1
---
after: 1`);
  assert.deepEqual(Object.entries(all), Object.entries({
    title: "Plan",
    reminders: [{ at: "2026-10-14", say: 'He said: "go"' }, { at: "09:30", days: ["mon", "tue, wed", { n: 1, q: 2 }] }],
    plain: [{ a: 1 }, "b"],
    none: null,
    link: "[[The house/Boiler]]",
    links: "[[a]], [[b]]",
    many: ["[[a]]", "[[b]]"],
    grid: [[1, 2], [3, 4]],
    text: "one\n  two\n\n# three\n",
    fold: "a b\nc",
    quoted: "a b\nc d",
    odd: "{a: 1",
    said: '"One" and "two"',
    url: "https://a.b/c",
    a: "b",
    "q k": "007",
    large: "12345678901234567890",
    stars: -4.5,
    last: { deep: { deeper: true, no: null }, then: null },
    ["__proto__"]: 1,
  }));
  for (const none of ["", "# A\n", "---\nno end\n", "---\n---\n", "a\n---\nx: 1\n---\n"]) assert.deepEqual(read(none), {});
  assert.equal(read("---\nx: [a\n  b: c\n---\n").x, "[a\n  b: c", "as it is written");
});

test("a value is changed from what is there, and the same again leaves all as it was", () => {
  const text = "---\nX:\n  - {a: 1} # mine\n---\nB";
  assert.equal(set(text, "x", (now) => [...now, { b: [true] }]), "---\nX:\n  - a: 1\n  - b: [true]\n---\nB");
  assert.equal(set(text, "x", (now) => now), text);
  assert.equal(set(text, "x", (now) => void now.pop()), "B");
  assert.equal(set(text, "x", (now) => (now.push(2), now)), "---\nX:\n  - a: 1\n  - 2\n---\nB", "also when it is changed in place");
  assert.equal(set("B", "x", (now) => now), "B");
  const round = {};
  round.round = round;
  assert.throws(() => set("", "x", round));
});

test("what nobody writes by hand takes no time", () => {
  const began = performance.now();
  const many = (n, one) => Array.from({ length: n }, (_, i) => one(i)).join("\n");
  for (const x of ["[".repeat(2e5), "{a: ".repeat(5e4), "- ".repeat(5e4), `"${"\\".repeat(200001)}`, "'".repeat(100001), `a${" ".repeat(1e5)}:b`, `a${" #".repeat(1e5)}`, many(1000, (i) => `${" ".repeat(i + 2)}a:`)])
    for (const text of [`x: ${x}`, `x:\n  ${x}`, `x${x}: 1`]) read(`---\n${text}\n---\n`);
  assert.equal(Object.keys(read(`---\nx:\n${many(5000, (i) => `  k${i}:\n    - a: ${i}`)}\n---\n`).x).length, 5000);
  assert.ok(performance.now() - began < 5000, `${performance.now() - began} ms`);
});
