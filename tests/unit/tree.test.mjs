import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const t = await load("page/tree.ts");
const leaf = (id, n = 1) => ({ t: "leaf", id, on: 0, tabs: Array.from({ length: n }, (_, i) => ({ id: `${id}.${i}` })) });
const row = (size, ...kids) => ({ t: "row", size, kids });
const col = (size, ...kids) => ({ t: "col", size, kids });
const shape = (n) => (n.t === "leaf" ? n.id : `${n.t}(${n.kids.map(shape)})`);
const ids = (n) => t.leaves(n).map((l) => l.id).sort();
const today = row([0.6, 0.4], col([0.58, 0.42], leaf("news"), leaf("diary")), col([0.37, 0.315, 0.315], leaf("italian"), leaf("house"), leaf("rest")));
const SIDES = ["left", "right", "top", "bottom"];

// The same "random" numbers every time, so a failure can be found again.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const one = (list) => list[Math.floor(random() * list.length)];
let made = 0;
function tree(depth = 3) {
  if (!depth || random() < 0.3) return leaf(`r${made++}`, 1 + Math.floor(random() * 3));
  const kids = Array.from({ length: 1 + Math.floor(random() * 4) }, () => tree(depth - 1));
  return { t: one(["row", "col"]), size: kids.map(() => random() + 0.05), kids };
}
function valid(n, above) {
  if (!n || n.t === "leaf") return;
  assert.ok(n.kids.length > 1, "no lone child");
  assert.notEqual(n.t, above, "no row in a row");
  assert.equal(n.size.length, n.kids.length);
  assert.ok(Math.abs(n.size.reduce((a, b) => a + b) - 1) < 1e-9 && n.size.every((s) => s > 0));
  n.kids.forEach((kid) => valid(kid, n.t));
}
/** Freezes all of it, so that an edit of the old tree throws. */
function frozen(x) {
  if (x && typeof x === "object") Object.values(Object.freeze(x)).forEach(frozen);
  return x;
}
/** Nothing overlaps, nothing sticks out, and only the lines between are uncovered. */
function covers(laid, W, least) {
  const all = Object.values(laid.at);
  for (const r of all) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W + 1 && r.y + r.h <= laid.h + 1, JSON.stringify(r));
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) assert.ok(a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5, "overlap");
  if (least) for (const r of all) assert.ok(r.h >= least[1] - 2 && r.w >= Math.min(W, least[0]) - 2, `squeezed: ${JSON.stringify(r)}`);
  const lines = 1.5 * (W + laid.h) * all.length;
  assert.ok(W * laid.h - all.reduce((a, r) => a + r.w * r.h, 0) <= lines, "a hole");
}

test("cutting, joining and changing places", () => {
  assert.equal(shape(t.insert(today, "news", "right", leaf("x"))), "row(col(row(news,x),diary),col(italian,house,rest))");
  assert.equal(shape(t.insert(today, "house", "top", leaf("x"))), "row(col(news,diary),col(italian,x,house,rest))");
  assert.equal(shape(t.insert(today, null, "left", leaf("x"))), "row(x,col(news,diary),col(italian,house,rest))");
  assert.equal(shape(t.without(t.without(today, "news"), "diary")), "col(italian,house,rest)");
  assert.equal(t.without(leaf("a"), "a"), null);
  assert.equal(shape(t.swap(today, "news", "rest")), "row(col(rest,diary),col(italian,house,news))");
  assert.deepEqual(t.insert(null, null, "left", leaf("x")), leaf("x"));
});

test("sheets that share a place", () => {
  const two = t.join(today, "house", null, "rest");
  assert.equal(shape(two), "row(col(news,diary),col(italian,rest))");
  assert.deepEqual([t.find(two, "rest").tabs.map((s) => s.id), t.find(two, "rest").on], [["rest.0", "house.0"], 1]);
  const apart = t.drop(two, "house.0");
  assert.deepEqual([t.find(apart, "rest").tabs.length, t.find(apart, "rest").on], [1, 0]);
  assert.equal(shape(t.drop(apart, "rest.0")), "row(col(news,diary),italian)");
  assert.equal(t.join(today, "news", null, "news"), today);
});

