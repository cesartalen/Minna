// The tasks example finds tasks in a text, and a tick is one letter in one line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tasksIn, tick } from "../../examples/tasks/text.js";

const TEXT = ["---", "a: - [ ] no", "---", "- [ ] Pay the rent 2026-12-31", "  * [x] Read the minutes of 2026-12-01 again", "1. [ ] Call 📅 2027-01-02 ^ab-1", "> - [ ] quoted 2026-02-30", "- [] no", "- [ ]", "```", "- [ ] no", "```", "- [ ] 2026-12-31", "- [ ] Pay the rent 2026-12-31", "[ ] no"].join("\r\n");

test("a task is any item with a box, and its day the last word", () => {
  assert.deepEqual(tasksIn(TEXT).map((t) => [t.line, t.text, t.day, t.done]), [
    [3, "Pay the rent", "2026-12-31", false],
    [4, "Read the minutes of 2026-12-01 again", "", true],
    [5, "Call", "2027-01-02", false],
    [6, "quoted 2026-02-30", "", false],
    [12, "2026-12-31", "2026-12-31", false],
    [13, "Pay the rent", "2026-12-31", false],
  ]);
  assert.deepEqual(tasksIn("> ```\n> - [ ] no\n\n- [ ] a\n```\n> - [ ] no\n```\n> > ~~~\n> - [ ] b").map((t) => t.text), ["a", "b"], "code in a quote ends with it");
  assert.deepEqual(tasksIn("---\n- [ ] a"), [{ line: 1, raw: "- [ ] a", text: "a", day: "", done: false }]);
});

test("a tick is made in the right one of two that are the same, also when lines have come above it", () => {
  const all = tasksIn(TEXT);
  const lines = TEXT.split("\r\n");
  const want = (i) => lines.with(i, lines[i].replace("[ ]", "[x]")).join("\r\n");
  assert.equal(tick(TEXT, all[0]), want(3));
  assert.equal(tick(TEXT, all[5]), want(13));
  assert.equal(tick(`new\r\n${TEXT}`, { ...all[5] }), `new\r\n${TEXT}`.split("\r\n").map((l, i) => (i === 14 ? l.replace("[ ]", "[x]") : l)).join("\r\n"));
  assert.equal(tick(tick(TEXT, all[0]), { ...all[0], raw: "- [x] Pay the rent 2026-12-31", done: true }), TEXT);
  assert.equal(tick(TEXT, { ...all[0], raw: "- [ ] gone" }), undefined);
});
