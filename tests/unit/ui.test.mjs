import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { date, marked, today } = await load("ui.ts");

test("days are the person's own", () => {
  assert.equal(today(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(date("2026-12-22"), "22 December");
  assert.equal(date("2026-12-22", { month: "short" }), "Dec");
});

test("marked splits a text without losing any of it", () => {
  assert.deepEqual(marked("the boiler broke", [[4, 10]]), [
    { text: "the ", on: false },
    { text: "boiler", on: true },
    { text: " broke", on: false },
  ]);
  const text = "a bb ccc dddd";
  for (const marks of [[], [[0, 13]], [[5, 8], [0, 1]], [[2, 8], [4, 10], [4, 5]]])
    assert.equal(marked(text, marks).map((run) => run.text).join(""), text);
});
