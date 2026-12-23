import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { routes, bend } = await load("page/thread.ts");
// Two above each other to the left, one to the right, with a line of one pixel between them.
const rects = [{ x: 0, y: 0, w: 99, h: 49 }, { x: 0, y: 50, w: 99, h: 49 }, { x: 100, y: 0, w: 99, h: 99 }];

test("a thread goes the shortest way along the edges, never across a sheet", () => {
  const [way] = routes(rects, [0, 70], [[100, 20]]);
  const long = way.slice(1).reduce((sum, [x, y], i) => sum + Math.abs(x - way[i][0]) + Math.abs(y - way[i][1]), 0);
  assert.equal(long, 150);
  way.slice(1).forEach(([x, y], i) => {
    const [a, b] = way[i];
    assert.ok(a === x || b === y, "straight");
    for (const r of rects) assert.ok(!((a + x) / 2 > r.x && (a + x) / 2 < r.x + r.w && (b + y) / 2 > r.y && (b + y) / 2 < r.y + r.h), "outside");
  });
});

test("no way to a sheet that lies apart", () => {
  assert.deepEqual(routes([...rects, { x: 500, y: 500, w: 50, h: 50 }], [0, 70], [[500, 510]]), [null]);
});

test("corners are round, and points on the way add nothing", () => {
  assert.equal(bend([[0, 0], [20, 0], [20, 0], [50, 0], [50, 50]]), "M0,0L41,0Q50,0 50,9L50,50");
  assert.equal(bend([[0, 0], [10, 0]]), "M0,0L10,0");
});