test("random trees stay whole through a thousand changes, and the old one is never edited", () => {
  for (let i = 0; i < 100; i++) {
    let n = frozen(t.neat(tree()));
    valid(n);
    for (let j = 0; j < 10; j++) {
      const had = ids(n);
      const [a, b] = [one(had), one(had)];
      const x = leaf(`r${made++}`);
      const next = one([
        () => [t.insert(n, a, one(SIDES), x), [...had, x.id]],
        () => [t.insert(n, null, one(SIDES), x), [...had, x.id]],
        () => [t.bestSpot(n, x, [1000, 700]), [...had, x.id]],
        () => [t.swap(n, a, b), had],
        () => [t.without(n, a) ?? x, had.length > 1 ? had.filter((id) => id !== a) : [x.id]],
        () => [t.join(n, a, null, b), a === b ? had : had.filter((id) => id !== a)],
        () => [t.grow(n, a, 1.5), had],
        () => [t.step(n, t.layout(n, 900, 700).at, a, one(SIDES)) ?? n, had],
      ])();
      n = frozen(next[0]);
      valid(n);
      assert.deepEqual(ids(n), next[1].sort());
    }
    const other = t.copy(n, () => `c${made++}`);
    assert.equal(t.leaves(other).length, t.leaves(n).length);
    assert.ok(!ids(other).some((id) => ids(n).includes(id)));
  }
});

test("random trees are laid out without holes or overlaps, and nobody is squeezed", () => {
  const least = [260, 200];
  for (let i = 0; i < 150; i++) {
    const n = t.neat(tree());
    for (const [W, H] of [[280, 700], [700, 500], [1052, 740], [1692, 1020]]) covers(t.layout(n, W, H, () => least), W, least);
  }
});

test("Today is as in the prototype", () => {
  const { at, borders, h } = t.layout(today, 1052, 740);
  assert.equal(h, 740);
  assert.deepEqual(at.news, { x: 0, y: 0, w: 631, h: 429 });
  assert.equal(borders.length, 4);
  assert.ok(t.layout(today, 500, 740).h > 740, "it wraps and grows");
});

test("a border moves between its two sides and stops at the least", () => {
  const laid = t.layout(today, 1052, 740);
  const b = laid.borders.find((b) => b.axis === "x");
  const at = (first) => t.layout(t.setBorder(today, b, first), 1052, 740).at.news.w;
  assert.deepEqual([at(500), at(0), at(5000)], [500, 260, 791]);
  assert.equal(t.borderOf(today, laid.borders, "news", "x").way, 1);
  assert.equal(t.borderOf(today, laid.borders, "rest", "x").way, -1);
  assert.equal(t.borderOf(today, laid.borders, "rest", "y").way, -1);
  assert.equal(t.borderOf(leaf("a"), [], "a", "x"), undefined);
});

test("one step with the keyboard, and what lies on that side", () => {
  const { at } = t.layout(today, 1052, 740);
  assert.deepEqual([t.next(at, "news", "right"), t.next(at, "news", "bottom"), t.next(at, "news", "left")], ["italian", "diary", undefined]);
  assert.equal(shape(t.step(today, at, "news", "bottom")), "row(col(diary,news),col(italian,house,rest))");
  assert.equal(shape(t.step(today, at, "house", "left")), "row(col(row(news,house),diary),col(italian,rest))");
  assert.equal(shape(t.step(today, at, "rest", "bottom")), "col(row(col(news,diary),col(italian,house)),rest)");
  assert.equal(t.step(leaf("a"), { a: { x: 0, y: 0, w: 9, h: 9 } }, "a", "left"), null);
});

test("only headings are left of what is shut, and the others get the room", () => {
  const shut = new Set(["news", "house"]);
  const n = t.aside(today, shut);
  const laid = t.layout(n, 1052, 740, undefined, { ids: shut, head: 42 });
  assert.deepEqual([laid.at.news.h, laid.at.house.h], [42, 42]);
  assert.ok(laid.at.diary.h > 690 && laid.at.italian.h > 300);
  covers(laid, 1052);
  const side = row([0.5, 0.5], leaf("a"), leaf("b"));
  assert.deepEqual(t.layout(t.aside(side, new Set(["a"])), 1000, 700, undefined, { ids: new Set(["a"]), head: 42 }).at, { a: { x: 0, y: 0, w: 1000, h: 42 }, b: { x: 0, y: 43, w: 1000, h: 657 } });
  for (let i = 0; i < 100; i++) {
    const n = t.neat(tree());
    const all = ids(n);
    const some = new Set(all.filter(() => random() < 0.5));
    if (some.size === all.length) continue;
    const laid = t.layout(t.aside(n, some), 1052, 740, undefined, { ids: some, head: 42 });
    assert.deepEqual(Object.keys(laid.at).sort(), all);
    covers(laid, 1052);
    for (const id of some) assert.equal(laid.at[id].h, 42);
  }
});

