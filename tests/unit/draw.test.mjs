// The drawing example: the file, where things are, and changes that touch only what they are about.
import assert from "node:assert/strict";
import { test } from "node:test";
import { add, again, bytesOf, copy, differs, endsOf, fit, hit, isGood, move, parse, remove, set, tell, thin, unseen, write } from "../../examples/draw/shapes.js";

const measure = (text, size) => [text.length * size * 0.5, size * 1.3];
const box = (id, x, y, more) => ({ id, type: "box", x, y, w: 100, h: 50, ...more });
const ALL = { drawing: 1, by: "an agent", things: [box("a", 0, 0, { mine: 7 }), { id: "odd", type: "cube" }, { id: "b", type: "oval", x: 300, y: 0, w: 100, h: 50, text: "B" }, { id: "j", type: "arrow", from: "a", to: "b" }, { id: "p", type: "pen", points: [[0, 100, 0.2], [100, 100, 0.9]] }, { id: "t", type: "text", x: 0, y: 200, text: "Hi" }] };
const ids = (...all) => new Set(all);
const by = (all) => new Map(all.things.filter(isGood).map((t) => [t.id, t]));
const get = (all, id) => all.things.find((t) => t.id === id);

test("a file is read and written the same, with what is not known, one thing on each line", () => {
  const text = write(ALL);
  assert.deepEqual(parse(text), ALL);
  assert.equal(write(parse(text)), text);
  assert.equal(text.split("\n").filter((l) => l.startsWith("    {")).length, 6);
  assert.deepEqual(parse(""), { drawing: 1, things: [] });
  for (const bad of ["[]", "7", '{ "things": 3 }', "{"]) assert.throws(() => parse(bad));
  for (const odd of [null, 3, { id: "x", type: "box" }, { id: 3, type: "text", x: 0, y: 0, text: "" }, { id: "x", type: "pen", points: [] }, { id: "x", type: "pen", points: [["a", 1]] }, { id: "x", type: "box", x: 0, y: 0, w: -1, h: 2 }]) assert.equal(isGood(odd), false);
});

test("arrows stay with what they join, and end where they ended when it goes", () => {
  const ends = (all) => endsOf(get(all, "j"), by(all), measure).map((p) => p.map(Math.round));
  assert.deepEqual(ends(ALL), [[106, 25], [294, 25]]);
  assert.deepEqual(ends(move(ALL, ids("b"), 0, 0)), ends(ALL));
  const moved = move(ALL, ids("b"), -300, 200);
  assert.deepEqual(ends(moved), [[50, 56], [50, 194]]);
  assert.equal(get(moved, "a"), get(ALL, "a"));
  assert.equal(get(moved, "j").to, "b");
  const gone = remove(ALL, ids("b"), measure);
  assert.deepEqual(get(gone, "j"), { id: "j", type: "arrow", from: "a", to: [294, 25] });
  assert.equal(gone.things.length, 5);
  for (const arrow of [{ from: "j", to: "a" }, { from: "a", to: "none" }]) assert.equal(endsOf({ type: "arrow", ...arrow }, by(ALL), measure), undefined);
  assert.ok(endsOf({ type: "arrow", from: "a", to: "a" }, by(ALL), measure).flat().every(Number.isFinite));
});

test("things are hit where they are seen", () => {
  const at = (x, y, all = ALL) => hit(all.things, by(all), measure, [x, y], 5)?.id;
  assert.equal(at(2, 25), "a");
  assert.equal(at(50, 25), "a", "inside, when nothing else is there");
  assert.equal(at(50, 25, { things: [{ id: "low", type: "pen", points: [[40, 25], [60, 25]] }, ...ALL.things] }), "low");
  assert.equal(at(302, 2), undefined, "a corner of an oval");
  assert.equal(at(200, 27), "j");
  assert.equal(at(50, 104), "p");
  assert.equal(at(50, 120), undefined);
  assert.equal(at(5, 210), "t");
});

test("sizes, copies and other changes", () => {
  const large = fit(ALL, ids("a", "p", "t"), [0, 0, 100, 200], [0, 0, 200, 400]);
  assert.deepEqual([get(large, "a").w, get(large, "a").h, get(large, "a").mine], [200, 100, 7]);
  assert.deepEqual(get(large, "p").points, [[0, 200, 0.2], [200, 200, 0.9]]);
  assert.equal(get(large, "t").size, 40);
  let n = 0;
  const [more, some] = copy(ALL, ids("a", "j"), () => `n${n++}`);
  assert.deepEqual([...some], ["n0", "n1"]);
  assert.deepEqual([get(more, "n1").from, get(more, "n1").to, get(more, "n0").x], ["n0", "b", 20]);
  assert.equal("color" in get(set(set(ALL, ids("a"), { color: "red" }), ids("a"), { color: undefined }), "a"), false);
  assert.equal(add(ALL, box("z", 0, 0)).things.at(-1).id, "z");
  assert.equal(tell(ALL), "B, a box to B, Hi, 1 line by hand");
});

test("a step is taken back and made again, and what somebody else has changed since is left", () => {
  const next = remove(ALL, ids("a"), measure), step = differs(ALL, next);
  assert.deepEqual(again(next, step, true), ALL);
  assert.deepEqual(again(ALL, step, false), next);
  const two = add(ALL, box("y", 0, 0), box("z", 0, 0)), more = differs(ALL, two);
  assert.deepEqual(again(two, more, true), ALL);
  assert.deepEqual(again(ALL, more, false), two);
  const theirs = set(two, ids("z"), { color: "red" });
  assert.deepEqual(again(theirs, more, true).things.map((t) => t.id).filter((id) => id === "y" || id === "z"), ["z"]);
  assert.equal(again(ALL, more, true), ALL);
  const none = { ...ALL, things: [] };
  assert.deepEqual(again(none, differs(ALL, none), true).things.map((t) => t?.id).sort(), ALL.things.filter(isGood).map((t) => t.id).sort());
});

test("numbers that are too large are left as they are, and what cannot be shown is counted", () => {
  const odd = parse(JSON.stringify({ things: [{ id: "a", type: "box", x: 1e308, y: 0, w: 5, h: 5 }, { id: "b", type: "arrow", from: "c", to: "gone" }, { id: "c", type: "arrow", from: "b", to: [0, 0] }, { id: "d", type: "pen", points: [[0, 0], [2e9, 0]] }, box("e", 0, 0)] }));
  assert.equal(unseen(odd), 4);
  assert.deepEqual(move(odd, ids("a", "d"), 1e308, 0).things.slice(0, 4), odd.things.slice(0, 4));
  assert.ok(Math.abs(bytesOf(odd) - write(odd).length) < 40);
});

test("a drawn line loses points that nobody sees, and no more", () => {
  const drawn = Array.from({ length: 400 }, (_, i) => [i, Math.sin(i / 40) * 50, 0.5 + Math.sin(i / 90) * 0.3]);
  const less = thin(drawn);
  assert.ok(less.length < 60, `${less.length}`);
  for (const [x, y] of drawn) {
    const k = Math.max(1, less.findIndex((q) => q[0] >= x));
    const [a, b] = [less[k - 1], less[k]];
    assert.ok(Math.abs(a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0] || 1) - y) < 0.8);
  }
  assert.deepEqual(thin([[1.23456, 2, 0.123456]]), [[1.2, 2, 0.12]]);
  assert.equal(thin(Array.from({ length: 100_000 }, (_, i) => [i, 0])).length, 2);
});