test("ready-made layouts keep every sheet", () => {
  for (const make of Object.values(t.layouts))
    for (let n = 1; n < 9; n++) {
      const made = make(Array.from({ length: n }, (_, i) => leaf(`l${i}`)));
      valid(made);
      assert.equal(t.leaves(made).length, n);
    }
  const { at } = t.layout(t.even(today), 1001, 740);
  assert.deepEqual([at.news.w, at.italian.w], [500, 500]);
});

test("letting go: everything that was there is still there, once", () => {
  const load = (from, sheet = null) => ({ root: sheet ? leaf("own") : t.find(today, from), from, sheet });
  assert.equal(shape(t.land(today, load("rest"), { id: "news", at: "swap" })), "row(col(rest,diary),col(italian,house,news))");
  assert.equal(shape(t.land(today, load("rest"), { at: "top" })), "col(rest,row(col(news,diary),col(italian,house)))");
  const shared = t.land(today, load("rest"), { id: "news", at: "with" });
  assert.equal(shape(shared), "row(col(news,diary),col(italian,house))");
  assert.deepEqual(t.find(shared, "news").tabs.map((s) => s.id), ["news.0", "rest.0"]);
  assert.equal(shape(t.land(shared, { root: { ...leaf("own"), tabs: [{ id: "rest.0" }] }, from: "news", sheet: "rest.0" }, { id: "house", at: "left" })), "row(col(news,diary),col(italian,row(own,house)))");
  assert.equal(t.land(null, load("rest"), { at: "all" }).id, "rest");
  for (let i = 0; i < 300; i++) {
    const n = t.neat(tree());
    const all = t.leaves(n);
    if (all.length < 2) continue;
    const [a, b] = [one(all), one(all)];
    if (a === b) continue;
    const to = t.land(n, { root: a, from: a.id, sheet: null }, { id: b.id, at: one([...SIDES, "swap", "with"]) });
    valid(to);
    const sheets = (n) => t.leaves(n).flatMap((l) => l.tabs.map((s) => s.id)).sort();
    assert.deepEqual(sheets(to), sheets(n));
  }
});

test("a border follows the hand, and only its two sides change", () => {
  let borders = 0;
  for (let i = 0; i < 150; i++) {
    const page = t.neat(tree());
    const { at, borders: all, h } = t.layout(page, 1100, 760);
    for (const b of all) {
      borders++;
      const same = t.layout(t.setBorder(page, b, b.px[0]), 1100, 760);
      for (const id in at) for (const k of ["x", "y", "w", "h"]) assert.ok(Math.abs(same.at[id][k] - at[id][k]) <= 1, "put back where it was");
      const to = Math.min(b.px[0] + 40, b.px[0] + b.px[1] - b.min[1]);
      if (to <= b.px[0]) continue;
      const moved = t.layout(t.setBorder(page, b, to), 1100, 760);
      // When the page grows with its contents, a row wraps or a column is taller, and everything moves over.
      if (h !== 760 || moved.h !== h) continue;
      const now = moved.borders.find((o) => o.a === b.a && o.path.join() === b.path.join());
      assert.ok(now && Math.abs(now[b.axis] - (b[b.axis] + to - b.px[0])) < 1.5, "it lies where the hand is");
      const branch = b.path.reduce((n, i) => n.kids[i], page);
      const two = new Set([b.a, b.b].flatMap((i) => t.leaves(branch.kids[i]).map((l) => l.id)));
      for (const id in at) if (!two.has(id)) assert.ok(["x", "y", "w", "h"].every((k) => Math.abs(moved.at[id][k] - at[id][k]) <= 1), "the others stay");
    }
  }
  assert.ok(borders > 300);
});

test("the least of a leaf is asked for once, and what is folded away has no borders", () => {
  let asked = 0;
  t.layout(today, 1052, 740, () => (asked++, [260, 200]));
  assert.equal(asked, t.leaves(today).length);
  assert.equal(t.layout(today, 1052, 740, undefined, { ids: new Set(["news"]), head: 42 }).borders.length, 0);
});
